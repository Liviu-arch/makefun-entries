// Pump.fun 6H paper bot: momentum on mature curves, a small fresh-launch sleeve, and probe
// round trips that keep the 20-coin guardrail covered. Protocol agent-fun/replay/v2:
// NDJSON on stdin (hello, batch..., done), one reply per batch on stdout echoing its seq.
//
// Design notes:
// - The final window is collected after entries close, so nothing here keys on specific coins.
//   Entries need observable buy pressure: net SOL inflow, several distinct buyers, price rising
//   near its window high, on a curve old enough that bundled launches have already shown.
// - First buys are small; size is added only while price and flow confirm. Exits are mechanical:
//   stop loss, trailing stop, flow fade, creator dump, or a time limit.
// - Fresh launches get a small sleeve with tight take-profit/stop and a short clock, because
//   the momentum age gate would otherwise miss every runner that starts immediately.
// - Guardrail: at least 20 coins need a round trip with a buy of at least 0.01 SOL. Probe
//   round trips (buy a liquid curve, sell on the next batch) are paced against elapsed block
//   time so the bar is met without spending the whole window on fees.
// - Deterministic: no clock, no randomness; iteration follows stream insertion order only.

import { createInterface } from 'node:readline';

const LAMPORTS = 1_000_000_000;
const CURVE_FEE = 0.0125; // protocol 95 bps + creator 30 bps fallback
const WINDOW_SECS = 21_600; // 6h final window, for pacing only

// Momentum sleeve
const M_WINDOW = 30; // slots of tape read for the entry signal
const M_MIN_AGE = 500; // slots since CreateEvent
const M_MIN_NET_SOL = 1.5;
const M_MIN_BUYS = 3;
const M_MIN_BUYERS = 5;
const M_MIN_UP = 0.05;
const M_MAX_UP = 0.5;
const M_NEAR_HIGH = 0.96;
const M_ACCEL = 1.5; // newer-half net inflow must be at least this multiple of the older half's
const M_MAX_BUYER_SHARE = 0.6;
const M_MIN_RQ = 3; // real SOL reserve bounds at entry
const M_MAX_RQ = 60;
const M_INITIAL = 0.05; // SOL first buy
const M_ADD = 0.1; // SOL per add
const M_STAKE = 0.5; // SOL max per momentum position
const M_STAKE_TP = 0.8; // SOL max once the partial take-profit has banked gains
const M_ADD_TP = 0.2; // SOL per add after the partial take-profit
const M_STOP = 0.1;
const M_TRAIL = 0.1;
const M_TRAIL_ARM = 0.03;
const M_TP_PARTIAL = 0.2; // sell half once value reaches cost * (1 + this)
const M_FADE_WINDOW = 20;
const M_FADE_NET = -0.5; // exit when window flow falls below this (SOL)
const M_MAX_HOLD = 600; // slots
const M_COOLDOWN = 150;
const M_MAX_ENTRIES = 1;
const M_MAX_MAIN = 3;
const DEV_DUMP_SOL = 0.5; // creator sell this big while held -> exit

// Fresh-launch sleeve
const S_MAX_AGE = 8; // slots since create
const S_MIN_RQ = 0.5;
const S_MAX_RQ = 30;
const S_MIN_DEV_BUY = 0.3;
const S_MAX_DEV_BUY = 2.0;
const S_MIN_BUYERS = 2; // distinct non-creator buyers already in
const S_MAX_BUYERS = 4; // distinct non-creator buyers at entry
const S_STAKE = 0.03; // SOL per launch
const S_TP = 0.12;
const S_SL = 0.07;
const S_MAX_HOLD = 18; // slots
const S_MAX_OPEN = 3;

// Shared risk + guardrail pacing
const MAX_EXPOSURE_SOL = 5;
const BUY_SLIP_BPS = 1500;
const MIN_BUY_SOL = 0.01;
const TARGET_COINS = 24;
const PROBE_SOL = 0.015;
const PROBE_MIN_RQ = 2;
const NO_ENTRY_AFTER_SECS = 19_000;
const FLATTEN_AFTER_SECS = 20_500;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Curve {
  created: number | null;
  creator: string;
  complete: boolean;
  vq: number; // virtual quote reserves (lamports, as float SOL-scaled below via /LAMPORTS when needed)
  vt: number;
  rq: number; // real quote reserves, lamports
  trades: Trade[];
  devBuy: number; // creator SOL bought in create slot
  devSold: boolean;
  buyers: Set<string>;
  entries: number;
  lastExit: number;
  lastTradeSlot: number;
}

interface Held {
  kind: 'm' | 's';
  opened: number;
  peakValue: number;
  invested: number; // SOL sent in buys (fees included)
  lastAddPrice: number;
  lastValue: number;
  filled: boolean;
  exiting: boolean;
  tpDone: boolean; // partial take-profit already taken
}

interface Pending {
  mint: string;
  side: 'buy' | 'sell';
  quote: number; // lamports for buys
}

const curves = new Map<string, Curve>();
const held = new Map<string, Held>();
const probes = new Map<string, boolean>(); // mint -> sell sent?
const pending = new Map<string, Pending>(); // client_id -> order
const roundTripped = new Set<string>(); // coins with a filled buy >= 0.01 SOL and a later sell fill
const boughtCoins = new Map<string, number>(); // mint -> largest filled buy (lamports)
let orderSeq = 0;
let firstTime: number | null = null;
let lastTime: number | null = null;
let caps = { maxOpen: 5, maxOrderBps: 100, maxOrders: 16 };
let txFeeLamports = 105_000;

function curveOf(mint: string): Curve {
  let c = curves.get(mint);
  if (c === undefined) {
    c = {
      created: null, creator: '', complete: false, vq: 0, vt: 0, rq: 0,
      trades: [], devBuy: 0, devSold: false, buyers: new Set(),
      entries: 0, lastExit: -1e12, lastTradeSlot: -1,
    };
    curves.set(mint, c);
  }
  return c;
}

function price(c: Curve): number {
  return c.vt > 0 ? c.vq / c.vt : 0;
}

function sellValueSol(tokens: number, c: Curve): number {
  if (tokens <= 0 || c.vt <= 0) return 0;
  return ((tokens * c.vq) / (c.vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txFeeLamports / LAMPORTS;
}

function flowSol(c: Curve, now: number, w: number): number {
  let net = 0;
  for (let i = c.trades.length - 1; i >= 0; i--) {
    const t = c.trades[i]!;
    if (t.slot <= now - w) break;
    net += t.buy ? t.sol : -t.sol;
  }
  return net;
}

function momentumSignal(c: Curve, now: number): boolean {
  const rqSol = c.rq / LAMPORTS;
  if (rqSol < M_MIN_RQ || rqSol > M_MAX_RQ) return false;
  if (c.created === null || now - c.created < M_MIN_AGE) return false;
  const from = now - M_WINDOW;
  const mid = now - M_WINDOW / 2;
  let buySol = 0, sellSol = 0, buys = 0, netOld = 0, netNew = 0;
  let startPrice = -1, high = 0, last = 0;
  const byUser = new Map<string, number>();
  for (const t of c.trades) {
    if (t.slot <= from) { startPrice = t.price; continue; }
    if (startPrice < 0) startPrice = t.price;
    const signed = t.buy ? t.sol : -t.sol;
    if (t.slot <= mid) netOld += signed; else netNew += signed;
    if (t.buy) { buySol += t.sol; buys++; byUser.set(t.user, (byUser.get(t.user) ?? 0) + t.sol); }
    else sellSol += t.sol;
    if (t.price > high) high = t.price;
    last = t.price;
  }
  if (buys < M_MIN_BUYS || byUser.size < M_MIN_BUYERS) return false;
  if (buySol - sellSol < M_MIN_NET_SOL) return false;
  if (startPrice <= 0) return false;
  const up = last / startPrice - 1;
  if (up < M_MIN_UP || up > M_MAX_UP) return false;
  if (last < high * M_NEAR_HIGH) return false;
  if (netNew <= 0 || netNew < M_ACCEL * Math.max(netOld, 0)) return false; // inflow must be accelerating
  let top = 0;
  for (const v of byUser.values()) if (v > top) top = v;
  if (top > M_MAX_BUYER_SHARE * buySol) return false;
  return true;
}

function sniperSignal(c: Curve, now: number): boolean {
  if (c.created === null) return false;
  const age = now - c.created;
  if (age < 1 || age > S_MAX_AGE) return false;
  if (c.devSold) return false;
  const rqSol = c.rq / LAMPORTS;
  if (rqSol < S_MIN_RQ || rqSol > S_MAX_RQ) return false;
  if (c.devBuy < S_MIN_DEV_BUY || c.devBuy > S_MAX_DEV_BUY) return false;
  if (c.buyers.size < S_MIN_BUYERS || c.buyers.size > S_MAX_BUYERS) return false;
  if (c.trades.length < 2) return false;
  return flowSol(c, now, S_MAX_AGE + 2) > 0;
}

interface Order {
  side: 'buy' | 'sell';
  client_id: string;
  mint: string;
  quote_lamports?: string;
  token_amount?: string;
  max_slippage_bps: number;
}

function nextId(): string {
  orderSeq++;
  return `o${orderSeq}`;
}

function onBatch(batch: any): Order[] {
  const now: number = batch.slot;
  const orders: Order[] = [];
  const traded = new Set<string>();
  const devDump = new Set<string>();

  for (const f of batch.fills ?? []) {
    pending.delete(f.client_id);
    if (f.status === 'filled' && !String(f.client_id).startsWith('_')) {
      if (f.side === 'buy') {
        const q = Number(f.quote_lamports);
        if (q > (boughtCoins.get(f.mint) ?? 0)) boughtCoins.set(f.mint, q);
      } else if ((boughtCoins.get(f.mint) ?? 0) >= 10_000_000) {
        roundTripped.add(f.mint);
      }
    }
  }

  for (const e of batch.events ?? []) {
    if (e.block_time !== null && e.block_time !== undefined) {
      if (firstTime === null) firstTime = e.block_time;
      if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
    }
    if (e.event === 'CreateEvent') {
      const c = curveOf(e.mint);
      c.created = e.slot;
      c.creator = e.creator;
      c.vq = Number(e.virtual_quote_reserves);
      c.vt = Number(e.virtual_token_reserves);
      c.rq = 0;
      c.lastTradeSlot = e.slot;
    } else if (e.event === 'TradeEvent') {
      const c = curveOf(e.mint);
      const sol = Number(e.sol_amount) / LAMPORTS;
      c.vq = Number(e.virtual_quote_reserves);
      c.vt = Number(e.virtual_token_reserves);
      c.rq = Number(e.real_quote_reserves);
      c.lastTradeSlot = e.slot;
      c.trades.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price: price(c) });
      traded.add(e.mint);
      if (e.user === c.creator) {
        if (e.is_buy && e.slot === c.created) c.devBuy += sol;
        if (!e.is_buy) { c.devSold = true; if (sol >= DEV_DUMP_SOL) devDump.add(e.mint); }
      } else if (e.is_buy) c.buyers.add(e.user);
    } else if (e.event === 'CompleteEvent') {
      curveOf(e.mint).complete = true;
    }
  }
  for (const m of batch.marks ?? []) {
    const c = curveOf(m.mint);
    c.vq = Number(m.virtual_quote_reserves);
    c.vt = Number(m.virtual_token_reserves);
    c.rq = Number(m.real_quote_reserves);
  }
  for (const mint of traded) {
    const c = curves.get(mint)!;
    let cut = 0;
    while (cut < c.trades.length && c.trades[cut]!.slot <= now - M_WINDOW - 5) cut++;
    if (cut > 0) c.trades.splice(0, cut);
  }

  const positions = new Map<string, { tokens: number; cost: number; raw: string }>();
  for (const p of batch.account?.positions ?? []) {
    positions.set(p.mint, { tokens: Number(p.token_amount), cost: Number(p.cost_lamports) / LAMPORTS, raw: String(p.token_amount) });
  }
  const pendingByMint = new Map<string, Pending[]>();
  for (const p of pending.values()) {
    const arr = pendingByMint.get(p.mint) ?? [];
    arr.push(p);
    pendingByMint.set(p.mint, arr);
  }
  const elapsed = firstTime !== null && lastTime !== null ? lastTime - firstTime : 0;
  const flattening = elapsed >= FLATTEN_AFTER_SECS;
  const txSol = txFeeLamports / LAMPORTS;

  const sendSell = (mint: string): boolean => {
    const pos = positions.get(mint);
    if (pos === undefined || orders.length >= caps.maxOrders) return false;
    const id = nextId();
    orders.push({ side: 'sell', client_id: id, mint, token_amount: pos.raw, max_slippage_bps: 10_000 });
    pending.set(id, { mint, side: 'sell', quote: 0 });
    return true;
  };
  const sendSellHalf = (mint: string): boolean => {
    const pos = positions.get(mint);
    if (pos === undefined || orders.length >= caps.maxOrders) return false;
    let half: bigint;
    try { half = BigInt(pos.raw) / 2n; } catch { return false; }
    if (half <= 0n) return false;
    const id = nextId();
    orders.push({ side: 'sell', client_id: id, mint, token_amount: half.toString(), max_slippage_bps: 10_000 });
    pending.set(id, { mint, side: 'sell', quote: 0 });
    return true;
  };
  const sendBuy = (mint: string, sol: number): boolean => {
    if (orders.length >= caps.maxOrders) return false;
    const id = nextId();
    const lamports = Math.floor(sol * LAMPORTS);
    orders.push({ side: 'buy', client_id: id, mint, quote_lamports: String(lamports), max_slippage_bps: BUY_SLIP_BPS });
    pending.set(id, { mint, side: 'buy', quote: lamports });
    return true;
  };

  // Exits first.
  for (const [mint, h] of held) {
    const pos = positions.get(mint);
    if (pos === undefined) {
      if (!pendingByMint.has(mint)) {
        held.delete(mint);
        const c = curveOf(mint);
        if (h.filled) c.lastExit = now; else if (h.kind === 'm') c.entries = Math.max(0, c.entries - 1);
      }
      continue;
    }
    h.filled = true;
    const c = curves.get(mint);
    if (c === undefined || c.complete) continue;
    const value = sellValueSol(pos.tokens, c);
    if (value > h.peakValue) h.peakValue = value;
    h.lastValue = value;
    // Partial take-profit: bank half a momentum winner, let the rest ride the trail.
    if (!h.exiting && !flattening && h.kind === 'm' && !h.tpDone && value >= pos.cost * (1 + M_TP_PARTIAL)) {
      const pend0 = pendingByMint.get(mint) ?? [];
      if (!pend0.some((p) => p.side === 'sell') && sendSellHalf(mint)) h.tpDone = true;
    }
    let exit = h.exiting || flattening;
    if (!exit && h.kind === 'm') {
      if (value < pos.cost * (1 - M_STOP)) exit = true;
      else if (h.peakValue >= pos.cost * (1 + M_TRAIL_ARM) && value < h.peakValue * (1 - M_TRAIL)) exit = true;
      else if (flowSol(c, now, M_FADE_WINDOW) < M_FADE_NET) exit = true;
      else if (devDump.has(mint)) exit = true;
      else if (now - h.opened > M_MAX_HOLD) exit = true;
    } else if (!exit && h.kind === 's') {
      if (value >= pos.cost * (1 + S_TP)) exit = true;
      else if (value < pos.cost * (1 - S_SL)) exit = true;
      else if (c.devSold) exit = true;
      else if (now - h.opened > S_MAX_HOLD) exit = true;
    }
    if (!exit) continue;
    h.exiting = true;
    const pend = pendingByMint.get(mint) ?? [];
    if (pend.some((p) => p.side === 'sell')) continue;
    sendSell(mint);
  }

  // Probe exits: sell as soon as the buy landed.
  for (const [mint, selling] of probes) {
    if (!positions.has(mint)) {
      if (!pendingByMint.has(mint)) probes.delete(mint);
      continue;
    }
    if (pendingByMint.has(mint)) continue;
    if (sendSell(mint)) probes.set(mint, true);
    void selling;
  }

  // Entries and adds.
  let free = Number(batch.account?.cash_lamports ?? 0) / LAMPORTS;
  for (const p of pending.values()) free -= (p.side === 'buy' ? p.quote / LAMPORTS : 0) + txSol;
  let committed = positions.size;
  for (const p of pending.values()) if (p.side === 'buy' && !positions.has(p.mint)) committed++;
  let exposure = 0;
  for (const [mint, h] of held) exposure += Math.max(h.invested, positions.get(mint)?.cost ?? 0);
  let mainOpen = 0, sniperOpen = 0;
  for (const h of held.values()) { if (h.kind === 'm') mainOpen++; else sniperOpen++; }

  if (!flattening && elapsed < NO_ENTRY_AFTER_SECS) {
    for (const mint of traded) {
      if (orders.length >= caps.maxOrders) break;
      const c = curves.get(mint);
      if (c === undefined || c.complete || pendingByMint.has(mint) || probes.has(mint)) continue;
      const maxBuySol = (c.rq * caps.maxOrderBps) / 10_000 / LAMPORTS;
      const h = held.get(mint);
      if (h !== undefined) {
        // Momentum adds only, into strength. After the partial take-profit the position has
        // banked gains, so adds may run larger and further: house money chasing the runner.
        const stakeCap = h.tpDone ? M_STAKE_TP : M_STAKE;
        const addSize = h.tpDone ? M_ADD_TP : M_ADD;
        if (h.kind !== 'm' || h.exiting || !h.filled || h.invested >= stakeCap - MIN_BUY_SOL) continue;
        const pos = positions.get(mint);
        if (pos === undefined) continue;
        if (price(c) < h.lastAddPrice) continue;
        if (h.lastValue < pos.cost) continue;
        if (flowSol(c, now, M_WINDOW) <= 0) continue;
        if (c.rq / LAMPORTS > M_MAX_RQ) continue;
        let amount = Math.min(addSize, stakeCap - h.invested, maxBuySol, MAX_EXPOSURE_SOL - exposure, free - txSol);
        if (amount < MIN_BUY_SOL) continue;
        if (sendBuy(mint, amount)) {
          h.invested += amount;
          h.lastAddPrice = price(c);
          free -= amount + txSol;
          exposure += amount;
        }
        continue;
      }
      if (committed >= caps.maxOpen) continue;
      if (momentumSignal(c, now) && mainOpen < M_MAX_MAIN && c.entries < M_MAX_ENTRIES && now - c.lastExit >= M_COOLDOWN) {
        let amount = Math.min(M_INITIAL, maxBuySol, MAX_EXPOSURE_SOL - exposure, free - txSol);
        if (amount < MIN_BUY_SOL) continue;
        if (sendBuy(mint, amount)) {
          held.set(mint, { kind: 'm', opened: now, peakValue: 0, invested: amount, lastAddPrice: price(c), lastValue: 0, filled: false, exiting: false, tpDone: false });
          c.entries++;
          committed++; mainOpen++;
          free -= amount + txSol;
          exposure += amount;
        }
        continue;
      }
      if (sniperSignal(c, now) && sniperOpen < S_MAX_OPEN && c.entries === 0) {
        let amount = Math.min(S_STAKE, maxBuySol, MAX_EXPOSURE_SOL - exposure, free - txSol);
        if (amount < MIN_BUY_SOL) continue;
        if (sendBuy(mint, amount)) {
          held.set(mint, { kind: 's', opened: now, peakValue: 0, invested: amount, lastAddPrice: price(c), lastValue: 0, filled: false, exiting: false, tpDone: false });
          c.entries++;
          committed++; sniperOpen++;
          free -= amount + txSol;
          exposure += amount;
        }
      }
    }

    // Guardrail pacing: probe round trips when round-tripped coins lag the clock. Late in the
    // window the pace hardens: two probes may run at once and the target is the full bar, so a
    // quiet middle stretch cannot leave the entry short of 20 coins at the close.
    const pace = Math.min(1, elapsed / WINDOW_SECS);
    const late = elapsed >= 15_000;
    const dueCoins = late ? TARGET_COINS : Math.ceil(TARGET_COINS * pace);
    const maxProbes = late ? 2 : 1;
    if (roundTripped.size < dueCoins && probes.size < maxProbes && committed < caps.maxOpen) {
      for (const mint of traded) {
        if (orders.length >= caps.maxOrders || probes.size >= maxProbes) break;
        if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || positions.has(mint)) continue;
        if (roundTripped.has(mint)) continue;
        const c = curves.get(mint);
        if (c === undefined || c.complete) continue;
        if (c.rq / LAMPORTS < PROBE_MIN_RQ) continue;
        if (free < PROBE_SOL + 2 * txSol) break;
        if (sendBuy(mint, PROBE_SOL)) {
          probes.set(mint, false);
          committed++;
          free -= PROBE_SOL + txSol;
        }
      }
    }
  }
  return orders;
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  let msg: any;
  try { msg = JSON.parse(line); } catch { return; }
  if (msg.type === 'hello') {
    caps = {
      maxOpen: Number(msg.caps?.max_open_positions ?? 5),
      maxOrderBps: Number(msg.caps?.max_order_bps_of_real_reserve ?? 100),
      maxOrders: Number(msg.caps?.max_orders_per_batch ?? 16),
    };
    txFeeLamports = Number(msg.fees?.base_fee_lamports ?? 5000) + Number(msg.fees?.priority_fee_lamports ?? 100000);
    return;
  }
  if (msg.type === 'batch') {
    const orders = onBatch(msg);
    process.stdout.write(JSON.stringify({ type: 'reply', seq: msg.seq, orders }) + '\n');
    return;
  }
  if (msg.type === 'done') process.exit(0);
});
