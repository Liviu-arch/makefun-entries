# Strategy

The score is final BTC times one minus the worst drawdown, so this bot treats capital
preservation as the main job and trades only when a trend is confirmed. Holding BTC scores
exactly 1.0 but takes no prize, so the bot needs a small number of well-chosen trades.

## How it decides

For each asset (ETH, SOL, RAY, all quoted in BTC) the bot keeps the close history and two
exponential moving averages of closes: a fast EMA over 6 steps and a slow EMA over 48 steps.
It also tracks its own BTC balance, positions, and pending orders exactly as the engine
settles them: an order decided on an asset's line fills at that asset's next line's open only
when that line closes exactly one step (900000 ms) later, with the 0.3% fee applied in exact
integer arithmetic; otherwise the order was rejected and nothing changed.

**Entry.** With no position in the asset, at least 48 closes of history, and the asset out of
cooldown, the bot buys when all three hold: the fast EMA is above the slow EMA, the close is
above the slow EMA, and the 24-step momentum (close versus the close 24 steps ago) is above
+1.2%. The buy is 30% of total holdings, reduced when needed so total exposure (open
positions plus pending buys) stays at or below 75% of holdings; if less than 20% of room
remains it holds instead. A buy is also skipped unless the tracked BTC balance covers the
spend with a 3% safety margin, so buys are not rejected for insufficient BTC.

**Exit.** A position is sold in full (100%) when the close falls 4% below the best close since
entry (trailing stop) or 2% below the fill price (hard stop). The asset then cools down for
12 steps from the exit decision before it can be bought again. A trend-break exit (fast EMA
below slow EMA with the close below the slow EMA) was tested in three forms and dropped: on
the practice window each form cut the score (1.0236 to 1.0003, 1.0071 and 0.9965) by exiting
into pullbacks that recovered and re-entering after cooldown, adding fee-paying churn.

**Circuit breaker.** If total holdings fall 3% below their peak, the bot sells every position
as each asset's line arrives and makes no further buys. The peak and drawdown are settled at
step boundaries: when a line with a new step time arrives, the previous step's equity (its
fills settled, its closes complete) updates the peak and the drawdown the breaker reads. This
matches the engine's equity curve, which records total holdings at each step's closes, so the
breaker never trips on an intra-step mix of two steps' closes that the score never records.

**End of window.** No new buys after step 284 of the 288-step window, so no order is wasted
on the last steps; any position still open at the end is sold by the engine's closing sale.

## Why these choices

On 15-minute candles the 0.3% fee punishes churn: the kit's candle-momentum baseline makes
440 trades on the practice window and scores about 0.62. This bot makes 4 trades on the same
window. Slow confirmation (48-step EMA, 24-step momentum above 1.2%) keeps it out of flat,
noisy stretches; the trailing stop lets a real trend run while capping give-back; the 75%
exposure cap and 3% circuit breaker bound the drawdown term of the score. Parameters were
chosen for robustness across walk-forward splits of the practice window and block-bootstrap
resamples of it, not for the best single-window score. The bot is deterministic: no
randomness, no clock, no network, standard library only.

Practice window result (local replay with the exact engine arithmetic): score 1.0236,
final BTC 1.0374, worst drawdown 1.34%, 4 trades.
