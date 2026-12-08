// Token Radar model v2 ("radar-2"): snapshot in, ranked pre-token board out.
//
// The question the board answers: which protocol that records no token yet is worth
// farming next, and what exactly do I do about it? Implied value is derived only from
// the snapshot's own figures, with five stated factors:
//
//   base       = tvl_usd x 0.30          (a token, if one launches, is priced off TVL)
//   growth     = 1 + clamp(change_7d, -50, 100) / 100 x 0.60
//   maturity   = 0.55 + min(age_days, 720) / 720 x 0.45   (unknown age: 270 days)
//   chains     = 1 + 0.04 x min(extra chains beyond the first, 5)
//   heat       = 1 + clamp(category median 7d change, -20, 40) / 100 x 0.25
//   implied    = round(base x growth x maturity x chains x heat)
//
// The board always carries the snapshot's whole watchlist (the floor) and adds the
// strongest early protocols below that floor, chosen by implied value rather than raw
// TVL, so a small fast-growing protocol can outrank a large stagnant one. No protocol
// name is special-cased anywhere: one function scores every row, and every farm plan
// is built from the protocol's own category, chains, TVL and age.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConstants {
  base_multiple: number;
  growth_weight: number;
  growth_floor: number;
  growth_cap: number;
  maturity_floor: number;
  maturity_range: number;
  maturity_days: number;
  unknown_age_days: number;
  chain_step: number;
  chain_cap: number;
  heat_weight: number;
  heat_floor: number;
  heat_cap: number;
}

export const MODEL: ModelConstants = {
  base_multiple: 0.3,
  growth_weight: 0.6,
  growth_floor: -50,
  growth_cap: 100,
  maturity_floor: 0.55,
  maturity_range: 0.45,
  maturity_days: 720,
  unknown_age_days: 270,
  chain_step: 0.04,
  chain_cap: 5,
  heat_weight: 0.25,
  heat_floor: -20,
  heat_cap: 40,
};

export const MODEL_VERSION = 'radar-2';
export const EARLY_ROWS = 220;
export const LIVE_ROWS = 24;

export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  watchlist: boolean;
  age_days: number | null;
  implied_value_usd: number;
  model: {
    base_multiple: number;
    growth_pct: number;
    growth_multiplier: number;
    maturity_multiplier: number;
    chain_multiplier: number;
    heat_multiplier: number;
    category_heat_pct: number;
    age_days: number | null;
  };
  signals: string[];
  farm_steps: string[];
}

export interface RadarRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  implied_value_usd: number;
  watchlist: boolean;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
  heat_multiplier: number;
  signals: string[];
  farm_steps: string[];
}

export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  total_implied_usd: number;
  rows: RadarRow[];
  live: LiveRow[];
}

export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;
const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && p.category !== 'CEX' && !VERSIONED.test(p.name);
}

/** Median 7d change per category across rankable protocols: the category's heat. */
export function categoryHeat(snapshot: Snapshot): Map<string, number> {
  const groups = new Map<string, number[]>();
  for (const p of snapshot.protocols) {
    if (!isRankable(p) || p.change_7d === null) continue;
    const key = p.category ?? 'Other';
    const list = groups.get(key) ?? [];
    list.push(p.change_7d);
    groups.set(key, list);
  }
  const heat = new Map<string, number>();
  for (const [key, list] of groups) {
    const sorted = [...list].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    heat.set(key, sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2);
  }
  return heat;
}

export interface Scored {
  implied: number;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  heatMult: number;
  heatPct: number;
  age: number | null;
}

export function impliedValue(p: SnapshotProtocol, asOf: string, heat: Map<string, number>, model: ModelConstants): Scored {
  const age = ageDays(asOf, p.listed_at);
  const growthPct = clamp(finite(p.change_7d, 0), model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (clamp(ageForModel, 0, model.maturity_days) / model.maturity_days) * model.maturity_range;
  const chainMult = 1 + model.chain_step * Math.min(Math.max(p.chains.length - 1, 0), model.chain_cap);
  const heatPct = clamp(heat.get(p.category ?? 'Other') ?? 0, model.heat_floor, model.heat_cap);
  const heatMult = 1 + (heatPct / 100) * model.heat_weight;
  const implied = Math.max(1, Math.round(p.tvl_usd * model.base_multiple * growthMult * maturityMult * chainMult * heatMult));
  return { implied, growthPct, growthMult, maturityMult, chainMult, heatMult, heatPct, age };
}

export function fmtUsd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${Math.round(n)}`;
}

function signalsFor(p: SnapshotProtocol, s: Scored, watchlist: boolean): string[] {
  const out: string[] = [`TVL ${fmtUsd(p.tvl_usd)}`];
  if (p.change_7d !== null) out.push(`7d ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}%`);
  out.push(s.age === null ? 'age unrecorded' : `${s.age}d tracked`);
  out.push(p.chains.length === 1 ? `on ${p.chains[0]}` : `${p.chains.length} chains`);
  if (Math.abs(s.heatPct) >= 1) out.push(`${p.category ?? 'category'} heat ${s.heatPct >= 0 ? '+' : ''}${s.heatPct.toFixed(1)}%`);
  out.push(watchlist ? 'watchlist' : 'early find');
  return out;
}

interface Step { text: string; cost: string; time: string }

function stepText(step: Step): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Keep the position open and recheck weekly.`;
  return s;
}

function capitalFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 5e9) return 300;
  if (p.tvl_usd >= 1e9) return 200;
  if (p.tvl_usd >= 1e8) return 120;
  if (p.tvl_usd >= 2e7) return 75;
  return 50;
}

function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 60;
  if (age < 365) return 45;
  return 30;
}

/** Two category-specific actions: the qualifying core move, then the depth move. */
function actionsFor(p: SnapshotProtocol, capital: number, chain: string): [string, string] {
  const c = (p.category ?? '').toLowerCase();
  const n = p.name;
  const gas = capital >= 200 ? 8 : 4;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral') || c.includes('money market')) {
    return [
      `Supply $${capital} of USDC to ${n} on ${chain} in its deepest stablecoin market, then borrow about 30% of it back so both sides of the book count.`,
      `Repay half the borrow in week two and re-supply it, so ${n} records you as an active lender, not a one-time depositor.`,
    ];
  }
  if (c.includes('dex') || c.includes('amm') || c.includes('yield') || c.includes('leveraged farm') || c.includes('liquidity')) {
    return [
      `Add $${capital} of liquidity to ${n}'s highest-TVL pool on ${chain}, choosing the pair whose fees you would keep even with no token at the end.`,
      `Swap a small amount through ${n} each week and restake the LP position if it offers boosted ranges, so volume and liquidity both register.`,
    ];
  }
  if (c.includes('bridge')) {
    return [
      `Bridge $${capital} of USDC through ${n} to ${chain}, then put the bridged funds to work in one app on the far side instead of sending them straight back.`,
      `Bridge a second, smaller amount back a week later; round trips on two different days read as a real user, not a test transaction.`,
    ];
  }
  if (c.includes('staking') || c.includes('restak')) {
    return [
      `Stake $${capital} of the chain's staking asset through ${n} on ${chain} and keep the liquid receipt in the same wallet.`,
      `Use the receipt once inside ${n}'s own ecosystem (a vault, a vote, or a second stake) so the position shows depth beyond a single deposit.`,
    ];
  }
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('options')) {
    return [
      `Deposit $${capital} of USDC as margin on ${n} and open one small, fully hedged position (long spot against a short perp) so volume accrues without directional risk.`,
      `Close and reopen the hedge once a week at a slightly different size; steady two-sided volume is what perp points programs reward.`,
    ];
  }
  if (c.includes('prediction')) {
    return [
      `Fund $${capital} and take one position on ${n} in a market you can actually follow to resolution.`,
      `Add a second position in a different market category before the first resolves, so your history spans more than one event.`,
    ];
  }
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault') || c.includes('yield aggregator')) {
    return [
      `Deposit $${capital} into a ${n} vault on ${chain} whose strategy you understand, and keep the vault shares in the farming wallet.`,
      `Top the vault up by about 10% in week three; vault programs usually weight sustained balance over a single deposit.`,
    ];
  }
  if (c.includes('stable') || c.includes('rwa')) {
    return [
      `Mint or buy $${capital} of ${n}'s dollar asset on ${chain} through its own app, not a secondary pool, so the mint is attributed to your wallet.`,
      `Hold the asset in a yield position ${n} itself lists, and keep at least half of it there for the whole qualifying window.`,
    ];
  }
  if (c.includes('insurance') || c.includes('cover')) {
    return [
      `Buy $${capital} of cover from ${n} on ${chain} for a position you genuinely hold elsewhere, and keep the policy active to expiry.`,
      `Renew or extend the policy once before it lapses; continuous cover is the behaviour insurance points are built on.`,
    ];
  }
  if (c.includes('gaming') || c.includes('nft') || c.includes('social')) {
    return [
      `Create your ${n} account from the farming wallet and complete its onboarding quests, spending at most $${capital} on any in-app asset.`,
      `Return on three separate days and finish one action each visit; streaks, not single sessions, are what social programs count.`,
    ];
  }
  return [
    `Deposit $${capital} of USDC into ${n} on ${chain} through its main product flow and keep the position open.`,
    `Make a second, different action inside ${n} a week later (a swap, a vote, or a small top-up) so the wallet reads as a returning user.`,
  ];
}

/**
 * A seven-step farm plan built from the protocol's own record: category actions,
 * its chains, a capital tier from its TVL, and a hold window from its age. The
 * wording says the protocol records no token; it never claims it has none.
 */
export function farmSteps(p: SnapshotProtocol, s: Scored): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const chainList = p.chains.length > 1 ? ` (${p.chains.slice(0, 3).join(', ')})` : '';
  const capital = capitalFor(p);
  const hold = holdDaysFor(s.age);
  const [core, depth] = actionsFor(p, capital, chain);
  const steps: Step[] = [
    {
      text: `Start from a fresh wallet funded only with the $${capital} you plan to farm on ${p.name}; ${p.name} records no token yet, so the goal is qualifying activity, and a clean wallet keeps that history readable.`,
      cost: 'under $3 of gas to fund',
      time: '5 minutes',
    },
    {
      text: core,
      cost: `$${capital} of capital and about $${capital >= 200 ? 8 : 4} of gas`,
      time: '15 minutes to set up',
    },
    {
      text: depth,
      cost: 'about $2-4 of gas',
      time: '10 minutes',
    },
    {
      text: `Repeat one qualifying action every week on ${p.name}${chainList}: a deposit, swap, borrow, vote or top-up. Weekly cadence across ${hold} days beats one large day-one burst in every points design so far.`,
      cost: 'about $2 of gas a week',
      time: '10 minutes a week',
    },
    {
      text: `Hold the position at least ${hold} days. ${p.name} holds ${fmtUsd(p.tvl_usd)} of TVL${p.change_7d !== null ? ` and moved ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% in 7 days` : ''}; if its TVL falls more than 25% from here, exit and move the capital to the next radar row.`,
      cost: `the $${capital} stays deployed`,
      time: `${hold} days`,
    },
    {
      text: `Check ${p.name}'s own points or rewards page weekly and claim only through links the protocol itself publishes. Never pay a fee to claim, and ignore any token that appears before ${p.name} announces one.`,
      cost: 'nothing to check',
      time: '5 minutes a week',
    },
    {
      text: `Log the wallet, dates, amounts and transaction hashes for ${p.name} in a farm journal. If a token launches, the log proves your timeline; if it never does, the log tells you exactly when to unwind.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
  return steps.map(stepText);
}

export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const heat = categoryHeat(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watch = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  const early = snapshot.protocols
    .filter((p) => !chosen.has(p.slug) && isRankable(p) && p.tvl_usd < snapshot.floor_usd)
    .map((p) => ({ p, s: impliedValue(p, snapshot.as_of, heat, model) }))
    .sort((a, b) => b.s.implied - a.s.implied || (a.p.slug < b.p.slug ? -1 : 1))
    .slice(0, EARLY_ROWS);
  for (const e of early) chosen.set(e.p.slug, e.p);

  const scored = [...chosen.values()].map((p) => ({ p, s: impliedValue(p, snapshot.as_of, heat, model) }));
  scored.sort((a, b) => b.s.implied - a.s.implied || (a.p.slug < b.p.slug ? -1 : 1));
  return scored.map(({ p, s }, i) => ({
    rank: i + 1,
    slug: p.slug,
    name: p.name,
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    mcap_usd: p.mcap_usd,
    listed_at: p.listed_at,
    gecko_id: p.gecko_id,
    symbol: p.symbol,
    token_status: 'pre-token',
    watchlist: watch.has(p.slug),
    age_days: s.age,
    implied_value_usd: s.implied,
    model: {
      base_multiple: model.base_multiple,
      growth_pct: s.growthPct,
      growth_multiplier: round4(s.growthMult),
      maturity_multiplier: round4(s.maturityMult),
      chain_multiplier: round4(s.chainMult),
      heat_multiplier: round4(s.heatMult),
      category_heat_pct: round4(s.heatPct),
      age_days: s.age,
    },
    signals: signalsFor(p, s, watch.has(p.slug)),
    farm_steps: farmSteps(p, s),
  }));
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const live = liveRows(snapshot);
  const rows: RadarRow[] = board.map((r) => ({
    rank: r.rank,
    slug: r.slug,
    name: r.name,
    category: r.category,
    chains: r.chains,
    tvl_usd: r.tvl_usd,
    change_7d: r.change_7d,
    listed_at: r.listed_at,
    age_days: r.age_days,
    implied_value_usd: r.implied_value_usd,
    watchlist: r.watchlist,
    growth_multiplier: r.model.growth_multiplier,
    maturity_multiplier: r.model.maturity_multiplier,
    chain_multiplier: r.model.chain_multiplier,
    heat_multiplier: r.model.heat_multiplier,
    signals: r.signals,
    farm_steps: r.farm_steps,
  }));
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    total_implied_usd: board.reduce((sum, r) => sum + r.implied_value_usd, 0),
    rows,
    live,
  };
  return { board, radar };
}

export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return { as_of: o.as_of, source: o.source, floor_usd: o.floor_usd, protocols, watchlist: o.watchlist as string[] };
}

export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `the board has ${board.length} rows, outside 100..4000`;
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slugs: ${missing.slice(0, 5).join(', ')}`;
  for (let i = 0; i < board.length; i++) {
    if (board[i]!.rank !== i + 1) return `rank ${i + 1} is ${board[i]!.rank}`;
    if (i > 0 && board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  }
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return 'all rows share the same implied value: a board that ranks nothing by value is not a ranking';
  }
  for (const r of board) {
    if (r.farm_steps.length < 3 || r.farm_steps.length > 12) return `${r.slug} has ${r.farm_steps.length} farm steps`;
    for (const s of r.farm_steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0 || r.implied_value_usd > 1e14) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

export function dataScript(radar: RadarData): string {
  return `window.RADAR=${JSON.stringify(radar)};\n`;
}
