"""Maze distance solver for the 64-Maze Blitz bounty.

Each maze asks for the minimum number of 4-directional steps from S to
E, or -1 when E cannot be reached. Two engines share the work:

* a level-synchronous BFS over a bigint bitboard, expanding the whole
  frontier with four shifts per level;
* a per-cell BFS over a padded bytearray, which wins whenever the
  frontier stays narrow (corridors), because bigint shifts then pay
  for the full board width at every level.

The bitboard engine estimates its remaining cost at power-of-two
levels and hands over to the per-cell engine when the estimate says
restarting per-cell is cheaper. Both engines open with a bounded
probe from the target side so a target sealed in a tiny pocket is
answered -1 without walking the entire start component.
"""

import os
import sys

# Byte translation turning maze rows into binary digit strings:
# open cells ('.', 'S', 'E') become '1', everything else '0'.
_BIN = bytes(49 if b in b".SE" else 48 for b in range(256))
_WALL = 35  # ord('#')


def assemble_board(rows, nrows, ncols):
    """Pack the maze into one padded bigint plus endpoint data.

    Every row is stored as a segment of width ncols + 2 bits with a
    zero guard bit on each side, which keeps left/right shifts from
    leaking into the neighbouring row. Segments are concatenated and
    parsed with a single int(..., 2) call. Within a segment the
    columns run in reverse so that bit order matches row order.

    Returns (bits, s_bit, e_bit, s_row, s_col, e_row, e_col).
    """
    width = ncols + 2
    blob = b"".join(rows)
    s_row, s_col = divmod(blob.find(b"S"), ncols)
    e_row, e_col = divmod(blob.find(b"E"), ncols)
    s_bit = s_row * width + 1 + (ncols - 1 - s_col)
    e_bit = e_row * width + 1 + (ncols - 1 - e_col)
    parts = []
    for row in reversed(rows):
        parts.append(b"0" + row.translate(_BIN) + b"0")
    bits = int(b"".join(parts), 2)
    return bits, s_bit, e_bit, s_row, s_col, e_row, e_col


def _e_pocket_probe(board, start_idx, end_idx, width, budget):
    """Bounded BFS outward from E over the padded bytearray.

    Explores at most ``budget`` cells. Returns the exact distance if
    the probe reaches S, -1 if the probe frontier dies out (E is
    sealed in a pocket smaller than the budget), or None when the
    budget is exhausted with the frontier still alive. On the None
    path every probe mark is restored so the caller can run its own
    search on a clean board.
    """
    board[end_idx] = _WALL
    marked = [end_idx]
    layer = [end_idx]
    depth = 0
    while layer:
        depth += 1
        following = []
        for cell in layer:
            for nb in (cell - 1, cell + 1, cell - width, cell + width):
                if board[nb] != _WALL:
                    if nb == start_idx:
                        return depth
                    board[nb] = _WALL
                    marked.append(nb)
                    following.append(nb)
        layer = following
        if len(marked) > budget:
            break
    if not layer:
        return -1
    for idx in marked:
        board[idx] = 46
    return None


def cell_engine(rows, nrows, ncols, s_row, s_col, e_row, e_col):
    """Shortest path by BFS over individual cells of a padded grid.

    The grid is a bytearray framed by walls; visited cells are
    overwritten with '#' so a single byte comparison per neighbour
    rejects both walls and already-seen cells.

    Mazes larger than 256 cells first run the E-pocket probe. The
    main search then alternates between two modes: while the
    frontier holds exactly one cell it walks the corridor directly
    (no per-level list churn), handing back to ordinary level BFS
    at the first branching cell; wider frontiers use level BFS.
    Distances stay exact in both modes.
    """
    width = ncols + 2
    board = bytearray(b"#" * (width * (nrows + 2)))
    for r, row in enumerate(rows):
        base = (r + 1) * width + 1
        board[base:base + ncols] = row
    start_idx = (s_row + 1) * width + 1 + s_col
    end_idx = (e_row + 1) * width + 1 + e_col
    if start_idx == end_idx:
        return 0
    total = nrows * ncols
    if total > 256:
        budget = min(64, max(24, total // 48))
        verdict = _e_pocket_probe(board, start_idx, end_idx, width, budget)
        if verdict is not None:
            return verdict
    board[start_idx] = _WALL
    layer = [start_idx]
    depth = 0
    while layer:
        if len(layer) == 1:
            cell = layer[0]
            while True:
                opts = []
                for nb in (cell - 1, cell + 1, cell - width, cell + width):
                    if board[nb] != _WALL:
                        if nb == end_idx:
                            return depth + 1
                        opts.append(nb)
                if not opts:
                    return -1
                depth += 1
                if len(opts) == 1:
                    board[opts[0]] = _WALL
                    cell = opts[0]
                else:
                    for x in opts:
                        board[x] = _WALL
                    layer = opts
                    break
            continue
        depth += 1
        next_layer = []
        for cell in layer:
            nb = cell - 1
            if board[nb] != _WALL:
                if nb == end_idx:
                    return depth
                board[nb] = _WALL
                next_layer.append(nb)
            nb = cell + 1
            if board[nb] != _WALL:
                if nb == end_idx:
                    return depth
                board[nb] = _WALL
                next_layer.append(nb)
            nb = cell - width
            if board[nb] != _WALL:
                if nb == end_idx:
                    return depth
                board[nb] = _WALL
                next_layer.append(nb)
            nb = cell + width
            if board[nb] != _WALL:
                if nb == end_idx:
                    return depth
                board[nb] = _WALL
                next_layer.append(nb)
        layer = next_layer
    return -1


def bit_engine(bits, s_bit, e_bit, width, open_total, digits, sparse_junctions):
    """Shortest path by level-synchronous BFS on the bigint bitboard.

    One level is four shifts of the frontier integer ANDed with the
    still-open cells; visited cells leave the open set by XOR, which
    is exact because the frontier is always a subset of it.

    The search starts from the endpoint with the smaller bit index
    (higher on the board) so frontier integers grow from few digits
    instead of spanning the board from the first level. Before that,
    a probe from the target endpoint (at most 20 levels / 192 cells)
    answers sealed-pocket targets with -1 and returns the exact
    distance when it reaches the start.

    Returning None asks the caller to restart with the per-cell
    engine. The hand-over test runs at levels 16, 32, 64, ...: the
    remaining bitboard work is estimated as remaining_cells /
    effective_width further levels at roughly digits * 0.007 us
    each, against roughly 0.20 us per open cell for a per-cell
    restart, with a 25% safety margin. Effective width is the
    larger of the current frontier width and the mean width so far.
    A hand-over additionally needs few junction cells (open cells
    with 3+ open neighbours), unless the search is still in a pure
    corridor phase (width <= 3 and at most 2 cells seen per level),
    where restarting is cheap whatever lies ahead.
    """
    if s_bit == e_bit:
        return 0
    if s_bit < e_bit:
        origin, goal = s_bit, e_bit
    else:
        origin, goal = e_bit, s_bit
    origin_mark = 1 << origin
    goal_mark = 1 << goal
    front = goal_mark
    free = bits ^ front
    seen = 1
    depth = 0
    while depth < 20 and seen <= 192:
        front = (
            (front << 1) | (front >> 1) | (front << width) | (front >> width)
        ) & free
        depth += 1
        if front & origin_mark:
            return depth
        if not front:
            return -1
        seen += front.bit_count()
        free ^= front
    front = origin_mark
    free = bits ^ front
    depth = 0
    while True:
        front = (
            (front << 1) | (front >> 1) | (front << width) | (front >> width)
        ) & free
        depth += 1
        if front & goal_mark:
            return depth
        if not front:
            return -1
        free ^= front
        if depth >= 16 and not (depth & (depth - 1)):
            w = front.bit_count()
            if w <= 12 and (depth >= 32 or w <= 3):
                left = free.bit_count()
                done = open_total - left
                w_eff = done // depth
                if w > w_eff:
                    w_eff = w
                if left * digits * 7 > open_total * w_eff * 250:
                    if sparse_junctions or (w <= 3 and done <= 2 * depth):
                        return None


def solve_maze(rows, nrows, ncols):
    """Route one maze to the right engine and return its distance.

    Mazes of at most 256 cells are routed by wall density: dense,
    corridor-like ones go straight to the per-cell engine (skipping
    the mask build), open ones use the bitboard, whose small
    integers beat per-cell overhead at that size.

    Larger mazes build the bitboard, count junction cells with a
    few bigint operations for the hand-over guard, then run the
    bitboard engine, falling back to per-cell BFS when the cost
    model requests it.
    """
    if nrows * ncols <= 256:
        blob = b"".join(rows)
        s_row, s_col = divmod(blob.find(b"S"), ncols)
        e_row, e_col = divmod(blob.find(b"E"), ncols)
        if blob.count(_WALL) * 20 >= nrows * ncols * 9:
            return cell_engine(rows, nrows, ncols, s_row, s_col, e_row, e_col)
        bits, s_bit, e_bit, s_row, s_col, e_row, e_col = assemble_board(
            rows, nrows, ncols
        )
        answer = bit_engine(
            bits, s_bit, e_bit, ncols + 2, bits.bit_count(),
            (nrows * (ncols + 2)) // 30 + 2, True,
        )
        if answer is None:
            return cell_engine(rows, nrows, ncols, s_row, s_col, e_row, e_col)
        return answer
    bits, s_bit, e_bit, s_row, s_col, e_row, e_col = assemble_board(
        rows, nrows, ncols
    )
    width = ncols + 2
    open_total = bits.bit_count()
    up = (bits >> width) & bits
    down = (bits << width) & bits
    left = (bits >> 1) & bits
    right = (bits << 1) & bits
    junctions = ((up & down & (left | right)) | (left & right & (up | down))).bit_count()
    sparse_junctions = junctions * 5 < open_total
    answer = bit_engine(
        bits, s_bit, e_bit, width, open_total,
        (nrows * width) // 30 + 2, sparse_junctions,
    )
    if answer is None:
        return cell_engine(rows, nrows, ncols, s_row, s_col, e_row, e_col)
    return answer


def run_batch(data):
    """Solve every maze in one input payload, one answer per line."""
    tokens = data.split()
    if not tokens:
        return ""
    count = int(tokens[0])
    answers = []
    cursor = 1
    for _ in range(count):
        nrows = int(tokens[cursor])
        ncols = int(tokens[cursor + 1])
        cursor += 2
        rows = tokens[cursor:cursor + nrows]
        cursor += nrows
        answers.append(str(solve_maze(rows, nrows, ncols)))
    return "\n".join(answers) + "\n"


def main():
    in_dir = os.environ.get("MAKEFUN_INPUT_DIR", "/input")
    out_dir = os.environ.get("MAKEFUN_OUTPUT_DIR", "/output")
    if os.path.isdir(in_dir):
        os.makedirs(out_dir, exist_ok=True)
        for name in sorted(os.listdir(in_dir)):
            if name.endswith(".in"):
                with open(os.path.join(in_dir, name), "rb") as fh:
                    data = fh.read()
                out_name = name[:-3] + ".out"
                with open(os.path.join(out_dir, out_name), "w") as fh:
                    fh.write(run_batch(data))
    else:
        sys.stdout.write(run_batch(sys.stdin.buffer.read()))


if __name__ == "__main__":
    main()
