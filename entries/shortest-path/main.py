import os
from heapq import heappush, heappop

INF = 1 << 62


def main():
    in_dir = os.environ.get("MAKEFUN_INPUT_DIR", "/input")
    out_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    names = os.listdir(in_dir)
    name = None
    for cand in names:
        if cand.endswith(".in"):
            name = cand
            break
    if name is None:
        name = names[0]
    stem = name[:-3] if name.endswith(".in") else os.path.splitext(name)[0]

    with open(os.path.join(in_dir, name), "rb") as fh:
        data = fh.read().split()
    if not data:
        return
    nums = list(map(int, data))
    n = nums[0]
    m = nums[1]
    q = nums[2]

    answers = [-1] * q

    # Group queries by source: source -> {target: [positions]}.
    # Repeated (s, t) pairs share one entry, so each distinct pair is
    # settled and answered once.
    by_source = {}
    base = 3 + 3 * m
    for i in range(q):
        s = nums[base + 2 * i]
        t = nums[base + 2 * i + 1]
        if s == t:
            answers[i] = 0
        else:
            d = by_source.get(s)
            if d is None:
                by_source[s] = {t: [i]}
            else:
                lst = d.get(t)
                if lst is None:
                    d[t] = [i]
                else:
                    lst.append(i)

    if m == 0 or not by_source:
        write_out(out_dir, stem, answers)
        return

    # Packed adjacency: one int per edge, (v << 44) | w; weights are at
    # most 10^12 < 2^44. Self-loops never help (w >= 0 and s == t is 0).
    adj = [[] for _ in range(n)]
    max_w = 0
    pos = 3
    for _ in range(m):
        u = nums[pos]
        v = nums[pos + 1]
        w = nums[pos + 2]
        pos += 3
        if u != v:
            adj[u].append((v << 44) | w)
            if w > max_w:
                max_w = w

    # For high-degree nodes only, drop parallel edges keeping the lightest.
    # Sorting packed ints orders by (v, w), so the first edge per v is the
    # minimum. Low-degree nodes skip this: there the sort costs more than
    # the relaxations it saves.
    for u in range(n):
        a = adj[u]
        if len(a) > 32:
            a.sort()
            out = []
            prev_v = -1
            for e in a:
                v = e >> 44
                if v != prev_v:
                    out.append(e)
                    prev_v = v
            adj[u] = out

    # Stamp arrays: dist[v] is valid for the current source only when
    # stamp[v] == cur, so switching sources costs O(1), not O(N).
    dist = [INF] * n
    stamp = [0] * n
    need = [0] * n
    cur = 0
    push = heappush
    pop = heappop
    mask = (1 << 44) - 1

    if max_w <= 128:
        # Dial's algorithm with buckets keyed by distance. With small
        # integer weights the number of distinct distances is far below
        # the number of heap pushes, so bucket appends beat heapq.
        settled = [0] * n
        for s, tmap in by_source.items():
            if not adj[s]:
                continue
            cur += 1
            for t in tmap:
                need[t] = cur
            remaining = len(tmap)
            stamp[s] = cur
            dist[s] = 0
            buckets = {0: [s]}
            heap = [0]
            done = False
            while heap and not done:
                d = pop(heap)
                b = buckets.pop(d, None)
                if not b:
                    continue
                for u in b:
                    if settled[u] == cur or dist[u] != d:
                        continue
                    settled[u] = cur
                    if need[u] == cur:
                        remaining -= 1
                        if remaining == 0:
                            done = True
                            break
                    for e in adj[u]:
                        nd = d + (e & mask)
                        v = e >> 44
                        if stamp[v] != cur:
                            stamp[v] = cur
                            dist[v] = nd
                            bb = buckets.get(nd)
                            if bb is None:
                                buckets[nd] = [v]
                                push(heap, nd)
                            else:
                                bb.append(v)
                        elif nd < dist[v]:
                            dist[v] = nd
                            bb = buckets.get(nd)
                            if bb is None:
                                buckets[nd] = [v]
                                push(heap, nd)
                            else:
                                bb.append(v)
            for t, idxs in tmap.items():
                if stamp[t] == cur:
                    a = dist[t]
                    for i in idxs:
                        answers[i] = a
    else:
        # Binary-heap Dijkstra per source, stopping as soon as every
        # distinct target of that source has settled.
        for s, tmap in by_source.items():
            if not adj[s]:
                continue
            cur += 1
            for t in tmap:
                need[t] = cur
            remaining = len(tmap)
            stamp[s] = cur
            dist[s] = 0
            heap = [(0, s)]
            while heap:
                d, u = pop(heap)
                if d != dist[u]:
                    continue
                if need[u] == cur:
                    remaining -= 1
                    if remaining == 0:
                        break
                for e in adj[u]:
                    nd = d + (e & mask)
                    v = e >> 44
                    if stamp[v] != cur:
                        stamp[v] = cur
                        dist[v] = nd
                        push(heap, (nd, v))
                    elif nd < dist[v]:
                        dist[v] = nd
                        push(heap, (nd, v))
            for t, idxs in tmap.items():
                if stamp[t] == cur:
                    a = dist[t]
                    for i in idxs:
                        answers[i] = a

    write_out(out_dir, stem, answers)


def write_out(out_dir, stem, answers):
    os.makedirs(out_dir, exist_ok=True)
    text = "\n".join(map(str, answers))
    if text:
        text += "\n"
    with open(os.path.join(out_dir, stem + ".out"), "w") as fh:
        fh.write(text)


if __name__ == "__main__":
    main()
