import os
import sys


def swar_cap(ws, vs, W, total_v):
    # At-most-weight DP packed into one bigint, one lane per
    # capacity: lane c holds the best value with total weight at
    # most c. Lane width L is total_v's bit length plus one, so
    # every lane value stays below 2^(L-1): adding the broadcast
    # guard h = 2^(L-1) per lane never carries between lanes.
    # The candidate B shifts the previous row by w lanes and adds
    # v on lanes at least w (v * rh, rh cached per w); bits B
    # shifts past the top lane are harmless because the lane-wise
    # max below only ever adds d & mask, and mask is zero above
    # the top lane. The max uses d = B + h - X: d's guard bit
    # marks lanes where B >= X, and d & mask is the per-lane
    # gain, so X += gain raises exactly those lanes to B.
    L = total_v.bit_length() + 1
    if L < 3:
        L = 3
    full = (1 << L) - 1
    lanes = W + 1
    wmask = (1 << (L * lanes)) - 1
    rep = wmask // full
    h = rep << (L - 1)
    Lm1 = L - 1
    X = 0
    if W <= 262144:
        rhs = [None] * (W + 1)
        for w, v in zip(ws, vs):
            rh = rhs[w]
            if rh is None:
                rh = rep & (wmask ^ ((1 << (L * w)) - 1))
                rhs[w] = rh
            B = (X << (L * w)) + v * rh
            d = B + h - X
            t = d & h
            X += d & (t - (t >> Lm1))
    else:
        rhs = {}
        get = rhs.get
        for w, v in zip(ws, vs):
            rh = get(w)
            if rh is None:
                rh = rep & (wmask ^ ((1 << (L * w)) - 1))
                rhs[w] = rh
            B = (X << (L * w)) + v * rh
            d = B + h - X
            t = d & h
            X += d & (t - (t >> Lm1))
    return (X >> (L * W)) & full


def swar_val(ws, vs, W, V):
    # Exact-value DP (min weight per exact value) packed into one
    # bigint, one lane per value. Weights above W are clamped to
    # the sentinel W + 1, since only weights at most W can win.
    # Each lane stores inv = (2^(L-1) - 1) - weight, with the
    # sentinel weight stored as inv_inf, so a lane-wise max of
    # inv is a lane-wise min of weight. L is chosen so inv_inf
    # is at least the largest item weight: subtracting a
    # broadcast weight then never borrows between lanes once the
    # lanes below the shift are filled with inv_inf, and a
    # sentinel lane's candidate (inv_inf - w) always loses the
    # max against its own inv_inf, so no reachable mask is
    # needed. The lane-wise max uses the same guard-bit gain
    # trick as swar_cap, and the answer is read off the highest
    # set guard bit of X + h - need * rep, which marks exactly
    # the lanes whose weight is at most W.
    L = (W + max(ws) + 1).bit_length() + 1
    full = (1 << L) - 1
    lanes = V + 1
    wmask = (1 << (L * lanes)) - 1
    rep = wmask // full
    h = rep << (L - 1)
    Lm1 = L - 1
    inv_inf = (1 << Lm1) - 1 - (W + 1)
    X = inv_inf * rep + (W + 1)
    low_adds = {}
    wreps = {}
    la_get = low_adds.get
    wr_get = wreps.get
    for v, w in zip(vs, ws):
        low_add = la_get(v)
        if low_add is None:
            low_add = inv_inf * (rep & ((1 << (L * v)) - 1))
            low_adds[v] = low_add
        wr = wr_get(w)
        if wr is None:
            wr = w * rep
            wreps[w] = wr
        B = (((X << (L * v)) & wmask) | low_add) - wr
        d = B + h - X
        t = d & h
        X += d & (t - (t >> Lm1))
    need = inv_inf + 1
    t = (X + h - need * rep) & h
    if not t:
        return 0
    return (t.bit_length() - 1 - Lm1) // L


def cap_dp(pairs, W):
    # Exact-weight DP by slice list comprehensions over pairs
    # sorted by weight ascending, so the reachable prefix bounds
    # each update. Wins for tiny cases where bigint setup would
    # dominate.
    NEG = -4_000_000_000_000_000_000
    dp = [NEG] * (W + 1)
    dp[0] = 0
    cum = 0
    for w, v in pairs:
        cum += w
        hi = W if cum > W else cum
        dp[w:hi + 1] = [t if (t := y + v) > x else x
                        for x, y in zip(dp[w:hi + 1], dp[:hi - w + 1])]
    return max(dp)


def val_dp(pairs_v, W, V):
    INF = 4_000_000_000_000_000_000
    dp = [INF] * (V + 1)
    dp[0] = 0
    cum = 0
    for v, w in pairs_v:
        cum += v
        hi = V if cum > V else cum
        dp[v:hi + 1] = [t if (t := y + w) < x else x
                        for x, y in zip(dp[v:hi + 1], dp[:hi - v + 1])]
    for v in range(V, -1, -1):
        if dp[v] <= W:
            return v
    return 0


def val_dp_grouped(ws, vs, W, V):
    # Bounded knapsack over value groups: for each distinct
    # value, take the k cheapest weights (prefix sums pref are
    # convex), and convolve dp with pref per residue class. The
    # candidate functions f_s(m) = dp[s] + pref[m - s] cross at
    # most once, older candidates eroding as m grows, so the
    # lower envelope is maintained as a deque of candidates with
    # the m at which each becomes best: a new candidate's start
    # is its crossing with the deque's back candidate, found by
    # bisecting the cached window sums pref[y + d] - pref[y] for
    # the candidate gap d, backs it dominates are popped, and
    # the front advances as starts pass or candidates expire
    # past the group size k.
    from bisect import bisect_left
    from operator import sub
    groups = {}
    for w, v in zip(ws, vs):
        g = groups.get(v)
        if g is None:
            groups[v] = [w]
        else:
            g.append(w)
    INF = 4_000_000_000_000_000_000
    dp = [INF] * (V + 1)
    dp[0] = 0
    for v, g in groups.items():
        g.sort()
        k = len(g)
        pref = [0] * (k + 1)
        s = 0
        for i, w in enumerate(g, 1):
            s += w
            pref[i] = s
        ndp = [INF] * (V + 1)
        win_sums = {1: g}
        ws_get = win_sums.get
        for r in range(v):
            dpr = dp[r::v]
            cand_s = []
            cand_start = []
            cs_append = cand_s.append
            ct_append = cand_start.append
            cs_pop = cand_s.pop
            ct_pop = cand_start.pop
            head = 0
            n_cand = 0
            a_back = 0
            a_start_back = 0
            dpr_back = 0
            out = []
            out_append = out.append
            for m, dm in enumerate(dpr):
                start = m
                while n_cand > head:
                    d = m - a_back
                    Sd = ws_get(d)
                    if Sd is None:
                        Sd = list(map(sub, pref[d:], pref))
                        win_sums[d] = Sd
                    start = m + bisect_left(Sd, dm - dpr_back)
                    if start <= a_start_back:
                        cs_pop()
                        ct_pop()
                        n_cand -= 1
                        if n_cand > head:
                            a_back = cand_s[-1]
                            a_start_back = cand_start[-1]
                            dpr_back = dpr[a_back]
                    else:
                        break
                cs_append(m)
                ct_append(start)
                n_cand += 1
                a_back = m
                a_start_back = start
                dpr_back = dm
                lim = m - k
                while cand_s[head] < lim or (
                        head + 1 < n_cand
                        and cand_start[head + 1] <= m):
                    head += 1
                s_best = cand_s[head]
                out_append(dpr[s_best] + pref[m - s_best])
            ndp[r::v] = out
        dp = ndp
    for v in range(V, -1, -1):
        if dp[v] <= W:
            return v
    return 0


def frontier(pairs, W, rem_budget, fcap):
    # Pareto frontier as two parallel lists (weights ascending,
    # values strictly ascending). pairs sorted by weight
    # descending: big items first keeps the frontier small for
    # most of the run. Each step merges the frontier with its
    # shifted copy in one pass over the two sorted runs with
    # both heads cached, dropping dominated points as it goes;
    # once one run is exhausted the other's tail is appended by
    # slice, since its values ascend past the running best at a
    # bisectable point. Returns (fw, fv), or None when the
    # projected remaining work (frontier size extrapolated from
    # the recent growth slope) exceeds rem_budget, so a fallback
    # method can take over while sunk work is small.
    from bisect import bisect_right
    fw = [0]
    fv = [0]
    n = len(pairs)
    last_f = 1
    last_k = 0
    spent = 0
    br = bisect_right
    for k, (wi, vi) in enumerate(pairs, 1):
        F = len(fw)
        m = br(fw, W - wi)
        spent += F + m
        if m == 0:
            continue
        nw = []
        nv = []
        nwa = nw.append
        nva = nv.append
        best = -1
        i = 0
        j = 0
        aw = fw[0]
        av = fv[0]
        bw = aw + wi
        bv = av + vi
        while True:
            if bw < aw:
                w = bw
                v = bv
                j += 1
                if v > best:
                    nwa(w)
                    nva(v)
                    best = v
                if j >= m:
                    break
                bw = fw[j] + wi
                bv = fv[j] + vi
            elif aw < bw:
                w = aw
                v = av
                i += 1
                if v > best:
                    nwa(w)
                    nva(v)
                    best = v
                if i >= F:
                    break
                aw = fw[i]
                av = fv[i]
            else:
                w = aw
                v = av if av >= bv else bv
                i += 1
                j += 1
                if v > best:
                    nwa(w)
                    nva(v)
                    best = v
                if i >= F or j >= m:
                    break
                aw = fw[i]
                av = fv[i]
                bw = fw[j] + wi
                bv = fv[j] + vi
        if j >= m and i < F:
            if F - i > 8:
                i0 = br(fv, best, i, F)
                nw.extend(fw[i0:F])
                nv.extend(fv[i0:F])
            else:
                while i < F:
                    v = fv[i]
                    if v > best:
                        nwa(fw[i])
                        nva(v)
                        best = v
                    i += 1
        elif i >= F and j < m:
            if m - j > 8:
                j0 = br(fv, best - vi, j, m)
                nw.extend([x + wi for x in fw[j0:m]])
                nv.extend([y + vi for y in fv[j0:m]])
            else:
                while j < m:
                    v = fv[j] + vi
                    if v > best:
                        nwa(fw[j] + wi)
                        nva(v)
                        best = v
                    j += 1
        if len(nw) > fcap:
            return None
        fw = nw
        fv = nv
        if k % 4 == 0 and k < n:
            F = len(fw)
            slope = (F - last_f) / (k - last_k)
            last_f = F
            last_k = k
            rem = n - k
            if slope <= 0:
                proj_rem = F * rem
            elif F + slope * rem <= fcap:
                proj_rem = F * rem + slope * rem * rem / 2
            else:
                t_hit = int((fcap - F) / slope) if F < fcap else 0
                proj_rem = (F * t_hit + slope * t_hit * t_hit / 2
                            + fcap * (rem - t_hit))
            if spent + proj_rem > rem_budget:
                return None
    return fw, fv


def mitm(ws, vs, W):
    from bisect import bisect_right
    n = len(ws)
    n1 = n // 2
    sw = [0]
    sv = [0]
    for i in range(n1, n):
        w = ws[i]
        v = vs[i]
        sw += [x + w for x in sw]
        sv += [x + v for x in sv]
    pairs = sorted((w, v) for w, v in zip(sw, sv) if w <= W)
    pw = []
    pv = []
    best = -1
    for w, v in pairs:
        if v > best:
            pw.append(w)
            pv.append(v)
            best = v
    fw = [0]
    fv = [0]
    for i in range(n1):
        w = ws[i]
        v = vs[i]
        fw += [x + w for x in fw]
        fv += [x + v for x in fv]
    ans = 0
    br = bisect_right
    for w, v in zip(fw, fv):
        if w > W:
            continue
        j = br(pw, W - w) - 1
        if j >= 0:
            t = v + pv[j]
            if t > ans:
                ans = t
    return ans


def mitm_frontier(ws, vs, W):
    # Meet in the middle where each half is reduced to its Pareto
    # frontier incrementally. Halves are interleaved from the
    # weight-descending order so both mix large and small items.
    # Returns None if a half's frontier grows past its budget.
    pairs = sorted(zip(ws, vs), reverse=True)
    h1 = pairs[0::2]
    h2 = pairs[1::2]
    sub = 1 << len(h1)
    fcap = sub
    if W + 1 < fcap:
        fcap = W + 1
    rem_budget = int(sub * 1.2) + 1000
    fr2 = frontier(h2, W, rem_budget, fcap)
    if fr2 is None:
        return None
    fr1 = frontier(h1, W, rem_budget, fcap)
    if fr1 is None:
        return None
    ans = 0
    j = -1
    pw, pv = fr2
    fw, fv = fr1
    lp = len(pw)
    for idx in range(len(fw) - 1, -1, -1):
        lim = W - fw[idx]
        while j + 1 < lp and pw[j + 1] <= lim:
            j += 1
        if j >= 0:
            t = fv[idx] + pv[j]
            if t > ans:
                ans = t
    return ans


def compress_by_weight(ws, vs, W):
    # Keep, per weight, only the W // w most valuable items: more
    # than that can never be taken together.
    if W <= 200000:
        buckets = [[] for _ in range(W + 1)]
        for w, v in zip(ws, vs):
            buckets[w].append(v)
        nws = []
        nvs = []
        for w in range(1, W + 1):
            g = buckets[w]
            if not g:
                continue
            k = W // w
            if len(g) > k:
                if k == 1:
                    g = [max(g)]
                else:
                    g.sort(reverse=True)
                    del g[k:]
            nws.extend([w] * len(g))
            nvs.extend(g)
        return nws, nvs
    groups = {}
    for w, v in zip(ws, vs):
        groups.setdefault(w, []).append(v)
    nws = []
    nvs = []
    for w, g in groups.items():
        k = W // w
        if len(g) > k:
            g.sort(reverse=True)
            del g[k:]
        nws.extend([w] * len(g))
        nvs.extend(g)
    return nws, nvs


def solve_case(ws, vs, W, total_w, total_v):
    n = len(ws)
    if n == 0:
        return 0
    if total_w <= W:
        return total_v
    if n == 1:
        return vs[0]
    cap_cells = n * W
    val_cells = n * total_v
    best_cells = cap_cells if cap_cells < val_cells else val_cells
    if n < 22:
        # Pick by estimated cost: SWAR runs cost a setup plus,
        # per item, about eleven bigint passes over the packed
        # lanes (digits of 30 bits, plus a fixed pass overhead
        # that dominates when the packed state is tiny); MITM
        # costs per enumerated subset; the slice DPs cost per
        # cell. The constants are calibrated on this class of
        # machine and only steer the choice between exact
        # methods.
        Lcap = total_v.bit_length() + 1
        est_swar_cap = 700 + n * (11 * ((W + 1) * Lcap // 20 + 45) + 70)
        Lval = (W + total_w + 1).bit_length() + 1
        est_swar_val = 700 + n * (11 * ((total_v + 1) * Lval // 20 + 45) + 70)
        est_mitm = 700 + (1 << ((n + 1) // 2)) * 260
        est_capdp = 500 + n * (W * 36 + 320)
        est_valdp = 500 + n * (total_v * 36 + 320)
        est_best = est_swar_cap
        method = 0
        if est_swar_val < est_best:
            est_best = est_swar_val
            method = 1
        if est_mitm < est_best:
            est_best = est_mitm
            method = 2
        if est_capdp < est_best:
            est_best = est_capdp
            method = 3
        if est_valdp < est_best:
            method = 4
        if method == 2 and n >= 16:
            r = mitm_frontier(ws, vs, W)
            return r if r is not None else mitm(ws, vs, W)
        if method == 0:
            return swar_cap(ws, vs, W, total_v)
        if method == 1:
            return swar_val(ws, vs, W, total_v)
        if method == 2:
            return mitm(ws, vs, W)
        if method == 3:
            return cap_dp(sorted(zip(ws, vs)), W)
        return val_dp(sorted(zip(vs, ws)), W, total_v)
    if n <= 34:
        sub = 1 << ((n + 1) // 2)
        if sub * 32 <= cap_cells and sub * 32 <= val_cells:
            r = mitm_frontier(ws, vs, W)
            return r if r is not None else mitm(ws, vs, W)
    if cap_cells <= val_cells:
        if n > 4 * W:
            ws, vs = compress_by_weight(ws, vs, W)
            n = len(ws)
            cap_cells = n * W
            total_v = sum(vs)
            if cap_cells < best_cells:
                best_cells = cap_cells
        pairs = sorted(zip(ws, vs), reverse=True)
        fr = frontier(pairs, W, best_cells // 16 + 600, W + 1)
        if fr is not None:
            return fr[1][-1]
        return swar_cap(ws, vs, W, total_v)
    pairs = sorted(zip(ws, vs), reverse=True)
    fr = frontier(pairs, W, best_cells // 16 + 600, total_v + 1)
    if fr is not None:
        return fr[1][-1]
    distinct = len(set(vs))
    if distinct <= 128:
        Lval = (W + total_w + 1).bit_length() + 1
        est_swar_val = n * (11 * ((total_v + 1) * Lval // 20 + 45) + 70)
        est_grouped = distinct * (total_v * 1100 + 2000)
        if est_grouped < est_swar_val:
            return val_dp_grouped(ws, vs, W, total_v)
    return swar_val(ws, vs, W, total_v)


_TAB = bytes.maketrans(b' \n', b',,')


class _ScanCtx:
    object_hook = None
    parse_float = float
    parse_int = int
    parse_constant = None
    strict = True
    object_pairs_hook = None
    memo = {}


def _scan_nums(data):
    # Parse the batch's integers with the C JSON scanner: the
    # input format (decimal integers separated by one space,
    # lines ending LF) becomes a JSON array after translating
    # separators to commas. Importing _json directly skips the
    # json package's heavier imports; used only for large
    # inputs, where the parse saving covers the import.
    import _json
    scan = _json.make_scanner(_ScanCtx())
    s = data.translate(_TAB).decode()
    if s.endswith(','):
        # A trailing separator becomes a trailing comma; close
        # the array with a dummy 0 element instead of copying
        # the whole string to strip it. The batch reader reads
        # exactly the numbers its cases name, so the extra
        # trailing element is never touched.
        return scan('[' + s + '0]', 0)[0]
    return scan('[' + s + ']', 0)[0]


def solve_batch(data):
    if len(data) > 40000:
        try:
            nums = _scan_nums(data)
        except Exception:
            nums = list(map(int, data.split()))
    else:
        nums = list(map(int, data.split()))
    if not nums:
        return ''
    out = []
    append_out = out.append
    idx = 1
    t = nums[0]
    for _ in range(t):
        N = nums[idx]
        W = nums[idx + 1]
        idx += 2
        end = idx + 2 * N
        if N < 64:
            ws = []
            vs = []
            wa = ws.append
            va = vs.append
            total_w = 0
            total_v = 0
            j = idx
            while j < end:
                w = nums[j]
                v = nums[j + 1]
                j += 2
                if w <= W and v > 0:
                    wa(w)
                    va(v)
                    total_w += w
                    total_v += v
            idx = end
            append_out(str(solve_case(ws, vs, W, total_w, total_v)))
            continue
        ws_raw = nums[idx:end:2]
        vs_raw = nums[idx + 1:end:2]
        idx = end
        if not ws_raw:
            append_out('0')
            continue
        total_w = sum(ws_raw)
        if total_w <= W:
            append_out(str(sum(vs_raw)))
            continue
        if max(ws_raw) <= W:
            if min(vs_raw) > 0:
                ws = ws_raw
                vs = vs_raw
                total_v = sum(vs_raw)
            else:
                ws = [w for w, v in zip(ws_raw, vs_raw) if v > 0]
                vs = [v for v in vs_raw if v > 0]
                total_w = sum(ws)
                total_v = sum(vs)
        else:
            ws = [w for w, v in zip(ws_raw, vs_raw) if w <= W and v > 0]
            vs = [v for w, v in zip(ws_raw, vs_raw) if w <= W and v > 0]
            total_w = sum(ws)
            total_v = sum(vs)
        append_out(str(solve_case(ws, vs, W, total_w, total_v)))
    return '\n'.join(out) + '\n'


def main():
    in_dir = os.environ.get('MAKEFUN_INPUT_DIR', '/input')
    out_dir = os.environ.get('MAKEFUN_OUTPUT_DIR', '/output')
    if os.path.isdir(in_dir):
        names = [n for n in os.listdir(in_dir) if n.endswith('.in')]
        if names:
            names.sort()
            name = names[0]
            with open(os.path.join(in_dir, name), 'rb') as f:
                data = f.read()
            result = solve_batch(data)
            os.makedirs(out_dir, exist_ok=True)
            with open(os.path.join(out_dir, name[:-3] + '.out'), 'w', encoding='ascii', newline='\n') as f:
                f.write(result)
            return
    data = sys.stdin.buffer.read()
    sys.stdout.write(solve_batch(data))


if __name__ == '__main__':
    main()
