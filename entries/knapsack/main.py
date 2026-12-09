import os
import sys
from array import array
from bisect import bisect_right

INF = 4_000_000_000_000_000_000
NEG = -4_000_000_000_000_000_000


def cap_dp_exact(ws, vs, W):
    # Exact-weight DP: dp[c] = best value with total weight exactly c.
    # Items sorted by weight ascending, so the reachable prefix (cumulative
    # weight) grows as slowly as possible and each update stays short.
    pairs = sorted(zip(ws, vs))
    dp = [NEG] * (W + 1)
    dp[0] = 0
    cum = 0
    for w, v in pairs:
        cum += w
        hi = W if cum > W else cum
        dp[w:hi + 1] = [y + v if y + v > x else x
                        for x, y in zip(dp[w:hi + 1], dp[:hi - w + 1])]
    return max(dp)


def swar_cap(ws, vs, W):
    # Same exact-weight DP, but the whole dp row is packed into one big
    # integer with one 64-bit lane per capacity. Values stay below 2^45
    # (at most 20000 items worth at most 10^9), so adding a broadcast
    # value never carries between lanes, and bit 63 of each lane works
    # as a guard bit for a lane-wise max. R marks reachable lanes with
    # an all-ones lane; unreachable lanes hold 0 and lose every max
    # against a reachable candidate (values are positive).
    pairs = sorted(zip(ws, vs))
    lanes = W + 1
    rep_bytes = b'\x01\x00\x00\x00\x00\x00\x00\x00' * lanes
    h_bytes = b'\x00\x00\x00\x00\x00\x00\x00\x80' * lanes
    wmask = (1 << (64 * lanes)) - 1
    full = (1 << 64) - 1
    X = 0
    R = full
    cum = 0
    for w, v in pairs:
        cum += w
        hi = W if cum > W else cum
        nb = (hi + 1) << 3
        rep = int.from_bytes(rep_bytes[:nb], 'little')
        h = int.from_bytes(h_bytes[:nb], 'little')
        sh = w << 6
        Rs = (R << sh) & wmask
        B = ((X << sh) + v * rep) & Rs
        t = (X + h - B) & h
        mask = (t >> 63) * full
        X = (X & mask) | (B & ~mask)
        R |= Rs
    arr = array('Q')
    arr.frombytes(X.to_bytes(lanes << 3, 'little'))
    return max(arr)


def val_dp_sorted(pairs_v, W, V):
    # Exact-value DP over items sorted by value ascending; the reachable
    # prefix (cumulative value) bounds each update.
    dp = [INF] * (V + 1)
    dp[0] = 0
    cum = 0
    for v, w in pairs_v:
        cum += v
        hi = V if cum > V else cum
        dp[v:hi + 1] = [y + w if y + w < x else x
                        for x, y in zip(dp[v:hi + 1], dp[:hi - v + 1])]
    for v in range(V, -1, -1):
        if dp[v] <= W:
            return v
    return 0


def val_dp_grouped(ws, vs, W, V):
    groups = {}
    for w, v in zip(ws, vs):
        g = groups.get(v)
        if g is None:
            groups[v] = [w]
        else:
            g.append(w)
    dp = [INF] * (V + 1)
    dp[0] = 0
    for v, g in groups.items():
        g.sort()
        pref = [0] * (len(g) + 1)
        s = 0
        for i, w in enumerate(g, 1):
            s += w
            pref[i] = s
        k = len(g)
        ndp = [INF] * (V + 1)
        for r in range(v):
            M = (V - r) // v
            if M < 0:
                continue
            stack = [(0, M, 0, M)]
            while stack:
                mlo, mhi, slo, shi = stack.pop()
                if mlo > mhi:
                    continue
                mid = (mlo + mhi) // 2
                s_min = slo if slo > mid - k else mid - k
                if s_min < 0:
                    s_min = 0
                s_max = shi if shi < mid else mid
                best = INF
                bests = s_min
                base = r
                for sidx in range(s_min, s_max + 1):
                    val = dp[base + sidx * v] + pref[mid - sidx]
                    if val < best:
                        best = val
                        bests = sidx
                ndp[base + mid * v] = best
                stack.append((mlo, mid - 1, slo, bests))
                stack.append((mid + 1, mhi, bests, shi))
        dp = ndp
    for v in range(V, -1, -1):
        if dp[v] <= W:
            return v
    return 0


def frontier_lists(pairs, W, rem_budget, fcap):
    # Pareto frontier of (weight, value) pairs, weight ascending and
    # value strictly ascending. pairs must be sorted by weight
    # descending: big items first keeps the frontier small for most of
    # the run. Each step merges the frontier with its shifted copy:
    # both are sorted runs, so list.sort merges them in C, and one
    # pass drops dominated points. Returns (fw, fv), or None when the
    # projected remaining work (frontier size extrapolated from the
    # recent growth slope) exceeds rem_budget, so a fallback method
    # can take over while the sunk work is still small.
    fw = [0]
    fv = [0]
    n = len(pairs)
    check_every = 8 if n >= 16 else 4
    last_f = 1
    last_k = 0
    for k, (wi, vi) in enumerate(pairs, 1):
        lim = W - wi
        combined = [(w + wi, v + vi) for w, v in zip(fw, fv) if w <= lim]
        combined.extend(zip(fw, fv))
        combined.sort()
        nw = []
        nv = []
        nwa = nw.append
        nva = nv.append
        best = -1
        last_w = -1
        for w, v in combined:
            if v > best:
                if w == last_w:
                    nv[-1] = v
                else:
                    nwa(w)
                    nva(v)
                    last_w = w
                best = v
        if len(nw) > fcap:
            return None
        fw = nw
        fv = nv
        if k % check_every == 0 and k < n:
            F = len(fw)
            slope = (F - last_f) / (k - last_k)
            last_f = F
            last_k = k
            rem = n - k
            if slope <= 0:
                proj_rem = F * rem
            elif F + slope * rem / 2 <= fcap:
                # Growth slope decays to zero as the frontier saturates:
                # F(t) = F + slope*t - slope*t^2/(2*rem), whose integral
                # over the remaining items is F*rem + slope*rem^2/3.
                proj_rem = F * rem + slope * rem * rem / 3
            else:
                t_hit = int((fcap - F) / slope) if F < fcap else 0
                proj_rem = (F * t_hit + slope * t_hit * t_hit / 3
                            + fcap * (rem - t_hit))
            if proj_rem > rem_budget:
                return None
    return fw, fv


def mitm(ws, vs, W):
    n = len(ws)
    n1 = n // 2
    # Second half: enumerate, prune to nondominated (weight asc, value asc).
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
    # First half: enumerate and combine.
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
    # frontier incrementally instead of enumerating every subset.
    # Halves are interleaved from the weight-descending order so both
    # mix large and small items. Returns None if a half's frontier
    # grows past its budget (classic mitm then takes over).
    pairs = sorted(zip(ws, vs), reverse=True)
    h1 = pairs[0::2]
    h2 = pairs[1::2]
    sub = 1 << len(h1)
    fcap = sub
    if W + 1 < fcap:
        fcap = W + 1
    rem_budget = int(sub * 1.2) + 1000
    fr2 = frontier_lists(h2, W, rem_budget, fcap)
    if fr2 is None:
        return None
    fr1 = frontier_lists(h1, W, rem_budget, fcap)
    if fr1 is None:
        return None
    pw, pv = fr2
    fw, fv = fr1
    ans = 0
    j = -1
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
    groups = {}
    for w, v in zip(ws, vs):
        g = groups.get(w)
        if g is None:
            groups[w] = [v]
        else:
            g.append(v)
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
    cap_cells = n * W
    val_cells = n * total_v
    if n <= 34:
        sub = 1 << ((n + 1) // 2)
        if n >= 22:
            if sub * 32 <= cap_cells and sub * 32 <= val_cells:
                r = mitm_frontier(ws, vs, W)
                return r if r is not None else mitm(ws, vs, W)
        elif sub * 6 <= cap_cells and sub * 6 <= val_cells:
            return mitm(ws, vs, W)
    if cap_cells <= val_cells:
        if n >= 100 and W <= 100000:
            ws, vs = compress_by_weight(ws, vs, W)
            n = len(ws)
            cap_cells = n * W
        if cap_cells >= 30000:
            pairs = sorted(zip(ws, vs), reverse=True)
            rem_budget = int(cap_cells * 0.12) + 1000
            fr = frontier_lists(pairs, W, rem_budget, W + 1)
            if fr is not None:
                return fr[1][-1]
            if W <= 2000000:
                return swar_cap(ws, vs, W)
        return cap_dp_exact(ws, vs, W)
    pairs_v = sorted(zip(vs, ws))
    cum = 0
    work_lc = 0
    for v, w in pairs_v:
        cum += v
        work_lc += cum if cum < total_v else total_v
    best_cells = work_lc
    use_grouped = False
    if n <= 2000:
        distinct = len(set(vs))
        if distinct <= 64:
            grouped_cells = distinct * total_v * 32
            if grouped_cells < work_lc:
                use_grouped = True
                best_cells = grouped_cells
    if best_cells >= 30000:
        pairs = sorted(zip(ws, vs), reverse=True)
        rem_budget = int(best_cells * 0.12) + 1000
        fr = frontier_lists(pairs, W, rem_budget, total_v + 1)
        if fr is not None:
            return fr[1][-1]
    if use_grouped:
        return val_dp_grouped(ws, vs, W, total_v)
    return val_dp_sorted(pairs_v, W, total_v)


def solve_batch(data):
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
        if ws_raw and max(ws_raw) <= W and min(vs_raw) > 0:
            ws = ws_raw
            vs = vs_raw
            total_w = sum(ws)
            total_v = sum(vs)
        elif not ws_raw:
            ws = []
            vs = []
            total_w = 0
            total_v = 0
        else:
            pairs = [(w, v) for w, v in zip(ws_raw, vs_raw)
                     if w <= W and v > 0]
            if pairs:
                ws = [w for w, v in pairs]
                vs = [v for w, v in pairs]
                total_w = sum(ws)
                total_v = sum(vs)
            else:
                ws = []
                vs = []
                total_w = 0
                total_v = 0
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
