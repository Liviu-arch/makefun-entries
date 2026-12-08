import os
import sys
from bisect import bisect_right

INF = 4_000_000_000_000_000_000


def cap_dp(ws, vs, W):
    dp = [0] * (W + 1)
    for w, v in zip(ws, vs):
        dp[w:] = [y + v if y + v > x else x for x, y in zip(dp[w:], dp)]
    return dp[W]


def val_dp(ws, vs, W, V):
    dp = [INF] * (V + 1)
    dp[0] = 0
    for w, v in zip(ws, vs):
        dp[v:] = [y + w if y + w < x else x for x, y in zip(dp[v:], dp)]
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


def frontier(ws, vs, W, cap, budget):
    fw = [0]
    fv = [0]
    work = 0
    done = 0
    for wi, vi in zip(ws, vs):
        work += len(fw)
        if work > budget:
            return None
        done += 1
        if done == 12:
            if len(fw) > 600:
                return None
            proj_f = len(fw) * len(ws) // 12
            if proj_f > W + 1:
                proj_f = W + 1
            if len(ws) * proj_f // 2 > budget * 2:
                return None
        lim = W - wi
        sh = [(w + wi, v + vi) for w, v in zip(fw, fv) if w <= lim]
        if not sh:
            continue
        nw = []
        nv = []
        i = 0
        j = 0
        lf = len(fw)
        ls = len(sh)
        best = -1
        while i < lf and j < ls:
            if fw[i] < sh[j][0]:
                w = fw[i]
                v = fv[i]
                i += 1
            elif fw[i] > sh[j][0]:
                w, v = sh[j]
                j += 1
            else:
                w = fw[i]
                v = fv[i] if fv[i] >= sh[j][1] else sh[j][1]
                i += 1
                j += 1
            if v > best:
                nw.append(w)
                nv.append(v)
                best = v
        while i < lf:
            if fv[i] > best:
                nw.append(fw[i])
                nv.append(fv[i])
                best = fv[i]
            i += 1
        while j < ls:
            w, v = sh[j]
            if v > best:
                nw.append(w)
                nv.append(v)
                best = v
            j += 1
        if len(nw) > cap:
            return None
        fw = nw
        fv = nv
    return fv[-1]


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
    weff = W if W < total_w else total_w
    cap_cells = n * weff
    val_cells = n * total_v
    if n <= 34:
        mitm_cost = (1 << ((n + 1) // 2)) * 6
        if mitm_cost <= cap_cells and mitm_cost <= val_cells:
            return mitm(ws, vs, W)
    if cap_cells <= val_cells:
        if n >= 100 and W <= 100000:
            ws, vs = compress_by_weight(ws, vs, W)
            n = len(ws)
            cap_cells = n * weff
        if cap_cells > 250000 and n <= 800:
            r = frontier(ws, vs, W, 4000, int(cap_cells * 0.06) + 10000)
            if r is not None:
                return r
        return cap_dp(ws, vs, weff)
    if n <= 2000 and len(set(vs)) <= 64:
        return val_dp_grouped(ws, vs, W, total_v)
    if val_cells > 250000 and n <= 800:
        r = frontier(ws, vs, W, 4000, int(val_cells * 0.06) + 10000)
        if r is not None:
            return r
    return val_dp(ws, vs, W, total_v)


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
        ws = []
        vs = []
        wa = ws.append
        va = vs.append
        total_w = 0
        total_v = 0
        end = idx + 2 * N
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
