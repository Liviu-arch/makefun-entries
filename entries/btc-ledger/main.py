# BTC Ledger bot: capital-preserving trend follower for ETH/SOL/RAY quoted in BTC.
#
# Protocol (agent-fun/btc-ledger/v1): one JSON candle line per 15-minute step and asset on stdin,
# answered with exactly one JSON decision line on stdout, flushed at once:
#   {"action":"hold"} | {"action":"buy","pct":N} | {"action":"sell","pct":N}   (N whole, 20..100)
# Prices are integer strings in pBTC per whole unit. Orders fill at the asset's next candle open
# with a 0.3% fee; an order whose asset has no candle at the next step is rejected.
#
# Strategy (see STRATEGY.md): the score is final BTC x (1 - worst drawdown), so this bot trades
# rarely and small. It buys only a confirmed uptrend (EMA6 above EMA48, price above EMA48, and
# 24-step momentum above 1.2%), sizes each buy at 30% of total holdings with total exposure
# (positions plus pending buys) capped at 75%, and exits a position in full on a 4% trailing stop
# from its best close since entry or a 2% hard stop from the fill price. An equity circuit breaker
# flattens everything and stops trading if drawdown from the equity peak reaches 3%; the peak and
# drawdown it reads are settled at step boundaries, matching the engine's equity curve (total
# holdings at each step's closes), never an intra-step mix of two steps' closes. After an exit
# decision the asset cools down for 12 steps. No new buys after step 284 of the 288-step window.
#
# The bot tracks its own BTC balance, positions and pending orders exactly as the engine settles
# them: an order decided on an asset's line fills at that asset's next line's open only when that
# line closes exactly one step (900000 ms) later; otherwise it was rejected and nothing changed.
# Buy sizing keeps a safety margin against the tracked BTC balance so buys cannot be rejected
# for insufficient BTC. Deterministic: no randomness, no clock, no network. Standard library only.

import json
import sys

STEP_MS = 900_000
PBTC = 10**12
START = PBTC
ASSETS = ("ETH", "SOL", "RAY")
HOLD = {"action": "hold"}

FAST = 6
SLOW = 48
MOM_LEN = 24
MOM_THR = 0.012
SIZE = 30
CAP = 0.75
TRAIL = 0.04
STOP = 0.02
CB = 0.03
COOLDOWN = 12
MIN_HIST = 48
LAST_BUY_STEP = 284


def value(qty, price):
    return qty * price // PBTC


def after_fee(x):
    return x * 9970 // 10000


class Bot:
    def __init__(self):
        self.btc = START
        self.qty = {a: 0 for a in ASSETS}
        self.latest = {}
        self.pending = {}  # asset -> (side, amount, decided_t); amount = spend (buy) or qty (sell)
        self.entry_price = {}
        self.peak_close = {}
        self.hist = {a: [] for a in ASSETS}
        self.ema_f = {}
        self.ema_s = {}
        self.cool_until = {a: -1 for a in ASSETS}
        self.seen_t = set()
        self.step_count = 0
        self.peak_equity = START
        self.cb_tripped = False
        self.cur_t = None
        self.settled_dd = 0.0

    def equity(self):
        e = self.btc
        for a, q in self.qty.items():
            if q > 0 and a in self.latest:
                e += value(q, self.latest[a])
        return e

    def exposure(self):
        e = self.equity()
        if e <= 0:
            return 0.0
        pos = sum(value(q, self.latest[a]) for a, q in self.qty.items() if q > 0 and a in self.latest)
        pending_buys = sum(v[1] for v in self.pending.values() if v[0] == "buy")
        return (pos + pending_buys) / e

    def drawdown(self):
        # Settled at step boundaries only (see settle): the drawdown of total holdings at the
        # last completed step's closes from the peak of those step equities, as the engine's
        # equity curve records it. Intra-step mixes of two steps' closes never reach the breaker.
        return self.settled_dd

    def settle(self, asset, t, open_, close):
        if self.cur_t is not None and t != self.cur_t:
            # A new step begins: the previous step's equity is now final (its fills settled
            # during its lines, its closes all in latest), so settle peak and drawdown from it
            # before this line changes anything.
            e = self.equity()
            if e > self.peak_equity:
                self.peak_equity = e
            self.settled_dd = 1.0 - e / self.peak_equity
        self.cur_t = t
        if t not in self.seen_t:
            self.seen_t.add(t)
            self.step_count = len(self.seen_t)
        p = self.pending.pop(asset, None)
        if p is not None:
            side, amount, decided_t = p
            if t == decided_t + STEP_MS:
                if side == "buy":
                    q = after_fee(amount) * PBTC // open_
                    if q > 0 and amount <= self.btc:
                        self.btc -= amount
                        self.qty[asset] += q
                        self.entry_price[asset] = open_
                        self.peak_close[asset] = close
                else:
                    q = min(amount, self.qty[asset])
                    if q > 0:
                        self.btc += after_fee(value(q, open_))
                        self.qty[asset] -= q
                        if self.qty[asset] == 0:
                            self.entry_price.pop(asset, None)
                            self.peak_close.pop(asset, None)
        self.latest[asset] = close
        if self.qty[asset] > 0:
            self.peak_close[asset] = max(self.peak_close.get(asset, close), close)

    def order_buy(self, asset, t, pct):
        spend = self.equity() * pct // 100
        waiting = sum(v[1] for v in self.pending.values() if v[0] == "buy")
        if spend <= 0 or spend > (self.btc - waiting) * 97 // 100:
            return HOLD
        self.pending[asset] = ("buy", spend, t)
        return {"action": "buy", "pct": pct}

    def order_sell_all(self, asset, t, close):
        if self.qty[asset] <= 0:
            return HOLD
        q = self.equity() * PBTC // close
        q = min(q, self.qty[asset])
        if q <= 0:
            return HOLD
        self.pending[asset] = ("sell", q, t)
        # Cooldown runs from the exit decision, not from when the fill is observed a step
        # later, so the 12-step pause means the same whether or not the next candle exists.
        self.cool_until[asset] = self.step_count + COOLDOWN
        return {"action": "sell", "pct": 100}

    def decide(self, candle):
        asset = candle["asset"]
        t = candle["t"]
        open_ = candle["o"]
        close = candle["c"]
        self.settle(asset, t, open_, close)
        holding = self.qty[asset] > 0

        hist = self.hist[asset]
        hist.append(close)
        kf = 2.0 / (FAST + 1)
        ks = 2.0 / (SLOW + 1)
        self.ema_f[asset] = close if asset not in self.ema_f else self.ema_f[asset] + kf * (close - self.ema_f[asset])
        self.ema_s[asset] = close if asset not in self.ema_s else self.ema_s[asset] + ks * (close - self.ema_s[asset])

        if self.drawdown() >= CB:
            self.cb_tripped = True
        if self.cb_tripped:
            return self.order_sell_all(asset, t, close) if holding else HOLD

        if holding:
            entry = self.entry_price.get(asset, close)
            peak = self.peak_close.get(asset, close)
            if close < peak * (1 - TRAIL) or close < entry * (1 - STOP):
                return self.order_sell_all(asset, t, close)
            return HOLD

        if self.step_count > LAST_BUY_STEP:
            return HOLD
        if len(hist) < max(MIN_HIST, MOM_LEN + 1):
            return HOLD
        if self.step_count < self.cool_until[asset]:
            return HOLD
        if self.exposure() >= CAP:
            return HOLD
        mom = close / hist[-1 - MOM_LEN] - 1.0
        if self.ema_f[asset] > self.ema_s[asset] and mom > MOM_THR and close > self.ema_s[asset]:
            room = CAP - self.exposure()
            pct = SIZE
            if room * 100 < pct:
                pct = int(room * 100)
            if pct < 20:
                return HOLD
            return self.order_buy(asset, t, pct)
        return HOLD


def parse_line(line):
    try:
        c = json.loads(line)
    except (ValueError, RecursionError):
        return None
    if not isinstance(c, dict):
        return None
    asset, t = c.get("asset"), c.get("t")
    if asset not in ASSETS or type(t) is not int:
        return None
    prices = {}
    for key, name in (("open", "o"), ("high", "h"), ("low", "l"), ("close", "c")):
        v = c.get(key)
        if not (isinstance(v, str) and v.isascii() and v.isdigit() and len(v) <= 20):
            return None
        prices[name] = int(v)
    if prices["o"] <= 0 or prices["c"] <= 0:
        return None
    return {"asset": asset, "t": t, **prices}


def main():
    bot = Bot()
    src = sys.stdin.buffer
    out = sys.stdout
    while True:
        raw = src.readline()
        if not raw:
            return
        line = raw.decode("utf-8", errors="replace").rstrip("\r\n")
        candle = parse_line(line)
        decision = bot.decide(candle) if candle is not None else HOLD
        out.write(json.dumps(decision, separators=(",", ":")) + "\n")
        out.flush()


if __name__ == "__main__":
    main()
