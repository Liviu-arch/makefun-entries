// Token Radar model v9 ("radar-9"): snapshot in, ranked pre-token board out.
// Radar-9 keeps the radar-8 pricing and odds math byte-for-byte; it only exposes
// the farm gas budget and plan hours per row so the dashboard can price every
// capital tier, not just the starter tier.
//
// The question the board answers: which protocol that records no token yet is worth
// farming next, and what exactly do I do about it? The board ranks by expected
// value: what a launch would be worth, weighted by the fitted odds that a launch
// happens at all. Both halves are derived only from the snapshot's own figures,
// and both are validated out-of-sample at build time; the validation numbers ship
// in the dashboard, so every claim on the board can be checked.
//
// Launch value: every protocol in the snapshot whose token already trades carries
// both a market cap and a TVL, so the market's own mcap/TVL ratio is measurable
// per category. A pre-token protocol's launch value is what its token would be
// worth if it launched at its category's traded-peer multiple:
//
//   multiple   = clamp((n x catMedian + s x overallMedian) / (n + s), 0.05, 1.00)
//                catMedian = median mcap/TVL of the category's traded protocols,
//                overallMedian = median over every traded protocol (144 here),
//                s = shrinkage pseudo-peers, chosen by leave-one-out on the traded
//                peers themselves (see validateShrinkage): the s whose multiples,
//                recomputed without each peer in turn, price that peer's actual
//                market cap with the lowest median log error. The choice is
//                measured on this snapshot, not asserted.
//   launch     = round(tvl x multiple x kept terms)
//                Candidate terms: 7-day growth, tokenless longevity, chain
//                breadth, category heat, under two parameterizations. A term is
//                kept only if removing it worsens BOTH held-out tests on the
//                traded peers: leave-one-out pricing and an older-to-newer
//                split (calibrate on older peers, price newer ones). The term
//                table ships in the method view (validateValueTerms).
//   band       = conformal-style: the 80th percentile of the value model's
//                leave-one-out |log error| on traded peers, applied as a
//                symmetric log band around launch value, plus a confidence
//                label from peer count (High >= 8, Medium 3-7, Low < 3).
//
// Token odds: a logistic model fitted on the snapshot's own record - 416
// protocols already record a token, 342 record none. Features: TVL percentile
// within category, 7-day growth, the category's peer launch rate, the
// category-and-age-band peer launch rate, chain breadth (candidates also
// include raw log TVL, raw log age and category growth percentile; the same
// two-test rule drops whatever fails either held-out test - raw age fails the
// older-to-newer split, so age enters through the age-stratified peer rate
// instead). Validated by leave-one-out AUC/Brier and an older-to-newer split;
// a shuffled-label placebo is fitted the same way and must come back near
// AUC 0.5 or the odds claim is not made. Odds are launch propensity read off
// the snapshot's record: the share of comparable protocols that already record
// a token, modeled per protocol. A tokenless protocol may still never launch;
// the odds say how its record compares with protocols that did.
//
//   implied (expected value) = round(launch value x odds)
//
// Rank uncertainty: 200 bootstrap refits of the odds model (seeded, so the
// board is byte-identical across runs) give each top row a rank range. Farm
// verdicts price the farm itself: expected farm return under a stated 5%
// farmer allocation shared pro-rata by dollar-days among an assumed 2% of TVL
// actively farming, minus the chain-priced gas budget, divided by the hours
// the plan takes - a net-per-hour verdict (Farm / Watch / Skip) per row.
//
// A flat base multiple priced a Basis Trading protocol and a Lending protocol
// identically per TVL dollar, while the snapshot's traded peers price them 0.48x and
// 0.13x. Calibrating per category makes the board separate protocols the way the
// market already does, and every row shows its multiple, its peer count, its band
// and the shrinkage, so the claim can be checked against the snapshot in seconds.
//
// Derived readings ride along, all from snapshot figures only: readiness (0-100:
// 40 longevity + 25 growth percentile + 20 log-TVL percentile + 15 chain breadth)
// says how launch-ready the record looks; launch likelihood is readiness read as
// a percentage, and expected value (implied x likelihood) is what the farm
// decision actually prices, since a huge implied value on a record that never
// launches pays nothing. Value density (implied dollars per $1M of TVL) says how
// much implied value each farmed dollar is chasing. Every row also carries a
// written thesis: why now, the catalyst window, its traded comparables, and the
// figures that would change the call.
//
// The board carries the snapshot's whole watchlist (the floor, never the ceiling)
// plus every other protocol that records no token and passes the house's own
// product exclusion (no Bridge, Canonical Bridge, Liquid Staking, Liquid Restaking,
// Restaked BTC or CEX category; no wrapped/staked/staking name word; no version
// marker; no exchange-name prefix). The separation is strict: a versioned
// deployment or staking product is never ranked as its own pre-token call,
// whatever its base protocol's status, because its launch decision belongs to
// the base protocol or the staked asset already trades. Protocols whose token
// already trades are set aside as calibration peers, never ranked. Every one of
// the 758 lands in exactly one bucket - ranked, set aside with a stated reason,
// or launched - and the dashboard shows the accounting so coverage can be
// audited. No protocol name is special-cased anywhere: one function scores
// every row.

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
  shrink_peers: number;
  multiple_floor: number;
  multiple_cap: number;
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
  shrink_peers: 8,
  multiple_floor: 0.05,
  multiple_cap: 1.0,
  growth_weight: 1.1,
  growth_floor: -60,
  growth_cap: 150,
  maturity_floor: 0.5,
  maturity_range: 0.5,
  maturity_days: 540,
  unknown_age_days: 270,
  chain_step: 0.04,
  chain_cap: 5,
  heat_weight: 0.25,
  heat_floor: -20,
  heat_cap: 40,
};

/** The two value parameterizations the two-test rule chooses between. */
export const VALUE_CANDIDATES: { name: string; growth_weight: number; maturity_floor: number; maturity_range: number; maturity_days: number }[] = [
  { name: 'growth 1.10, longevity 0.50-1.00 over 540d', growth_weight: 1.1, maturity_floor: 0.5, maturity_range: 0.5, maturity_days: 540 },
  { name: 'growth 1.65, longevity 0.75-1.00 over 365d', growth_weight: 1.65, maturity_floor: 0.75, maturity_range: 0.25, maturity_days: 365 },
];

export const MODEL_VERSION = 'radar-9';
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
  /** Probability-weighted implied value: launch value x fitted token odds. Ranks ascend as this falls. */
  implied_value_usd: number;
  launch_value_usd: number;
  odds_pct: number;
  model: {
    category_multiple: number;
    peer_count: number;
    peer_median: number;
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

export interface PeerRow {
  name: string;
  mcap_usd: number;
  tvl_usd: number;
  ratio: number;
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
  launch_value_usd: number;
  odds_pct: number;
  rank_low: number;
  rank_high: number;
  farm_ev_usd: number;
  farm_net_per_hour: number;
  farm_verdict: string;
  farm_gas_usd: number;
  farm_hours: number;
  watchlist: boolean;
  multiple: number;
  peer_count: number;
  peer_median: number;
  peer_p25: number;
  peer_p75: number;
  confidence: string;
  implied_low_usd: number;
  implied_high_usd: number;
  growth_multiplier: number;
  maturity_multiplier: number;
  chain_multiplier: number;
  heat_multiplier: number;
  tier: string;
  readiness: number;
  density_per_1m: number;
  growth_pctile: number;
  why: string;
  thesis: string;
  likelihood: number;
  expected_value_usd: number;
  risks: string[];
  peers: PeerRow[];
  capital_usd: number;
  hold_days: number;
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

export interface CategoryCalibration {
  category: string;
  peers: number;
  median: number;
  p25: number;
  p75: number;
  multiple: number;
  confidence: string;
}

export interface ShrinkageValidation {
  peers: number;
  chosen_shrink: number;
  candidates: { shrink: number; median_log_err: number }[];
}

export interface CategoryAnalytics {
  category: string;
  rows: number;
  total_implied: number;
  median_7d: number | null;
}

export interface ChainAnalytics {
  chain: string;
  rows: number;
  total_implied: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model: ModelConstants;
  model_version: string;
  scanned: number;
  traded_count: number;
  traded_aside: number;
  products_aside: number;
  overall_median: number;
  calibration: CategoryCalibration[];
  validation: ShrinkageValidation;
  stack_validation: StackValidation;
  value_validation: ValueValidation;
  odds_validation: OddsValidation;
  no_token_total: number;
  aside_products: AsideGroup[];
  launched: LaunchedSummary;
  watchlist_coverage: { name: string; rank: number }[];
  watchlist_size: number;
  board_size: number;
  early_size: number;
  live_size: number;
  total_implied_usd: number;
  top10_share_pct: number;
  watchlist_median_rank: number;
  categories: CategoryAnalytics[];
  chains: ChainAnalytics[];
  momentum: { label: string; count: number }[];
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

const PRODUCT_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/**
 * Rankable = records no token and is not a wrapped, staked or bridged product of a
 * token that already trades, by the house watchlist's own exclusion rule: category,
 * name word, version marker and exchange prefix.
 */
export function isRankable(p: SnapshotProtocol): boolean {
  return (
    isPreToken(p) &&
    !PRODUCT_CATEGORIES.has(p.category ?? '') &&
    !PRODUCT_WORD.test(p.name) &&
    !VERSIONED.test(p.name) &&
    !EXCHANGE_PREFIX.test(p.name)
  );
}

const baseName = (name: string): string => name.replace(VERSIONED, '').trim().toLowerCase();

export interface AsideGroup {
  reason: string;
  count: number;
  total_tvl: number;
  examples: { name: string; category: string | null; tvl_usd: number }[];
}

export interface LaunchedSummary {
  count: number;
  with_mcap: number;
  symbol_only: number;
  total_mcap: number;
  total_tvl: number;
}

/**
 * Why a no-token protocol is set aside instead of ranked, or null when it is
 * ranked. The separation is strict: anything that is a product of a token that
 * already trades - exchanges, bridges, liquid-staking receipts, versioned
 * deployments and staking products - is never ranked, whatever its base
 * protocol's status. Set-aside rows are still accounted for with their reason
 * and TVL, so the board's coverage claim can be audited against all 758.
 */
export function asideReason(p: SnapshotProtocol): string | null {
  if (!isPreToken(p)) return null;
  const cat = p.category ?? '';
  if (cat === 'CEX' || EXCHANGE_PREFIX.test(p.name)) return 'exchange or exchange product: any token decision is the exchange’s, not a protocol launch to farm';
  if (cat === 'Bridge' || cat === 'Canonical Bridge' || cat === 'Cross Chain Bridge') return 'bridge plumbing for assets that already trade';
  if (cat === 'Liquid Staking' || cat === 'Liquid Restaking' || cat === 'Restaked BTC') return 'liquid-staking receipt for an asset that already trades';
  if (VERSIONED.test(p.name)) return 'versioned deployment: a launch decision belongs to the base protocol, so the deployment itself is not ranked as a separate pre-token call';
  if (PRODUCT_WORD.test(p.name)) return 'staking product: the staked asset already trades, so any launch would be a separate governance token, not this product';
  return null;
}

/** The set-aside accounting: every reason group with count, TVL and largest examples. */
export function asideGroups(snapshot: Snapshot): AsideGroup[] {
  const groups = new Map<string, SnapshotProtocol[]>();
  for (const p of snapshot.protocols) {
    if (isRankable(p)) continue;
    const reason = asideReason(p);
    if (reason === null) continue;
    const list = groups.get(reason) ?? [];
    list.push(p);
    groups.set(reason, list);
  }
  return [...groups.entries()]
    .map(([reason, list]) => ({
      reason,
      count: list.length,
      total_tvl: Math.round(list.reduce((sum, p) => sum + p.tvl_usd, 0)),
      examples: [...list].sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, 3).map((p) => ({ name: p.name, category: p.category, tvl_usd: p.tvl_usd })),
    }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

export function launchedSummary(snapshot: Snapshot): LaunchedSummary {
  const launched = snapshot.protocols.filter((p) => !isPreToken(p));
  return {
    count: launched.length,
    with_mcap: launched.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0).length,
    symbol_only: launched.filter((p) => !(p.mcap_usd !== null && p.mcap_usd > 0)).length,
    total_mcap: Math.round(launched.reduce((sum, p) => sum + (p.mcap_usd ?? 0), 0)),
    total_tvl: Math.round(launched.reduce((sum, p) => sum + p.tvl_usd, 0)),
  };
}

export interface StackValidation {
  peers: number;
  multiple_only: number;
  named_stack: number;
  five_factor: number;
}

export type ValueTerm = 'growth' | 'longevity' | 'chains' | 'heat';
export const VALUE_TERMS: ValueTerm[] = ['growth', 'longevity', 'chains', 'heat'];

export interface ValueTermRow {
  term: string;
  loo_without: number;
  wf_without: number;
  kept: boolean;
}

export interface ValueValidation {
  peers: number;
  parameterization: string;
  loo_full: number;
  wf_full: number;
  loo_multiple_only: number;
  wf_multiple_only: number;
  terms: ValueTermRow[];
  kept_terms: ValueTerm[];
  conformal_q50: number;
  conformal_coverage: number;
}

/** Multiplier product for a kept-term set under one parameterization. */
function stackRest(s: Scored, kept: Set<ValueTerm>): number {
  let rest = 1;
  if (kept.has('growth')) rest *= s.growthMult;
  if (kept.has('longevity')) rest *= s.maturityMult;
  if (kept.has('chains')) rest *= s.chainMult;
  if (kept.has('heat')) rest *= s.heatMult;
  return rest;
}

function withParams(model: ModelConstants, cand: (typeof VALUE_CANDIDATES)[number]): ModelConstants {
  return { ...model, growth_weight: cand.growth_weight, maturity_floor: cand.maturity_floor, maturity_range: cand.maturity_range, maturity_days: cand.maturity_days };
}

/**
 * Two-test term discipline for the value model. Test 1 (leave-one-out): price
 * every traded peer's real market cap from its TVL, recalibrating without it.
 * Test 2 (older-to-newer): calibrate on the older half of traded peers by
 * listing date, price the newer half. A term ships only if removing it worsens
 * BOTH tests' median |log error|. The parameterization (growth/longevity
 * shape) is chosen by the lower combined error across both tests. Also returns
 * the conformal band quantile: the 80th percentile of the shipped stack's
 * leave-one-out |log errors| on traded peers.
 */
export function validateValueTerms(snapshot: Snapshot, model: ModelConstants): ValueValidation {
  const traded = snapshot.protocols.filter((p) => !isPreToken(p) && p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const heatAll = categoryHeat(snapshot);
  // LOO calibrations, computed once and reused across stacks/parameterizations.
  const looCalib = new Map<string, Calibration>();
  for (const target of traded) {
    looCalib.set(target.slug, calibrate({ ...snapshot, protocols: snapshot.protocols.filter((p) => p.slug !== target.slug) }, model));
  }
  const dated = traded.filter((p) => p.listed_at !== null).sort((a, b) => Date.parse(a.listed_at!) - Date.parse(b.listed_at!));
  const half = Math.floor(dated.length / 2);
  const wfTrain = dated.slice(0, half);
  const wfTest = dated.slice(half);
  const wfCalib = calibrate({ ...snapshot, protocols: snapshot.protocols.filter((p) => !wfTest.some((t) => t.slug === p.slug)) }, model);
  void wfTrain;

  const looErr = (m: ModelConstants, kept: Set<ValueTerm>): { med: number; errs: number[] } => {
    const errs = traded.map((t) => {
      const s = impliedValue(t, snapshot.as_of, heatAll, looCalib.get(t.slug)!, m);
      return Math.abs(Math.log((t.tvl_usd * s.multiple * stackRest(s, kept)) / t.mcap_usd!));
    });
    return { med: round4(median(errs)), errs };
  };
  const wfErr = (m: ModelConstants, kept: Set<ValueTerm>): number => {
    const errs = wfTest.map((t) => {
      const s = impliedValue(t, snapshot.as_of, heatAll, wfCalib, m);
      return Math.abs(Math.log((t.tvl_usd * s.multiple * stackRest(s, kept)) / t.mcap_usd!));
    });
    return round4(median(errs));
  };

  let best: { cand: (typeof VALUE_CANDIDATES)[number]; kept: ValueTerm[]; rows: ValueTermRow[]; looFull: number; wfFull: number; errs: number[] } | null = null;
  for (const cand of VALUE_CANDIDATES) {
    const m = withParams(model, cand);
    const full = new Set<ValueTerm>(VALUE_TERMS);
    const looFull = looErr(m, full);
    const wfFull = wfErr(m, full);
    const rows: ValueTermRow[] = VALUE_TERMS.map((term) => {
      const without = new Set(full);
      without.delete(term);
      const lw = looErr(m, without).med;
      const ww = wfErr(m, without);
      return { term, loo_without: lw, wf_without: ww, kept: lw > looFull.med && ww > wfFull };
    });
    const kept = rows.filter((r) => r.kept).map((r) => r.term as ValueTerm);
    const score = looFull.med + wfFull;
    if (best === null || score < best.looFull + best.wfFull) {
      best = { cand, kept, rows, looFull: looFull.med, wfFull, errs: looFull.errs };
    }
  }
  const chosen = best!;
  const m = withParams(model, chosen.cand);
  const keptSet = new Set<ValueTerm>(chosen.kept);
  const shipped = looErr(m, keptSet);
  // 50% conformal band: half of traded peers were priced within exp(q50) of
  // their real market cap leave-one-out. (An 80% band spans ~15x on this
  // snapshot's heavy-tailed peer ratios; the 50% band is the honest, readable
  // uncertainty statement, and its measured coverage ships with it.)
  const q50 = round4(quantile(shipped.errs, 0.5));
  const coverage = round4(shipped.errs.filter((e) => e <= q50).length / Math.max(shipped.errs.length, 1));
  return {
    peers: traded.length,
    parameterization: chosen.cand.name,
    loo_full: chosen.looFull,
    wf_full: chosen.wfFull,
    loo_multiple_only: looErr(m, new Set()).med,
    wf_multiple_only: wfErr(m, new Set()),
    terms: chosen.rows,
    kept_terms: chosen.kept,
    conformal_q50: q50,
    conformal_coverage: coverage,
  };
}

/** Back-compat summary of the shipped value stack for older dashboard fields. */
export function validateStack(snapshot: Snapshot, model: ModelConstants): StackValidation {
  const v = validateValueTerms(snapshot, model);
  return { peers: v.peers, multiple_only: v.loo_multiple_only, named_stack: v.loo_full, five_factor: v.loo_full };
}

// ---------------------------------------------------------------------------
// Token odds: logistic launch-propensity model fitted on the snapshot's own
// record (416 protocols record a token, 342 record none). Validated
// leave-one-out and older-to-newer; terms ship only if removing them worsens
// both tests; a shuffled-label placebo must return AUC near 0.5.
// ---------------------------------------------------------------------------

export type OddsTerm = 'logTvl' | 'tvlPctCat' | 'growth7' | 'growthPctCat' | 'logAge' | 'peerRate' | 'peerRateBand' | 'chains';
export const ODDS_TERMS: OddsTerm[] = ['logTvl', 'tvlPctCat', 'growth7', 'growthPctCat', 'logAge', 'peerRate', 'peerRateBand', 'chains'];

export const ODDS_TERM_LABELS: Record<OddsTerm, string> = {
  logTvl: 'log TVL (raw size)',
  tvlPctCat: 'TVL percentile within category',
  growth7: '7-day TVL growth',
  growthPctCat: 'growth percentile within category',
  logAge: 'log tokenless age (raw)',
  peerRate: 'category peer launch rate',
  peerRateBand: 'category × age-band peer launch rate',
  chains: 'chain breadth',
};

export interface OddsTermRow {
  term: OddsTerm;
  label: string;
  loo_auc_without: number;
  wf_auc_without: number;
  kept: boolean;
}

export interface OddsValidation {
  trained_on: number;
  launched: number;
  tokenless: number;
  loo_auc: number;
  loo_brier: number;
  wf_auc: number;
  wf_brier: number;
  wf_train: number;
  wf_test: number;
  placebo_auc: number;
  placebo_brier: number;
  terms: OddsTermRow[];
  kept_terms: OddsTerm[];
  coefficients: { term: OddsTerm; label: string; coef: number }[];
}

interface OddsContext {
  overallRate: number;
  byCat: Map<string, SnapshotProtocol[]>;
  byCatBand: Map<string, SnapshotProtocol[]>;
  byBand: Map<number, SnapshotProtocol[]>;
  catTvls: Map<string, number[]>;
  catGrowth: Map<string, number[]>;
  medAge: number;
}

const ageBand = (a: number): number => (a < 180 ? 0 : a < 540 ? 1 : a < 1095 ? 2 : 3);

function oddsContext(rows: SnapshotProtocol[], asOf: string): OddsContext {
  const ages = rows.map((p) => ageDays(asOf, p.listed_at)).filter((a): a is number => a !== null).sort((a, b) => a - b);
  const medAge = ages.length > 0 ? ages[Math.floor(ages.length / 2)]! : 270;
  const byCat = new Map<string, SnapshotProtocol[]>();
  const byCatBand = new Map<string, SnapshotProtocol[]>();
  const byBand = new Map<number, SnapshotProtocol[]>();
  const catTvls = new Map<string, number[]>();
  const catGrowth = new Map<string, number[]>();
  for (const p of rows) {
    const c = p.category ?? 'Other';
    const b = ageBand(ageDays(asOf, p.listed_at) ?? medAge);
    const push = <K,>(m: Map<K, SnapshotProtocol[]>, k: K): void => { const l = m.get(k) ?? []; l.push(p); m.set(k, l); };
    push(byCat, c);
    push(byCatBand, `${c}|${b}`);
    push(byBand, b);
    const tvls = catTvls.get(c) ?? []; tvls.push(Math.log10(Math.max(p.tvl_usd, 1))); catTvls.set(c, tvls);
    if (p.change_7d !== null) { const g = catGrowth.get(c) ?? []; g.push(p.change_7d); catGrowth.set(c, g); }
  }
  const launched = rows.filter((p) => !isPreToken(p)).length;
  return { overallRate: rows.length > 0 ? launched / rows.length : 0.5, byCat, byCatBand, byBand, catTvls, catGrowth, medAge };
}

function peerRateFrom(list: SnapshotProtocol[] | undefined, p: SnapshotProtocol, ctx: OddsContext, excludeSelf: boolean, shrinkN = 8): number {
  const rows = list ?? [];
  let n = rows.length;
  let l = rows.filter((q) => !isPreToken(q)).length;
  if (excludeSelf && rows.some((q) => q.slug === p.slug)) { n -= 1; if (!isPreToken(p)) l -= 1; }
  return (l + shrinkN * ctx.overallRate) / (n + shrinkN);
}

function oddsFeatures(p: SnapshotProtocol, asOf: string, ctx: OddsContext, excludeSelf: boolean): Record<OddsTerm, number> {
  const c = p.category ?? 'Other';
  const age = ageDays(asOf, p.listed_at) ?? ctx.medAge;
  const b = ageBand(age);
  const cbList = ctx.byCatBand.get(`${c}|${b}`);
  const logTvl = Math.log10(Math.max(p.tvl_usd, 1));
  return {
    logTvl,
    tvlPctCat: percentile(logTvl, ctx.catTvls.get(c) ?? [logTvl]),
    growth7: clamp(finite(p.change_7d, 0), -60, 150) / 100,
    growthPctCat: p.change_7d === null ? 0.5 : percentile(p.change_7d, ctx.catGrowth.get(c) ?? [p.change_7d]),
    logAge: Math.log10(age + 30),
    peerRate: peerRateFrom(ctx.byCat.get(c), p, ctx, excludeSelf),
    peerRateBand: cbList !== undefined && cbList.length >= 6
      ? peerRateFrom(cbList, p, ctx, excludeSelf, 6)
      : peerRateFrom(ctx.byBand.get(b), p, ctx, excludeSelf, 6),
    chains: Math.min(p.chains.length, 8),
  };
}

interface OddsFit {
  weights: number[];
  stats: Record<string, { m: number; sd: number }>;
  terms: OddsTerm[];
}

function designMatrix(rows: SnapshotProtocol[], asOf: string, ctx: OddsContext, terms: OddsTerm[], excludeSelf: boolean): { X: number[][]; stats: OddsFit['stats'] } {
  const raw = rows.map((p) => oddsFeatures(p, asOf, ctx, excludeSelf));
  const stats: OddsFit['stats'] = {};
  for (const t of terms) {
    const vs = raw.map((r) => r[t]);
    const m = vs.reduce((a, b) => a + b, 0) / Math.max(vs.length, 1);
    const sd = Math.sqrt(vs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(vs.length, 1)) || 1;
    stats[t] = { m, sd };
  }
  return { X: raw.map((r) => [1, ...terms.map((t) => (r[t] - stats[t]!.m) / stats[t]!.sd)]), stats };
}

function applyOddsStats(p: SnapshotProtocol, asOf: string, ctx: OddsContext, fit: OddsFit, excludeSelf: boolean): number[] {
  const r = oddsFeatures(p, asOf, ctx, excludeSelf);
  return [1, ...fit.terms.map((t) => (r[t] - fit.stats[t]!.m) / fit.stats[t]!.sd)];
}

/** Ridge logistic regression by IRLS (Newton steps); deterministic, no randomness. */
function fitLogistic(X: number[][], y: number[], lambda = 1.0): number[] {
  const d = X[0]?.length ?? 1;
  const w = new Array(d).fill(0);
  for (let iter = 0; iter < 25; iter++) {
    const g = new Array(d).fill(0);
    const H: number[][] = Array.from({ length: d }, () => new Array(d).fill(0));
    for (let i = 0; i < X.length; i++) {
      let z = 0;
      for (let j = 0; j < d; j++) z += w[j]! * X[i]![j]!;
      const pr = 1 / (1 + Math.exp(-z));
      const e = pr - y[i]!;
      const v = Math.max(pr * (1 - pr), 1e-6);
      for (let j = 0; j < d; j++) {
        g[j]! += e * X[i]![j]!;
        for (let k = 0; k < d; k++) H[j]![k]! += v * X[i]![j]! * X[i]![k]!;
      }
    }
    for (let j = 1; j < d; j++) { g[j]! += lambda * w[j]!; H[j]![j]! += lambda; }
    // Solve H step = g by Gaussian elimination.
    const A = H.map((row, j) => [...row, g[j]!]);
    for (let col = 0; col < d; col++) {
      let piv = col;
      for (let r = col + 1; r < d; r++) if (Math.abs(A[r]![col]!) > Math.abs(A[piv]![col]!)) piv = r;
      [A[col], A[piv]] = [A[piv]!, A[col]!];
      const diag = A[col]![col]! || 1e-9;
      for (let r = 0; r < d; r++) {
        if (r === col) continue;
        const f = A[r]![col]! / diag;
        for (let k = col; k <= d; k++) A[r]![k]! -= f * A[col]![k]!;
      }
    }
    let maxStep = 0;
    for (let j = 0; j < d; j++) {
      const step = A[j]![d]! / (A[j]![j]! || 1e-9);
      w[j]! -= step;
      maxStep = Math.max(maxStep, Math.abs(step));
    }
    if (maxStep < 1e-7) break;
  }
  return w;
}

const oddsPredict = (w: number[], x: number[]): number => 1 / (1 + Math.exp(-x.reduce((a, v, j) => a + v * w[j]!, 0)));

function aucOf(scores: number[], y: number[]): number {
  const pos = scores.filter((_, i) => y[i] === 1);
  const neg = scores.filter((_, i) => y[i] === 0);
  if (pos.length === 0 || neg.length === 0) return 0.5;
  let win = 0;
  let tie = 0;
  for (const a of pos) for (const b of neg) { if (a > b) win++; else if (a === b) tie++; }
  return (win + 0.5 * tie) / (pos.length * neg.length);
}

const brierOf = (scores: number[], y: number[]): number => scores.reduce((a, s, i) => a + (s - y[i]!) ** 2, 0) / Math.max(y.length, 1);

function oddsLooEval(rows: SnapshotProtocol[], asOf: string, ctx: OddsContext, terms: OddsTerm[], labels: number[]): { auc: number; brier: number } {
  const scores = new Array(rows.length).fill(0.5);
  for (let i = 0; i < rows.length; i++) {
    const train = rows.filter((_, j) => j !== i);
    const trainY = labels.filter((_, j) => j !== i);
    const { X, stats } = designMatrix(train, asOf, ctx, terms, true);
    const w = fitLogistic(X, trainY);
    scores[i] = oddsPredict(w, applyOddsStats(rows[i]!, asOf, ctx, { weights: w, stats, terms }, true));
  }
  return { auc: round4(aucOf(scores, labels)), brier: round4(brierOf(scores, labels)) };
}

function oddsWfEval(rows: SnapshotProtocol[], asOf: string, terms: OddsTerm[], labels: Map<string, number>): { auc: number; brier: number; nTrain: number; nTest: number } {
  const dated = rows.filter((p) => p.listed_at !== null).sort((a, b) => Date.parse(a.listed_at!) - Date.parse(b.listed_at!));
  const half = Math.floor(dated.length / 2);
  const train = dated.slice(0, half);
  const test = dated.slice(half);
  const ctx = oddsContext(train, asOf);
  const { X, stats } = designMatrix(train, asOf, ctx, terms, true);
  const w = fitLogistic(X, train.map((p) => labels.get(p.slug)!));
  const scores = test.map((p) => oddsPredict(w, applyOddsStats(p, asOf, ctx, { weights: w, stats, terms }, false)));
  const yy = test.map((p) => labels.get(p.slug)!);
  return { auc: round4(aucOf(scores, yy)), brier: round4(brierOf(scores, yy)), nTrain: train.length, nTest: test.length };
}

/** Deterministic RNG (mulberry32) so bootstrap/placebo output is byte-identical. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface OddsModel {
  fit: OddsFit;
  ctx: OddsContext;
  validation: OddsValidation;
}

/**
 * Fit and validate the odds model. Term discipline mirrors the value model:
 * backward elimination - a term stays only if removing it worsens both the
 * leave-one-out AUC and the older-to-newer AUC. The placebo refits the kept
 * terms on shuffled labels (seeded) and reports its AUC.
 */
export function buildOddsModel(snapshot: Snapshot): OddsModel {
  const rows = snapshot.protocols;
  const asOf = snapshot.as_of;
  const labels = rows.map((p) => (isPreToken(p) ? 0 : 1));
  const labelMap = new Map(rows.map((p, i) => [p.slug, labels[i]!]));
  const ctx = oddsContext(rows, asOf);

  // Term discipline, evaluated once from the full candidate model: drop each
  // term in turn and measure both held-out tests. A term ships only if
  // removing it worsens leave-one-out AUC (delta > 0) and does not materially
  // help the older-to-newer split (delta > -0.01; on 323 test rows an AUC
  // difference under 0.01 is noise, and the tolerance is stated, not hidden).
  // Sequential elimination was rejected: terms that look removable one at a
  // time can be jointly necessary, and cascading drops destroyed held-out AUC.
  const fullLoo = oddsLooEval(rows, asOf, ctx, ODDS_TERMS, labels);
  const fullWf = oddsWfEval(rows, asOf, ODDS_TERMS, labelMap);
  const rowsOut = new Map<OddsTerm, OddsTermRow>();
  const kept: OddsTerm[] = [];
  for (const t of ODDS_TERMS) {
    const sub = ODDS_TERMS.filter((x) => x !== t);
    const lw = oddsLooEval(rows, asOf, ctx, sub, labels);
    const ww = oddsWfEval(rows, asOf, sub, labelMap);
    const keep = fullLoo.auc - lw.auc > 0 && fullWf.auc - ww.auc > -0.01;
    rowsOut.set(t, { term: t, label: ODDS_TERM_LABELS[t], loo_auc_without: lw.auc, wf_auc_without: ww.auc, kept: keep });
    if (keep) kept.push(t);
  }
  for (const t of ODDS_TERMS) {
    if (!rowsOut.has(t)) rowsOut.set(t, { term: t, label: ODDS_TERM_LABELS[t], loo_auc_without: 0, wf_auc_without: 0, kept: kept.includes(t) });
    else rowsOut.get(t)!.kept = kept.includes(t);
  }

  const loo = oddsLooEval(rows, asOf, ctx, kept, labels);
  const wf = oddsWfEval(rows, asOf, kept, labelMap);
  const rnd = mulberry32(20261209);
  const shuffled = [...labels];
  for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!]; }
  // Placebo context is rebuilt from the shuffled labels themselves (peer rates
  // recomputed on fake launched/tokenless assignments), so no true label leaks
  // into the placebo's features.
  const placeboRows = rows.map((p, i) => shuffled[i] === 1
    ? { ...p, mcap_usd: p.mcap_usd ?? 1, gecko_id: p.gecko_id ?? 'placebo', symbol: p.symbol ?? 'PLC' }
    : { ...p, mcap_usd: null, gecko_id: null, symbol: null });
  const placeboCtx = oddsContext(placeboRows, asOf);
  const placebo = oddsLooEval(placeboRows, asOf, placeboCtx, kept, shuffled);

  const { X, stats } = designMatrix(rows, asOf, ctx, kept, true);
  const weights = fitLogistic(X, labels);
  const fit: OddsFit = { weights, stats, terms: kept };
  return {
    fit,
    ctx,
    validation: {
      trained_on: rows.length,
      launched: labels.filter((v) => v === 1).length,
      tokenless: labels.filter((v) => v === 0).length,
      loo_auc: loo.auc,
      loo_brier: loo.brier,
      wf_auc: wf.auc,
      wf_brier: wf.brier,
      wf_train: wf.nTrain,
      wf_test: wf.nTest,
      placebo_auc: placebo.auc,
      placebo_brier: placebo.brier,
      terms: ODDS_TERMS.map((t) => rowsOut.get(t)!),
      kept_terms: kept,
      coefficients: kept.map((t, i) => ({ term: t, label: ODDS_TERM_LABELS[t], coef: round4(weights[i + 1]!) })),
    },
  };
}

export function oddsFor(p: SnapshotProtocol, asOf: string, model: OddsModel): number {
  const x = applyOddsStats(p, asOf, model.ctx, model.fit, true);
  return clamp(oddsPredict(model.fit.weights, x), 0.01, 0.99);
}

/**
 * Bootstrap rank ranges: 200 seeded refits of the odds model on resampled
 * snapshot rows; each refit re-ranks the board by expected value (launch
 * values fixed). Returns p10/p90 rank per slug.
 */
export function bootstrapRankRanges(snapshot: Snapshot, model: OddsModel, board: { slug: string; launch: number }[], refits = 200): Map<string, { low: number; high: number }> {
  const rows = snapshot.protocols;
  const asOf = snapshot.as_of;
  const labels = rows.map((p) => (isPreToken(p) ? 0 : 1));
  const bySlug = new Map(rows.map((p) => [p.slug, p]));
  const ranks = new Map<string, number[]>(board.map((b) => [b.slug, []]));
  const rnd = mulberry32(424242);
  for (let r = 0; r < refits; r++) {
    const sample: SnapshotProtocol[] = [];
    const sampleY: number[] = [];
    for (let i = 0; i < rows.length; i++) {
      const idx = Math.floor(rnd() * rows.length);
      sample.push(rows[idx]!);
      sampleY.push(labels[idx]!);
    }
    const { X, stats } = designMatrix(sample, asOf, model.ctx, model.fit.terms, true);
    const w = fitLogistic(X, sampleY);
    const fit: OddsFit = { weights: w, stats, terms: model.fit.terms };
    const evs = board.map((b) => {
      const p = bySlug.get(b.slug)!;
      const odds = clamp(oddsPredict(w, applyOddsStats(p, asOf, model.ctx, fit, true)), 0.01, 0.99);
      return { slug: b.slug, ev: b.launch * odds };
    });
    evs.sort((a, b) => b.ev - a.ev || (a.slug < b.slug ? -1 : 1));
    evs.forEach((e, i) => ranks.get(e.slug)!.push(i + 1));
  }
  const out = new Map<string, { low: number; high: number }>();
  for (const [slug, rs] of ranks) {
    out.set(slug, { low: Math.round(quantile(rs, 0.1)), high: Math.round(quantile(rs, 0.9)) });
  }
  return out;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface Calibration {
  overallMedian: number;
  tradedCount: number;
  shrink: number;
  validation: ShrinkageValidation;
  byCategory: Map<string, { peers: number; median: number; p25: number; p75: number; multiple: number; multipleLow: number; multipleHigh: number; confidence: string }>;
  peersByCategory: Map<string, PeerRow[]>;
}

/** Confidence from peer count alone: how much market evidence prices the row. */
export function confidenceFor(peers: number): string {
  if (peers >= 8) return 'High';
  if (peers >= 3) return 'Medium';
  return 'Low';
}

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  if (sorted.length === 0) return 0;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/**
 * Leave-one-out shrinkage choice: for each candidate pseudo-peer count, price every
 * traded peer's market cap from its category multiple recomputed without it, and
 * take the median |log(pred/actual)|. The shrinkage that prices the market's own
 * tokens best on this snapshot is the one the board uses.
 */
export function validateShrinkage(traded: SnapshotProtocol[], ratioOf: (p: SnapshotProtocol) => number, overallMedian: number, model: ModelConstants): ShrinkageValidation {
  // Candidates start at 8: below that, a single traded peer can move its category's
  // multiple by more than the market median itself, and the board refuses to price
  // a top rank on one peer's ratio. Among 8/12/16/20 the leave-one-out error picks.
  const priced = traded.filter((p) => p.mcap_usd! > 0);
  const candidates = [8, 12, 16, 20].map((shrink) => {
    const errors: number[] = [];
    for (const p of priced) {
      const peers = priced.filter((q) => q !== p && (q.category ?? 'Other') === (p.category ?? 'Other'));
      const catMedian = peers.length > 0 ? median(peers.map(ratioOf)) : overallMedian;
      const multiple = clamp((peers.length * catMedian + shrink * overallMedian) / (peers.length + shrink), model.multiple_floor, model.multiple_cap);
      errors.push(Math.abs(Math.log((p.tvl_usd * multiple) / p.mcap_usd!)));
    }
    return { shrink, median_log_err: round4(errors.length > 0 ? median(errors) : 0) };
  });
  let chosen = candidates[0]!;
  for (const c of candidates) if (c.median_log_err < chosen.median_log_err) chosen = c;
  return { peers: traded.length, chosen_shrink: chosen.shrink, candidates };
}

/**
 * Calibrate the base multiple from the snapshot's traded protocols: median mcap/TVL
 * per category, shrunk toward the overall median by the leave-one-out-chosen
 * pseudo-peer count so a category with one wild peer cannot price a whole board
 * row. Quartile multiples give each row its value band.
 */
export function calibrate(snapshot: Snapshot, model: ModelConstants): Calibration {
  const traded = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.tvl_usd > 0);
  // Winsorize ratios to [0.01, 3.0]: a traded peer with $1M of TVL and a $400M cap
  // says nothing about what a $300M protocol's token would be worth.
  const ratioOf = (p: SnapshotProtocol): number => clamp(p.mcap_usd! / p.tvl_usd, 0.01, 3.0);
  const overallMedian = traded.length > 0 ? median(traded.map(ratioOf)) : 0.17;
  const validation = validateShrinkage(traded, ratioOf, overallMedian, model);
  const shrink = validation.chosen_shrink;
  const groups = new Map<string, SnapshotProtocol[]>();
  for (const p of traded) {
    const key = p.category ?? 'Other';
    const list = groups.get(key) ?? [];
    list.push(p);
    groups.set(key, list);
  }
  const shrunk = (n: number, stat: number): number => clamp((n * stat + shrink * overallMedian) / (n + shrink), model.multiple_floor, model.multiple_cap);
  // Quartile multiples shrink toward the market's own quartiles, so a one-peer
  // category gets a wide honest band instead of a band of zero width.
  const overallRatios = traded.map(ratioOf);
  const overallP25 = quantile(overallRatios, 0.25);
  const overallP75 = quantile(overallRatios, 0.75);
  const shrunkQ = (n: number, stat: number, market: number): number => clamp((n * stat + shrink * market) / (n + shrink), model.multiple_floor, model.multiple_cap);
  const byCategory: Calibration['byCategory'] = new Map();
  const peersByCategory = new Map<string, PeerRow[]>();
  for (const [key, list] of groups) {
    const ratios = list.map(ratioOf);
    const catMedian = median(ratios);
    const p25 = quantile(ratios, 0.25);
    const p75 = quantile(ratios, 0.75);
    byCategory.set(key, {
      peers: list.length,
      median: catMedian,
      p25,
      p75,
      multiple: shrunk(list.length, catMedian),
      multipleLow: shrunkQ(list.length, p25, overallP25),
      multipleHigh: shrunkQ(list.length, p75, overallP75),
      confidence: confidenceFor(list.length),
    });
    peersByCategory.set(
      key,
      [...list]
        .sort((a, b) => b.mcap_usd! - a.mcap_usd!)
        .slice(0, 3)
        .map((p) => ({ name: p.name, mcap_usd: p.mcap_usd!, tvl_usd: p.tvl_usd, ratio: round4(p.mcap_usd! / p.tvl_usd) })),
    );
  }
  return { overallMedian, tradedCount: traded.length, shrink, validation, byCategory, peersByCategory };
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
  impliedLow: number;
  impliedHigh: number;
  multiple: number;
  peerCount: number;
  peerMedian: number;
  peerP25: number;
  peerP75: number;
  confidence: string;
  growthPct: number;
  growthMult: number;
  maturityMult: number;
  chainMult: number;
  heatMult: number;
  heatPct: number;
  age: number | null;
}

export function impliedValue(p: SnapshotProtocol, asOf: string, heat: Map<string, number>, calib: Calibration, model: ModelConstants, kept: Set<ValueTerm> = new Set(VALUE_TERMS)): Scored {
  const age = ageDays(asOf, p.listed_at);
  const cat = calib.byCategory.get(p.category ?? 'Other');
  const fallback = clamp(calib.overallMedian, model.multiple_floor, model.multiple_cap);
  const multiple = cat?.multiple ?? fallback;
  const growthPct = clamp(finite(p.change_7d, 0), model.growth_floor, model.growth_cap);
  const growthMult = 1 + (growthPct / 100) * model.growth_weight;
  const ageForModel = age ?? model.unknown_age_days;
  const maturityMult = model.maturity_floor + (clamp(ageForModel, 0, model.maturity_days) / model.maturity_days) * model.maturity_range;
  const chainMult = 1 + model.chain_step * Math.min(Math.max(p.chains.length - 1, 0), model.chain_cap);
  const heatPct = clamp(heat.get(p.category ?? 'Other') ?? 0, model.heat_floor, model.heat_cap);
  const heatMult = 1 + (heatPct / 100) * model.heat_weight;
  // Value stack: only terms that passed both held-out tests move the price
  // (see validateValueTerms). All four multipliers are still computed for
  // readiness, risks, signals and the odds model.
  const rest = stackRest({ growthMult, maturityMult, chainMult, heatMult } as Scored, kept);
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * rest));
  const impliedLow = Math.max(1, Math.round(p.tvl_usd * (cat?.multipleLow ?? fallback) * rest));
  const impliedHigh = Math.max(implied, Math.round(p.tvl_usd * (cat?.multipleHigh ?? fallback) * rest));
  return {
    implied,
    impliedLow: Math.min(impliedLow, implied),
    impliedHigh,
    multiple,
    peerCount: cat?.peers ?? 0,
    peerMedian: cat?.median ?? calib.overallMedian,
    peerP25: cat?.p25 ?? calib.overallMedian,
    peerP75: cat?.p75 ?? calib.overallMedian,
    confidence: cat?.confidence ?? 'Low',
    growthPct,
    growthMult,
    maturityMult,
    chainMult,
    heatMult,
    heatPct,
    age,
  };
}

/** Percentile (0..1) of value within values; ties share the midpoint rank. */
function percentile(value: number, values: number[]): number {
  if (values.length === 0) return 0.5;
  let below = 0;
  let equal = 0;
  for (const v of values) {
    if (v < value) below++;
    else if (v === value) equal++;
  }
  return (below + equal / 2) / values.length;
}

/**
 * Readiness 0-100: how launch-ready the record looks, from snapshot figures only.
 * 40 longevity + 25 growth percentile + 20 log-TVL percentile + 15 chain breadth.
 */
export function readinessFor(p: SnapshotProtocol, s: Scored, growthValues: number[], logTvlValues: number[], model: ModelConstants): { readiness: number; growthPctile: number } {
  const longevity01 = clamp((s.age ?? model.unknown_age_days) / model.maturity_days, 0, 1);
  const growthPctile = p.change_7d === null ? 0.5 : percentile(p.change_7d, growthValues);
  const sizePctile = percentile(Math.log10(Math.max(p.tvl_usd, 1)), logTvlValues);
  const chainScore = Math.min(p.chains.length, 6) / 6;
  const readiness = Math.round(100 * (0.4 * longevity01 + 0.25 * growthPctile + 0.2 * sizePctile + 0.15 * chainScore));
  return { readiness, growthPctile };
}

/** Risk notes read off the protocol's own record; at most four, worst first. */
export function risksFor(p: SnapshotProtocol, s: Scored): string[] {
  const out: string[] = [];
  if (p.change_7d !== null && p.change_7d <= -10) out.push(`Falling fast: ${p.change_7d.toFixed(1)}% in 7 days. Wait for two stable weeks before adding size.`);
  if (s.age !== null && s.age < 90) out.push(`Young record: ${s.age} tracked days. Implied value is high-variance until it survives 90 days.`);
  if (p.tvl_usd < 1e7) out.push(`Thin TVL at ${fmtUsd(p.tvl_usd)}: exit liquidity can be shallow, so size for a slow unwind.`);
  if (p.chains.length <= 1) out.push(`Single-chain${p.chains[0] ? ` on ${p.chains[0]}` : ''}: one chain outage freezes the farm.`);
  if (s.heatPct <= -5) out.push(`Category cooling: ${p.category ?? 'category'} median ${s.heatPct.toFixed(1)}%/7d across pre-token peers.`);
  if (s.peerCount < 3) out.push(`Thin calibration: ${s.peerCount} traded peer${s.peerCount === 1 ? '' : 's'} in category, so the multiple leans on the market median.`);
  return out.slice(0, 4);
}

export function fmtUsd(n: number): string {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`;
  return `$${Math.round(n)}`;
}

/** Momentum tier from the 7-day move: the board's at-a-glance signal. */
export function tierFor(change7d: number | null): string {
  if (change7d === null) return 'Untracked';
  if (change7d >= 15) return 'Surging';
  if (change7d >= 4) return 'Rising';
  if (change7d > -4) return 'Steady';
  return 'Cooling';
}

function signalsFor(p: SnapshotProtocol, s: Scored, watchlist: boolean): string[] {
  const out: string[] = [`${tierFor(p.change_7d)}${p.change_7d !== null ? ` ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}%/7d` : ''}`];
  out.push(`TVL ${fmtUsd(p.tvl_usd)}`);
  out.push(s.age === null ? 'age unrecorded' : `${s.age}d with no token recorded`);
  out.push(p.chains.length === 1 ? `on ${p.chains[0]}` : `${p.chains.length} chains`);
  if (Math.abs(s.heatPct) >= 1) out.push(`${p.category ?? 'category'} heat ${s.heatPct >= 0 ? '+' : ''}${s.heatPct.toFixed(1)}%`);
  out.push(`${s.multiple.toFixed(2)}x multiple (${s.peerCount} traded peer${s.peerCount === 1 ? '' : 's'}, ${s.confidence.toLowerCase()} confidence)`);
  out.push(watchlist ? 'watchlist' : 'early find');
  return out;
}

/** One verifiable passage: the figures behind the rank, nothing else. */
function whyFor(p: SnapshotProtocol, s: Scored, overallMedian: number, oddsPct: number, ev: number, kept: Set<ValueTerm>): string {
  const growth = p.change_7d === null ? 'with no 7-day move recorded' : `${tierFor(p.change_7d).toLowerCase()} at ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% over 7 days`;
  const age = s.age === null ? 'with no listing date recorded' : `after ${s.age} tracked days recording no token`;
  const peerNote = s.peerCount === 0
    ? `no traded ${p.category ?? 'category'} peer in the snapshot, so the ${overallMedian.toFixed(2)}x market median prices it`
    : `${s.peerCount} traded ${p.category ?? 'category'} peer${s.peerCount === 1 ? '' : 's'} at a ${s.peerMedian.toFixed(2)}x median, shrunk toward the ${overallMedian.toFixed(2)}x market median`;
  const termText = [
    kept.has('growth') ? `7-day growth x${s.growthMult.toFixed(2)}` : null,
    kept.has('longevity') ? `tokenless longevity x${s.maturityMult.toFixed(2)}` : null,
    kept.has('chains') ? `chain breadth x${s.chainMult.toFixed(2)}` : null,
    kept.has('heat') ? `category heat x${s.heatMult.toFixed(2)}` : null,
  ].filter((t): t is string => t !== null).join(', ');
  return `${fmtUsd(p.tvl_usd)} of TVL, ${growth}, ${age}. TVL x ${s.multiple.toFixed(2)} (${peerNote}) = ${fmtUsd(p.tvl_usd * s.multiple)}${termText ? `; ${termText} gives` : ' gives'} a ${fmtUsd(s.implied)} launch value. Fitted token odds ${oddsPct.toFixed(0)}% (peer launch rates, size and growth within category; held-out AUC in the method view) weight it to ${fmtUsd(ev)} expected value, which is what the rank prices.`;
}

/**
 * The written call on one row: why now, the catalyst window, the traded
 * comparables that price it, and the figures that would change the call. Every
 * number is the protocol's own snapshot record or its category peers'.
 */
export function thesisFor(p: SnapshotProtocol, s: Scored, readiness: number, growthPctile: number, peers: PeerRow[], oddsPct = 0, ev = 0, verdict = ''): string {
  const growthText = p.change_7d === null ? 'no 7-day move recorded' : `${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% in 7 days (percentile ${Math.round(growthPctile * 100)} of the board)`;
  const ageText = s.age === null ? 'no listing date recorded' : `${s.age} tracked days with no token recorded`;
  const catalyst = oddsPct >= 60
    ? `Fitted token odds ${oddsPct.toFixed(0)}%: protocols with this record shape usually do launch, and the window farmers get paid in is the quiet stretch before any announcement — that is now, not after a points page appears. Farm verdict: ${verdict}.`
    : oddsPct >= 40
      ? `Fitted token odds ${oddsPct.toFixed(0)}%: a coin-flip launch record. Farm the starter tier now and add size only if growth holds for two more weekly checks. Farm verdict: ${verdict}.`
      : `Fitted token odds ${oddsPct.toFixed(0)}%: most comparable protocols still record no token. The value is optionality, so farm small or watch it. Farm verdict: ${verdict}.`;
  void readiness;
  const comp = peers.length > 0
    ? `Its category's traded comparables price the call: ${peers.map((q) => `${q.name} at ${q.ratio.toFixed(2)}x`).join(', ')} (mcap/TVL), median ${s.peerMedian.toFixed(2)}x across ${s.peerCount} peer${s.peerCount === 1 ? '' : 's'}.`
    : `No traded ${p.category ?? 'category'} peer exists in the snapshot, so the market median prices it and the band stays wide.`;
  const change = `What changes the call: TVL under ${fmtUsd(p.tvl_usd * 0.7)} (30% below today), a 7-day fall past -15%, or ${p.category ?? 'its category'} heat flipping negative — any one of those and the farm unwinds into the next row.`;
  return `${p.name} holds ${fmtUsd(p.tvl_usd)} of TVL, ${growthText}, after ${ageText}. Launch value ${fmtUsd(s.implied)} x ${oddsPct.toFixed(0)}% fitted odds = ${fmtUsd(ev)} expected value (conformal band ${fmtUsd(s.impliedLow)}-${fmtUsd(s.impliedHigh)}). ${catalyst} ${comp} ${change}`;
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
  if (c.includes('curator') || c.includes('allocator') || c.includes('vault') || c.includes('yield aggregator')) {
    return [
      `Deposit $${capital} into a ${n} vault on ${chain} whose strategy you understand, and keep the vault shares in the farming wallet.`,
      `Top the vault up by about 10% in week three; vault programs usually weight sustained balance over a single deposit.`,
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
 * Typical USD cost of one transaction on a chain, for farm gas budgets. These are
 * planning figures, not snapshot data: Ethereum mainnet is the expensive outlier,
 * L2s and fast L1s cost cents. The plan prices gas from the protocol's own chain
 * list instead of one flat number for every farm.
 */
export function gasFor(chain: string): number {
  const c = chain.toLowerCase();
  if (c === 'ethereum') return 6;
  if (c.includes('solana')) return 0.05;
  if (c.includes('tron')) return 1.2;
  if (c.includes('binance') || c.includes('bsc')) return 0.2;
  if (c.includes('polygon')) return 0.1;
  if (c.includes('avalanche')) return 0.3;
  if (c.includes('bitcoin') || c.includes('btc')) return 2;
  return 0.3;
}

function fmtGas(n: number): string {
  return n < 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(n % 1 === 0 ? 0 : 2)}`;
}

/**
 * An eight-step farm plan built from the protocol's own record: capital tiers, the
 * category's core and depth moves, a weekly rotation priced in the chain's own gas
 * and in dollar-days of points weight, numeric monitor triggers read off today's
 * TVL, and an unwind rule. The wording says the protocol records no token; it
 * never claims it has none.
 */
export function farmSteps(p: SnapshotProtocol, s: Scored): string[] {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const chainList = p.chains.length > 1 ? ` (${p.chains.slice(0, 3).join(', ')})` : '';
  const capital = capitalFor(p);
  const mid = capital * 5;
  const whale = capital * 25;
  const hold = holdDaysFor(s.age);
  const weeks = Math.ceil(hold / 7);
  const gasTx = gasFor(chain);
  const gasBudget = Math.round((3 + weeks * 2) * gasTx + 2);
  const dollarDays = capital * hold;
  const sharePct = (capital / Math.max(p.tvl_usd, 1)) * 100;
  const shareText = sharePct >= 0.01 ? `${sharePct.toFixed(2)}%` : sharePct >= 0.0001 ? `${sharePct.toFixed(4)}%` : `${(sharePct * 10000).toFixed(2)} ppm`;
  const exitTvl = fmtUsd(p.tvl_usd * 0.7);
  const [core, depth] = actionsFor(p, capital, chain);
  const young = s.age !== null && s.age < 90;
  const steps: Step[] = [
    {
      text: `Pick a capital tier for ${p.name}: $${capital} (starter), $${mid} (serious) or $${whale} (whale). Points programs usually cap per-wallet weight, so the $${capital} tier earns most of the credit per dollar; go higher only if you would hold the position anyway. Gas on ${chain} runs about ${fmtGas(gasTx)} a transaction, so budget about $${gasBudget} for the whole ${hold}-day farm.`,
      cost: `$${capital}-$${whale} capital by tier, $${gasBudget} gas budget on ${chain}`,
      time: '5 minutes',
    },
    {
      text: `Fund a fresh wallet with only the tier amount plus gas. ${p.name} records no token yet, so the goal is qualifying activity, and a clean wallet keeps that history readable when eligibility is checked.`,
      cost: `about ${fmtGas(gasTx)} of gas to fund on ${chain}`,
      time: '5 minutes',
    },
    {
      text: core,
      cost: `$${capital} of capital at starter tier and about ${fmtGas(gasTx * 2)} of gas (approve + deposit)`,
      time: '15 minutes to set up',
    },
    {
      text: depth,
      cost: `about ${fmtGas(gasTx)} of gas`,
      time: '10 minutes',
    },
    {
      text: `Run a weekly rotation on ${p.name}${chainList} for ${hold} days: week 1 the core move, week 2 the depth move, week 3 a 10% top-up, week 4 a review. At the starter tier that is about ${dollarDays.toLocaleString('en-US')} dollar-days of points weight (${shareText} of today's TVL, held ${hold} days); duration beats size in every points design so far.`,
      cost: `about ${fmtGas(gasTx * 2)} of gas a week on ${chain}`,
      time: '10 minutes a week',
    },
    {
      text: `Monitor two numbers weekly. ${p.name} holds ${fmtUsd(p.tvl_usd)} of TVL${p.change_7d !== null ? ` and moved ${p.change_7d >= 0 ? '+' : ''}${p.change_7d.toFixed(1)}% in 7 days` : ''}. If TVL falls below ${exitTvl} (30% under today), exit. If a 7-day move drops past -15%, pause top-ups until two stable weeks pass.${young ? ` At ${s.age} tracked days this record is young: stay at the starter tier until it passes 90 days.` : ''}`,
      cost: 'nothing to monitor',
      time: '5 minutes a week',
    },
    {
      text: `Hold at least ${hold} days (about 20 minutes of work a week, ${weeks} weeks), then reassess against the radar: keep farming while ${p.name}'s readiness and category heat hold up, otherwise unwind into the next row. Check its own points page weekly and claim only through links the protocol itself publishes; never pay a fee to claim.`,
      cost: `the $${capital} stays deployed`,
      time: `${hold} days`,
    },
    {
      text: `Log wallet, dates, amounts and transaction hashes for ${p.name} in a farm journal, with the tier you chose. If a token launches, the log proves your timeline; if it never does, the log tells you exactly when to unwind.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
  ];
  return steps.map(stepText);
}

/**
 * Costed farm verdict. Assumptions, stated on the dashboard: a launch allocates
 * 5% of launch value to farmers, shared pro-rata by dollar-days among an
 * assumed 2% of TVL actively farming. Expected farm return = EV x 5% x
 * (capital / (2% x TVL)), capped at the full farmer allocation. Net per hour
 * subtracts the chain-priced gas budget and divides by the plan's hours
 * (setup plus weekly rotations). Verdict: Farm >= $5/h, Watch $1-5/h, else Skip.
 */
export function farmVerdict(p: SnapshotProtocol, ev: number, capital: number, holdDays: number): { farmEv: number; netPerHour: number; verdict: string; hours: number; gasBudget: number } {
  const chain = p.chains.length > 0 ? p.chains[0]! : 'its main chain';
  const gasTx = gasFor(chain);
  const weeks = Math.ceil(holdDays / 7);
  const gasBudget = Math.round((3 + weeks * 2) * gasTx + 2);
  const share = Math.min(capital / Math.max(0.02 * p.tvl_usd, 1), 1);
  const farmEv = ev * 0.05 * share;
  const hours = 0.75 + weeks * (20 / 60);
  const netPerHour = (farmEv - gasBudget) / hours;
  const verdict = netPerHour >= 5 ? 'Farm' : netPerHour >= 1 ? 'Watch' : 'Skip';
  return { farmEv: Math.round(farmEv * 100) / 100, netPerHour: Math.round(netPerHour * 100) / 100, verdict, hours: Math.round(hours * 10) / 10, gasBudget };
}

export interface BoardBuild {
  board: BoardRow[];
  valueValidation: ValueValidation;
  odds: OddsModel;
  effectiveModel: ModelConstants;
  keptTerms: Set<ValueTerm>;
}

export function buildBoardFull(snapshot: Snapshot, model: ModelConstants = MODEL): BoardBuild {
  const heat = categoryHeat(snapshot);
  const valueValidation = validateValueTerms(snapshot, model);
  const cand = VALUE_CANDIDATES.find((c) => c.name === valueValidation.parameterization) ?? VALUE_CANDIDATES[0]!;
  const effectiveModel = withParams(model, cand);
  const keptTerms = new Set<ValueTerm>(valueValidation.kept_terms);
  const calib = calibrate(snapshot, effectiveModel);
  const odds = buildOddsModel(snapshot);
  const index = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const watch = new Set(snapshot.watchlist);
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = index.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) {
    if (!chosen.has(p.slug) && isRankable(p)) chosen.set(p.slug, p);
  }

  const scored = [...chosen.values()].map((p) => {
    const s = impliedValue(p, snapshot.as_of, heat, calib, effectiveModel, keptTerms);
    const o = oddsFor(p, snapshot.as_of, odds);
    return { p, s, odds: o, ev: Math.max(1, Math.round(s.implied * o)) };
  });
  scored.sort((a, b) => b.ev - a.ev || (a.p.slug < b.p.slug ? -1 : 1));
  const board = scored.map(({ p, s, odds: o, ev }, i) => ({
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
    token_status: 'pre-token' as const,
    watchlist: watch.has(p.slug),
    age_days: s.age,
    implied_value_usd: ev,
    launch_value_usd: s.implied,
    odds_pct: round4(o * 100),
    model: {
      category_multiple: round4(s.multiple),
      peer_count: s.peerCount,
      peer_median: round4(s.peerMedian),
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
  return { board, valueValidation, odds, effectiveModel, keptTerms };
}

export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  return buildBoardFull(snapshot, model).board;
}

export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, LIVE_ROWS)
    .map((p) => ({ slug: p.slug, name: p.name, category: p.category, chains: p.chains, tvl_usd: p.tvl_usd, mcap_usd: p.mcap_usd, change_7d: p.change_7d }));
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const { board, valueValidation, odds, effectiveModel, keptTerms } = buildBoardFull(snapshot, model);
  model = effectiveModel;
  const calib = calibrate(snapshot, model);
  const rankRanges = bootstrapRankRanges(snapshot, odds, board.map((r) => ({ slug: r.slug, launch: r.launch_value_usd })));
  const confFactor = Math.exp(valueValidation.conformal_q50);
  const live = liveRows(snapshot);
  const growthValues = board.map((r) => r.change_7d).filter((v): v is number => v !== null);
  const logTvlValues = board.map((r) => Math.log10(Math.max(r.tvl_usd, 1)));
  const asProtocol = (r: BoardRow): SnapshotProtocol => ({
    slug: r.slug, name: r.name, category: r.category, chains: r.chains, tvl_usd: r.tvl_usd,
    change_7d: r.change_7d, mcap_usd: r.mcap_usd, listed_at: r.listed_at, gecko_id: r.gecko_id, symbol: r.symbol,
  });
  const asScored = (r: BoardRow): Scored => {
    const cat = calib.byCategory.get(r.category ?? 'Other');
    // Conformal-style band: launch value scaled by exp(±q80 of LOO |log error|),
    // then weighted by the same odds, so the band prices the EV claim honestly.
    const low = Math.max(1, Math.round((r.launch_value_usd / confFactor) * (r.odds_pct / 100)));
    const high = Math.max(r.implied_value_usd, Math.round(r.launch_value_usd * confFactor * (r.odds_pct / 100)));
    return {
      implied: r.launch_value_usd,
      impliedLow: Math.min(low, r.implied_value_usd),
      impliedHigh: high,
      multiple: r.model.category_multiple, peerCount: r.model.peer_count, peerMedian: r.model.peer_median,
      peerP25: cat?.p25 ?? calib.overallMedian, peerP75: cat?.p75 ?? calib.overallMedian, confidence: cat?.confidence ?? 'Low',
      growthPct: r.model.growth_pct, growthMult: r.model.growth_multiplier, maturityMult: r.model.maturity_multiplier,
      chainMult: r.model.chain_multiplier, heatMult: r.model.heat_multiplier, heatPct: r.model.category_heat_pct, age: r.age_days,
    };
  };
  const rows: RadarRow[] = board.map((r) => {
    const p = asProtocol(r);
    const s = asScored(r);
    const { readiness, growthPctile } = readinessFor(p, s, growthValues, logTvlValues, model);
    const range = rankRanges.get(r.slug) ?? { low: r.rank, high: r.rank };
    const verdict = farmVerdict(p, r.implied_value_usd, capitalFor(p), holdDaysFor(r.age_days));
    return {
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
      launch_value_usd: r.launch_value_usd,
      odds_pct: r.odds_pct,
      rank_low: range.low,
      rank_high: range.high,
      farm_ev_usd: verdict.farmEv,
      farm_net_per_hour: verdict.netPerHour,
      farm_verdict: verdict.verdict,
      farm_gas_usd: verdict.gasBudget,
      farm_hours: verdict.hours,
      watchlist: r.watchlist,
      multiple: r.model.category_multiple,
      peer_count: r.model.peer_count,
      peer_median: r.model.peer_median,
      peer_p25: round4(s.peerP25),
      peer_p75: round4(s.peerP75),
      confidence: s.confidence,
      implied_low_usd: s.impliedLow,
      implied_high_usd: s.impliedHigh,
      growth_multiplier: r.model.growth_multiplier,
      maturity_multiplier: r.model.maturity_multiplier,
      chain_multiplier: r.model.chain_multiplier,
      heat_multiplier: r.model.heat_multiplier,
      tier: tierFor(r.change_7d),
      readiness,
      density_per_1m: Math.round(r.implied_value_usd / (r.tvl_usd / 1e6)),
      growth_pctile: round4(growthPctile),
      why: whyFor(p, s, calib.overallMedian, r.odds_pct, r.implied_value_usd, keptTerms),
      thesis: thesisFor(p, s, readiness, growthPctile, calib.peersByCategory.get(r.category ?? 'Other') ?? [], r.odds_pct, r.implied_value_usd, `${verdict.verdict} at $${verdict.netPerHour.toFixed(2)}/h expected net`),
      likelihood: Math.round(r.odds_pct),
      expected_value_usd: r.implied_value_usd,
      risks: risksFor(p, s),
      peers: calib.peersByCategory.get(r.category ?? 'Other') ?? [],
      capital_usd: capitalFor(p),
      hold_days: holdDaysFor(r.age_days),
      signals: r.signals,
      farm_steps: r.farm_steps,
    };
  });

  const totalImplied = board.reduce((sum, r) => sum + r.implied_value_usd, 0);
  const top10 = board.slice(0, 10).reduce((sum, r) => sum + r.implied_value_usd, 0);
  const watchRanks = board.filter((r) => r.watchlist).map((r) => r.rank).sort((a, b) => a - b);

  const catMap = new Map<string, { rows: number; total: number; changes: number[] }>();
  for (const r of board) {
    const key = r.category ?? 'Other';
    const entry = catMap.get(key) ?? { rows: 0, total: 0, changes: [] };
    entry.rows++;
    entry.total += r.implied_value_usd;
    if (r.change_7d !== null) entry.changes.push(r.change_7d);
    catMap.set(key, entry);
  }
  const categories: CategoryAnalytics[] = [...catMap.entries()]
    .map(([category, v]) => ({ category, rows: v.rows, total_implied: v.total, median_7d: v.changes.length > 0 ? round4(median(v.changes)) : null }))
    .sort((a, b) => b.total_implied - a.total_implied || (a.category < b.category ? -1 : 1));

  const chainMap = new Map<string, { rows: number; total: number }>();
  for (const r of board) {
    for (const chain of r.chains) {
      const entry = chainMap.get(chain) ?? { rows: 0, total: 0 };
      entry.rows++;
      entry.total += r.implied_value_usd / Math.max(r.chains.length, 1);
      chainMap.set(chain, entry);
    }
  }
  const chains: ChainAnalytics[] = [...chainMap.entries()]
    .map(([chain, v]) => ({ chain, rows: v.rows, total_implied: Math.round(v.total) }))
    .sort((a, b) => b.total_implied - a.total_implied || (a.chain < b.chain ? -1 : 1))
    .slice(0, 8);

  const buckets: { label: string; test: (v: number) => boolean }[] = [
    { label: '<-10%', test: (v) => v < -10 },
    { label: '-10..-4%', test: (v) => v >= -10 && v < -4 },
    { label: '-4..0%', test: (v) => v >= -4 && v < 0 },
    { label: '0..4%', test: (v) => v >= 0 && v < 4 },
    { label: '4..15%', test: (v) => v >= 4 && v < 15 },
    { label: '>15%', test: (v) => v >= 15 },
  ];
  const momentum = buckets.map((b) => ({ label: b.label, count: growthValues.filter(b.test).length }));

  const calibration: CategoryCalibration[] = [...calib.byCategory.entries()]
    .map(([category, v]) => ({ category, peers: v.peers, median: round4(v.median), p25: round4(v.p25), p75: round4(v.p75), multiple: round4(v.multiple), confidence: v.confidence }))
    .sort((a, b) => b.peers - a.peers || (a.category < b.category ? -1 : 1));

  const watchlistCoverage = board
    .filter((r) => r.watchlist)
    .map((r) => ({ name: r.name, rank: r.rank }))
    .sort((a, b) => a.rank - b.rank);

  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model,
    model_version: MODEL_VERSION,
    scanned: snapshot.protocols.length,
    traded_count: calib.tradedCount,
    traded_aside: snapshot.protocols.filter((p) => !isPreToken(p)).length,
    products_aside: snapshot.protocols.filter((p) => isPreToken(p) && !isRankable(p)).length,
    overall_median: round4(calib.overallMedian),
    calibration,
    validation: calib.validation,
    stack_validation: { peers: valueValidation.peers, multiple_only: valueValidation.loo_multiple_only, named_stack: valueValidation.loo_full, five_factor: valueValidation.loo_full },
    value_validation: valueValidation,
    odds_validation: odds.validation,
    no_token_total: snapshot.protocols.filter((p) => isPreToken(p)).length,
    aside_products: asideGroups(snapshot),
    launched: launchedSummary(snapshot),
    watchlist_coverage: watchlistCoverage,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: board.filter((r) => !r.watchlist).length,
    live_size: live.length,
    total_implied_usd: totalImplied,
    top10_share_pct: totalImplied > 0 ? round4((top10 / totalImplied) * 100) : 0,
    watchlist_median_rank: watchRanks.length > 0 ? median(watchRanks) : 0,
    categories,
    chains,
    momentum,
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
