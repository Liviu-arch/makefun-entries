// Pump.fun 6H paper bot, second build. Protocol agent-fun/replay/v2: NDJSON lines on stdin
// (hello, then one batch per slot, then done), exactly one reply per batch on stdout echoing
// the batch seq, orders inside the reply.
//
// What the dev-window event study said, and what this bot does with it:
// - Forward returns after a momentum blip are near zero on median; the coins that run are the
//   ones with broad, fresh activity: many distinct buyers in the last 30 slots, several of
//   them in the last 10, no single wallet dominating the buy side, and price already up hard
//   (a 50%+ window rise continued better than a 5% one). Acceleration ratios and sell ratios
//   carried almost no signal, so they are loose gates here, not the core filter.
// - Fresh launches in the first slots are mostly dead curves, and buying after traction
//   shows means buying the top of the launch spike. The young sleeve buys early instead:
//   a creator with modest skin in the game, two to six outside buyers in, flow positive.
// - Exits harvest rather than ride. Pump spikes revert fast, so a momentum position banks
//   in full at +12%; losers are cut on a stop, a flow fade, or a time stop, and adds go
//   only into confirmed strength (price stepped up, position already green, flow still
//   in). Stake per coin and total exposure are capped so one gap-down cannot sink the run.
// - Guardrail: at least 20 coins need a round trip with a buy of 0.01 SOL or more. Momentum
//   and young positions count toward it; probe round trips (buy a liquid, rising curve, sell
//   on the next batch) fill the gap on a pace set in block time, front-loaded so the bar is
//   met well before the close instead of in a late scramble.
// - Zero rejected orders is a target: buys respect the 1%-of-real-reserve cap with margin,
//   the open-position cap counts pending buys, free cash nets out pending orders and tx
//   fees, and sells are only sent for tokens the account actually holds with no sell already
//   in flight.
// Deterministic: no clock reads, no randomness; candidate ranking sorts by a fixed score
// with the mint string as tie-break, and every other loop follows stream insertion order.

import { createInterface } from 'node:readline';

const LAMPORTS = 1_000_000_000;
const CURVE_FEE = 0.0125; // protocol 95 bps + creator 30 bps fallback
const WINDOW_SECS = 21_600; // 6h final window, pacing only

// Momentum sleeve: activity-gated entries on curves that already showed broad demand.
// Tuned on four 6h slices of the dev window, preferring flat regions of the sweep over
// single best cells: buyers 12, fresh buys 4, buyer share 0.30 and a 12% harvest target
// each sat on a plateau, and the harvest beat riding winners (spikes revert fast).
const M_WINDOW = 30; // slots of tape read for the entry signal
const M_MIN_AGE = 300; // slots since CreateEvent; younger curves belong to the young sleeve
const M_MIN_NET_SOL = 1.0;
const M_MIN_BUYS = 5;
const M_MIN_BUYERS = 12; // distinct buying wallets in the window
const M_FRESH_BUYS = 4; // buy trades in the last 10 slots
const M_MIN_UP = 0.05;
const M_MAX_UP = 1.5; // hard rises continued; do not cap them out
const M_NEAR_HIGH = 0.95;
const M_ACCEL = 0.8; // newer-half net inflow at least this share of the older half's
const M_MAX_BUYER_SHARE = 0.3; // no single wallet may dominate the buy side
const M_MAX_SELL_RATIO = 0.8; // window sell SOL at most this share of buy SOL
const M_MIN_RQ = 8; // real SOL reserve bounds at entry
const M_MAX_RQ = 50;
const M_SCORE_MIN = 35; // ranking-score floor: breadth plus freshness plus net inflow
const M_INITIAL = 0.03; // SOL first buy
const M_ADD = 0.08; // SOL per add
const M_STAKE = 0.3; // SOL max cost per momentum position
const M_ADD_STEP = 0.02; // add only once price is this far above the last add
const M_ADD_UP = 0.06; // add only while close value is at least cost * (1 + this)
const M_STOP = 0.1;
const M_TRAIL = 0.3;
const M_TRAIL_ARM = 0.08;
const M_TP_FULL = 0.12; // harvest the whole position once value reaches cost * (1 + this)
const M_FADE_WINDOW = 20;
const M_FADE_NET = -0.5; // exit when window flow falls below this (SOL)
const M_TIME_STOP = 400; // slots; exit if not up M_TIME_STOP_UP by then
const M_TIME_STOP_UP = 0.05;
const M_MAX_HOLD = 1200; // slots
const M_COOLDOWN = 150;
const M_MAX_MAIN = 3;
const DEV_DUMP_SOL = 0.5; // creator sell this big while held -> exit

// Young sleeve: fresh launches bought early, before the crowd. The sweep rejected the
// "wait for traction" version (it buys the top of the launch spike): what held up was a
// creator with modest skin in the game, two to six outside buyers already in, and flow
// still positive. Small stake, quick harvest, short clock.
const Y_MAX_AGE = 8; // slots since create
const Y_MIN_BUYERS = 2; // distinct non-creator buyers already in
const Y_MAX_BUYERS = 6; // more than this and the launch spike is already crowded
const Y_MIN_DEV_BUY = 0.3; // creator SOL bought at create
const Y_MAX_DEV_BUY = 2.0; // bigger reads as a bundled launch
const Y_MIN_RQ = 0.5;
const Y_MAX_RQ = 30;
const Y_STAKE = 0.03; // SOL per launch
const Y_TP = 0.15;
const Y_SL = 0.08;
const Y_MAX_HOLD = 30; // slots
const Y_MAX_OPEN = 3;

// Shared risk + guardrail pacing
const MAX_EXPOSURE_SOL = 3;
const BUY_SLIP_BPS = 2000;
const PROBE_SLIP_BPS = 2000;
const MIN_BUY_SOL = 0.01;
const TARGET_COINS = 24;
const PROBE_SOL = 0.015;
const PROBE_MIN_RQ = 5;
const PROBE_PACE_SECS = 21_600; // guardrail pace spread over the window
const NO_ENTRY_AFTER_SECS = 18_000;
const FLATTEN_AFTER_SECS = 19_800;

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
  vq: number; // virtual quote reserves, lamports
  vt: number; // virtual token reserves
  rq: number; // real quote reserves, lamports
  trades: Trade[];
  devBuy: number; // creator SOL bought in the create slot
  devSold: boolean;
  buyers: Set<string>; // distinct non-creator buyers, all time
  entries: number;
  lastExit: number;
  score: number; // candidate ranking score from the latest signal read
}

interface Held {
  kind: 'm' | 'y';
  opened: number;
  peakValue: number;
  lastAddPrice: number;
  lastValue: number;
  filled: boolean;
  exiting: boolean;
}

interface Pending {
  mint: string;
  side: 'buy' | 'sell';
  quote: number; // lamports for buys
}

interface Order {
  side: 'buy' | 'sell';
  client_id: string;
  mint: string;
  quote_lamports?: string;
  token_amount?: string;
  max_slippage_bps: number;
}

const curves = new Map<string, Curve>();
const held = new Map<string, Held>();
const probes = new Map<string, boolean>(); // mint -> sell sent?
const pending = new Map<string, Pending>(); // client_id -> order
const roundTripped = new Set<string>(); // coins with a filled buy >= 0.01 SOL and a later sell fill
const boughtCoins = new Map<string, number>(); // mint -> largest filled buy, lamports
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
      entries: 0,
      lastExit: -1e12, score: 0,
    };
    curves.set(mint, c);
  }
  return c;
}

function price(c: Curve): number {
  return c.vt > 0 ? c.vq / c.vt : 0;
}

// What selling `tokens` now would net, curve fee and tx fee deducted, in SOL.
function sellValueSol(tokens: number, c: Curve): number {
  if (tokens <= 0 || c.vt <= 0) return 0;
  return ((tokens * c.vq) / (c.vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txFeeLamports / LAMPORTS;
}

// Net recorded SOL (buys minus sells) over the last `w` slots.
function flowSol(c: Curve, now: number, w: number): number {
  let net = 0;
  for (let i = c.trades.length - 1; i >= 0; i--) {
    const t = c.trades[i]!;
    if (t.slot <= now - w) break;
    net += t.buy ? t.sol : -t.sol;
  }
  return net;
}

// Activity-gated momentum read. Also refreshes the candidate ranking score: broad fresh
// demand ranks first when several coins signal in the same batch.
function momentumSignal(c: Curve, now: number): boolean {
  const rqSol = c.rq / LAMPORTS;
  if (rqSol < M_MIN_RQ || rqSol > M_MAX_RQ) return false;
  if (c.created === null || now - c.created < M_MIN_AGE) return false;
  const from = now - M_WINDOW;
  const mid = now - M_WINDOW / 2;
  let buySol = 0, sellSol = 0, buys = 0, netOld = 0, netNew = 0, fresh = 0;
  let startPrice = -1, high = 0, last = 0;
  const byUser = new Map<string, number>();
  for (const t of c.trades) {
    if (t.slot <= from) { startPrice = t.price; continue; }
    if (startPrice < 0) startPrice = t.price;
    const signed = t.buy ? t.sol : -t.sol;
    if (t.slot <= mid) netOld += signed; else netNew += signed;
    if (t.buy) {
      buySol += t.sol; buys++;
      byUser.set(t.user, (byUser.get(t.user) ?? 0) + t.sol);
      if (t.slot > now - 10) fresh++;
    } else sellSol += t.sol;
    if (t.price > high) high = t.price;
    last = t.price;
  }
  if (buys < M_MIN_BUYS || byUser.size < M_MIN_BUYERS || fresh < M_FRESH_BUYS) return false;
  const net = buySol - sellSol;
  if (net < M_MIN_NET_SOL) return false;
  if (sellSol > M_MAX_SELL_RATIO * buySol) return false;
  if (startPrice <= 0) return false;
  const up = last / startPrice - 1;
  if (up < M_MIN_UP || up > M_MAX_UP) return false;
  if (last < high * M_NEAR_HIGH) return false;
  if (netNew <= 0 || netNew < M_ACCEL * Math.max(netOld, 0)) return false;
  let top = 0;
  for (const v of byUser.values()) if (v > top) top = v;
  if (top > M_MAX_BUYER_SHARE * buySol) return false;
  c.score = byUser.size + 2 * fresh + 20 * (net / rqSol) + buys;
  return true;
}

// Young-launch read: early, uncrowded, creator has skin in the game, flow still in.
function youngSignal(c: Curve, now: number): boolean {
  if (c.created === null) return false;
  const age = now - c.created;
  if (age < 2 || age > Y_MAX_AGE) return false;
  if (c.devSold) return false;
  const rqSol = c.rq / LAMPORTS;
  if (rqSol < Y_MIN_RQ || rqSol > Y_MAX_RQ) return false;
  if (c.devBuy < Y_MIN_DEV_BUY || c.devBuy > Y_MAX_DEV_BUY) return false;
  if (c.buyers.size < Y_MIN_BUYERS || c.buyers.size > Y_MAX_BUYERS) return false;
  return flowSol(c, now, 10) > 0;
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

  // Fills first: clear pending, track round trips for the guardrail.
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

  // Events: fold creates, trades and completes into the curve book.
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
    } else if (e.event === 'TradeEvent') {
      const c = curveOf(e.mint);
      const sol = Number(e.sol_amount) / LAMPORTS;
      c.vq = Number(e.virtual_quote_reserves);
      c.vt = Number(e.virtual_token_reserves);
      c.rq = Number(e.real_quote_reserves);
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
    momentumSignal(c, now); // refresh ranking score on fresh tape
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
  const sendBuy = (mint: string, sol: number, slip: number): boolean => {
    if (orders.length >= caps.maxOrders) return false;
    const lamports = Math.floor(sol * LAMPORTS);
    if (lamports <= 0) return false;
    const id = nextId();
    orders.push({ side: 'buy', client_id: id, mint, quote_lamports: String(lamports), max_slippage_bps: slip });
    pending.set(id, { mint, side: 'buy', quote: lamports });
    return true;
  };

  // Exits first, so a slot spent selling is never crowded out by entries.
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
    const pend = pendingByMint.get(mint) ?? [];
    const sellInFlight = pend.some((p) => p.side === 'sell');
    let exit = h.exiting || flattening;
    if (!exit && h.kind === 'm') {
      // Harvest first: pump spikes revert fast, so bank the whole position at the target
      // instead of riding it back down. The trailing stop only guards the slower climbs
      // that never reach the harvest in one move.
      if (value >= pos.cost * (1 + M_TP_FULL)) exit = true;
      else if (value < pos.cost * (1 - M_STOP)) exit = true;
      else if (h.peakValue >= pos.cost * (1 + M_TRAIL_ARM) && value < h.peakValue * (1 - M_TRAIL)) exit = true;
      else if (flowSol(c, now, M_FADE_WINDOW) < M_FADE_NET) exit = true;
      else if (devDump.has(mint)) exit = true;
      else if (now - h.opened > M_TIME_STOP && value < pos.cost * (1 + M_TIME_STOP_UP)) exit = true;
      else if (now - h.opened > M_MAX_HOLD) exit = true;
    } else if (!exit && h.kind === 'y') {
      if (value >= pos.cost * (1 + Y_TP)) exit = true;
      else if (value < pos.cost * (1 - Y_SL)) exit = true;
      else if (c.devSold) exit = true;
      else if (flowSol(c, now, 8) < 0) exit = true;
      else if (now - h.opened > Y_MAX_HOLD) exit = true;
    }
    if (!exit) continue;
    h.exiting = true;
    if (sellInFlight) continue;
    sendSell(mint);
  }

  // Probe exits: sell as soon as the buy landed.
  for (const [mint] of probes) {
    if (!positions.has(mint)) {
      if (!pendingByMint.has(mint)) probes.delete(mint);
      continue;
    }
    if (pendingByMint.has(mint)) continue;
    if (sendSell(mint)) probes.set(mint, true);
  }

  // Entries and adds. Free cash and committed slots net out everything in flight.
  let free = Number(batch.account?.cash_lamports ?? 0) / LAMPORTS;
  for (const p of pending.values()) free -= (p.side === 'buy' ? p.quote / LAMPORTS : 0) + txSol;
  let committed = positions.size;
  for (const p of pending.values()) if (p.side === 'buy' && !positions.has(p.mint)) committed++;
  let exposure = 0;
  for (const [mint] of held) exposure += positions.get(mint)?.cost ?? 0;
  for (const p of pending.values()) if (p.side === 'buy') exposure += p.quote / LAMPORTS;
  let mainOpen = 0, youngOpen = 0;
  for (const h of held.values()) { if (h.kind === 'm') mainOpen++; else youngOpen++; }

  if (!flattening && elapsed < NO_ENTRY_AFTER_SECS) {
    // Rank this slot's traded coins by signal score, mint as the fixed tie-break.
    const ranked = [...traded].sort((a, b) => {
      const d = (curves.get(b)?.score ?? 0) - (curves.get(a)?.score ?? 0);
      return d !== 0 ? d : a < b ? -1 : 1;
    });
    for (const mint of ranked) {
      if (orders.length >= caps.maxOrders) break;
      const c = curves.get(mint);
      if (c === undefined || c.complete || pendingByMint.has(mint) || probes.has(mint)) continue;
      // The cap is 1% of real reserve at decision time; stay 1% under it for rounding.
      const maxBuySol = ((c.rq * caps.maxOrderBps) / 10_000 / LAMPORTS) * 0.99;
      const h = held.get(mint);
      if (h !== undefined) {
        // Adds only into confirmed strength: price stepped up, position green, flow in.
        if (h.kind !== 'm' || h.exiting || !h.filled) continue;
        const pos = positions.get(mint);
        if (pos === undefined || pos.cost >= M_STAKE - MIN_BUY_SOL) continue;
        if (price(c) < h.lastAddPrice * (1 + M_ADD_STEP)) continue;
        if (h.lastValue < pos.cost * (1 + M_ADD_UP)) continue;
        if (flowSol(c, now, M_WINDOW) < 0.3) continue;
        if (c.rq / LAMPORTS > M_MAX_RQ) continue;
        const amount = Math.min(M_ADD, M_STAKE - pos.cost, maxBuySol, MAX_EXPOSURE_SOL - exposure, free - txSol);
        if (amount < MIN_BUY_SOL) continue;
        if (sendBuy(mint, amount, BUY_SLIP_BPS)) {
          h.lastAddPrice = price(c);
          free -= amount + txSol;
          exposure += amount;
        }
        continue;
      }
      if (committed >= caps.maxOpen) continue;
      if (momentumSignal(c, now) && c.score >= M_SCORE_MIN && mainOpen < M_MAX_MAIN && c.entries < 1 && now - c.lastExit >= M_COOLDOWN) {
        const amount = Math.min(M_INITIAL, maxBuySol, MAX_EXPOSURE_SOL - exposure, free - txSol);
        if (amount < MIN_BUY_SOL) continue;
        if (sendBuy(mint, amount, BUY_SLIP_BPS)) {
          held.set(mint, { kind: 'm', opened: now, peakValue: 0, lastAddPrice: price(c), lastValue: 0, filled: false, exiting: false });
          c.entries++;
          committed++; mainOpen++;
          free -= amount + txSol;
          exposure += amount;
        }
        continue;
      }
      if (youngSignal(c, now) && youngOpen < Y_MAX_OPEN && c.entries === 0) {
        const amount = Math.min(Y_STAKE, maxBuySol, MAX_EXPOSURE_SOL - exposure, free - txSol);
        if (amount < MIN_BUY_SOL) continue;
        if (sendBuy(mint, amount, BUY_SLIP_BPS)) {
          held.set(mint, { kind: 'y', opened: now, peakValue: 0, lastAddPrice: price(c), lastValue: 0, filled: false, exiting: false });
          c.entries++;
          committed++; youngOpen++;
          free -= amount + txSol;
          exposure += amount;
        }
      }
    }

    // Guardrail pacing: probes fill the gap between round-tripped coins and the pace.
    // Held positions with a qualifying buy count as in-flight round trips, so probes only
    // run when the sleeves are not already covering the bar.
    const pace = Math.min(1, elapsed / PROBE_PACE_SECS);
    const dueCoins = Math.ceil(TARGET_COINS * pace);
    const maxProbes = elapsed >= 15_000 ? 2 : 1;
    let inFlightTrips = roundTripped.size + probes.size;
    for (const mint of held.keys()) if ((boughtCoins.get(mint) ?? 0) >= 10_000_000) inFlightTrips++;
    if (inFlightTrips < dueCoins && probes.size < maxProbes && committed < caps.maxOpen) {
      const probeRanked = [...traded].sort((a, b) => {
        const ca = curves.get(a), cb = curves.get(b);
        const d = (cb ? flowSol(cb, now, M_WINDOW) : 0) - (ca ? flowSol(ca, now, M_WINDOW) : 0);
        return d !== 0 ? d : a < b ? -1 : 1;
      });
      for (const mint of probeRanked) {
        if (orders.length >= caps.maxOrders || probes.size >= maxProbes) break;
        if (held.has(mint) || probes.has(mint) || pendingByMint.has(mint) || positions.has(mint)) continue;
        if (roundTripped.has(mint)) continue;
        const c = curves.get(mint);
        if (c === undefined || c.complete) continue;
        if (c.rq / LAMPORTS < PROBE_MIN_RQ) continue;
        if (flowSol(c, now, M_WINDOW) < -0.5) continue; // never probe into a dump
        if (free < PROBE_SOL + 2 * txSol) break;
        if (sendBuy(mint, PROBE_SOL, PROBE_SLIP_BPS)) {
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
