# SPDX-License-Identifier: Apache-2.0
"""
Wood calculations worked out another way, for wood-verification.test.ts.
None of this is needed to build, run or test MutinyBIM.

  python3 outside_checks.py > outside-checks.json
  (PyNiteFEA 3.4.0, MIT; numpy and scipy, BSD)

- frames: Pynite, someone else's program, on trusses and a rafter pair.
- yields: a dowel in wood by limit analysis. A linear program finds the most
  load that balances, with the wood at or under its bearing strength and the
  dowel at or under its plastic moment. No yield mode is named and no NDS
  equation is used, so it checks all of them at once.
- rows: a row of bolts as springs between two elastic bars, solved as a system
  of equations. The bolt that takes most gives the group action factor.
"""
import json
import math
from importlib.metadata import version

import numpy as np
from scipy.optimize import linprog
from scipy.sparse import lil_matrix


def frame(nodes, bars, supports, loads):
    """bars: id, from, to, EA, EI, piece. Bars of one piece run on through a joint; every other end is a pin."""
    from Pynite import FEModel3D
    m = FEModel3D()
    m.add_material("m", 1, 1, 0.3, 0)
    for n, (x, y) in nodes.items():
        m.add_node(n, x, y, 0)
        hx, hy = supports.get(n, (False, False))
        # A joint where every bar is pinned would spin by itself, so it is held against turning.
        runs = [b for b in bars if n in (b[1], b[2]) and b[5] and sum(1 for o in bars if n in (o[1], o[2]) and o[5] == b[5]) > 1]
        m.def_support(n, hx, hy, True, True, True, not runs)
    for bar, a, b, ea, ei, piece in bars:
        m.add_section(bar, ea, 1, ei, 1)
        m.add_member(bar, a, b, "m", bar)
        run = [bool(piece) and sum(1 for o in bars if n in (o[1], o[2]) and o[5] == piece) > 1 for n in (a, b)]
        m.def_releases(bar, Rzi=not run[0], Rzj=not run[1])
    for w in loads:
        if w[0] == "node":
            m.add_node_load(w[1], "FX", w[2])
            m.add_node_load(w[1], "FY", w[3])
        else:  # down, per inch of plan
            _, bar, p1, p2 = w
            _, a, b, *_ = next(x for x in bars if x[0] == bar)
            (xa, ya), (xb, yb) = nodes[a], nodes[b]
            c = abs(xb - xa) / math.hypot(xb - xa, yb - ya)
            m.add_member_dist_load(bar, "FY", -p1 * c, -p2 * c)
    m.analyze(check_statics=False)
    k = "Combo 1"
    out = {}
    for bar, a, b, *_ in bars:
        q = m.members[bar]
        length = q.L()
        out[bar] = [dict(at=t, n=-float(q.axial(t * length, k)), m=abs(float(q.moment("Mz", t * length, k)))) for t in (0.001, 0.25, 0.5, 0.75, 0.999)]
    return dict(nodes=nodes, bars=bars, supports=supports, loads=loads,
                reactions={n: [float(m.nodes[n].RxnFX[k]), float(m.nodes[n].RxnFY[k])] for n in supports}, forces=out,
                moves={n: [float(m.nodes[n].DX[k]), float(m.nodes[n].DY[k])] for n in nodes if n not in supports})


def frames():
    e = 1.5e6
    ea24, ei24, ea26, ei26 = e * 5.25, e * 5.36, e * 8.25, e * 20.8
    fink = frame(
        {"L": (0, 0), "A": (96, 0), "B": (192, 0), "R": (288, 0), "P": (72, 36), "T": (144, 72), "Q": (216, 36)},
        [("t1", "L", "P", ea26, ei26, "left"), ("t2", "P", "T", ea26, ei26, "left"), ("t3", "T", "Q", ea26, ei26, "right"), ("t4", "Q", "R", ea26, ei26, "right"),
         ("b1", "L", "A", ea24, ei24, "bottom"), ("b2", "A", "B", ea24, ei24, "bottom"), ("b3", "B", "R", ea24, ei24, "bottom"),
         ("w1", "P", "A", ea24, ei24, None), ("w2", "A", "T", ea24, ei24, None), ("w3", "T", "B", ea24, ei24, None), ("w4", "B", "Q", ea24, ei24, None)],
        {"L": (True, True), "R": (False, True)},
        [("plan", "t1", 6.7, 6.7), ("plan", "t2", 6.7, 6.7), ("plan", "t3", 2, 9), ("plan", "t4", 9, 12), ("plan", "b1", 1.7, 1.7), ("plan", "b2", 1.7, 1.7), ("plan", "b3", 1.7, 1.7), ("node", "T", 150, 0)])
    pair = frame(
        {"L": (0, 0), "R": (288, 0), "C": (48, 24), "D": (240, 24), "T": (144, 72)},
        [("r1", "L", "C", ea26, ei26, "left"), ("r2", "C", "T", ea26, ei26, "left"), ("r3", "T", "D", ea26, ei26, "right"), ("r4", "D", "R", ea26, ei26, "right"), ("tie", "C", "D", ea24, ei24, None)],
        {"L": (True, True), "R": (False, True)},
        [("plan", "r1", 5, 5), ("plan", "r2", 5, 5), ("plan", "r3", 2, 2), ("plan", "r4", 2, 2)])
    return dict(version=version("PyNiteFEA"), fink=fink, raisedTie=pair)


def limit_load(d, fyb, lm, ls, fem, fes, double, slices=400):
    """The most a dowel carries across its shear planes, before any reduction term."""
    parts = ([(ls, fes, -1), (lm, fem, 1), (ls, fes, -1)] if double else [(ls, fes, -1), (lm, fem, 1)])
    cells = []
    x = 0.0
    for length, fe, side in parts:
        n = max(60, round(slices * length / sum(p[0] for p in parts)))
        for k in range(n):
            cells.append((x + (k + 0.5) * length / n, length / n, fe * d, side))
        x += length
    n = len(cells)
    first = sum(1 for c in cells if c[3] == -1) // (2 if double else 1)
    mp = fyb * d ** 3 / 6
    # Unknowns: the push of the wood on each slice, and Z. The side members pull one way and the main member the other.
    eq = [[*(1 if k < first else 0 for k in range(n)), 1.0], [*(1 if first <= k < (n - first if double else n) else 0 for k in range(n)), -2.0 if double else -1.0],
          [*(c[0] for c in cells), 0.0]]
    if double:
        eq.append([*(1 if k >= n - first else 0 for k in range(n)), 1.0])
    # Moment in the dowel at the end of each slice: everything to its left.
    ends = [c[0] + c[1] / 2 for c in cells]
    a = lil_matrix((2 * n, n + 1))
    for r, e in enumerate(ends):
        for k in range(r + 1):
            a[r, k] = e - cells[k][0]
            a[n + r, k] = -(e - cells[k][0])
    r = linprog([0.0] * n + [-1.0], A_ub=a.tocsr(), b_ub=[mp] * (2 * n), A_eq=np.array(eq), b_eq=[0.0] * len(eq), bounds=[(-c[2] * c[1], c[2] * c[1]) for c in cells] + [(0, None)], method="highs")
    if not r.success:
        raise RuntimeError(r.message)
    return r.x[-1] * (2 if double else 1)


def yields():
    cases = [
        # d, Fyb, main, side, Fem, Fes, double. Synthetic members and strengths, chosen so that every mode governs somewhere.
        (0.5, 45000, 1.5, 1.5, 5600, 5600, False), (0.5, 45000, 3.5, 1.5, 5600, 5600, False), (0.75, 45000, 5.5, 1.5, 2800, 5600, False), (0.5, 45000, 1.5, 3.5, 5600, 5600, False),
        (0.75, 45000, 1.5, 5.5, 2600, 5600, False), (0.625, 45000, 5.5, 3.5, 5600, 5600, False), (1, 45000, 1.5, 0.25, 5600, 87000, False), (0.148, 90000, 1.5, 1.5, 4650, 4650, False), (0.131, 100000, 2.0, 0.469, 4650, 4650, False),
        (1, 45000, 5.5, 0.75, 2600, 2600, False), (1, 45000, 0.75, 5.5, 2600, 2600, False), (1, 45000, 1.5, 2, 5600, 5600, False),
        (0.5, 45000, 1.5, 1.5, 5600, 5600, True), (0.75, 45000, 5.5, 1.5, 5600, 5600, True), (0.5, 45000, 5.5, 3.5, 5600, 5600, True), (1, 45000, 5.5, 0.75, 5600, 2600, True), (0.75, 45000, 3.5, 0.25, 2800, 87000, True),
    ]
    return [dict(diameterIn=d, fybPsi=f, mainBearingIn=lm, sideBearingIn=ls, femPsi=fem, fesPsi=fes, shear="double" if two else "single", limitLb=limit_load(d, f, lm, ls, fem, fes, two)) for d, f, lm, ls, fem, fes, two in cases]


def row(n, spacing, main, side, gamma):
    """Two bars joined by n springs; the load goes in at one end of one and out at the far end of the other."""
    k = np.zeros((2 * n, 2 * n))
    f = np.zeros(2 * n)

    def spring(i, j, s):
        k[i, i] += s
        k[j, j] += s
        k[i, j] -= s
        k[j, i] -= s
    for i in range(n - 1):
        spring(i, i + 1, main / spacing)
        spring(n + i, n + i + 1, side / spacing)
    for i in range(n):
        spring(i, n + i, gamma)
    f[0], f[2 * n - 1] = 1, -1
    keep = list(range(1, 2 * n))
    u = np.zeros(2 * n)
    u[keep] = np.linalg.solve(k[np.ix_(keep, keep)], f[keep])
    each = np.abs(gamma * (u[:n] - u[n:]))
    return float(each.sum() / (n * each.max()))


def rows():
    out = []
    for n, s, d, main, side, metal in [(4, 4, 0.75, 2e7, 1.2e7, False), (8, 4, 0.75, 2.6e7, 1.3e7, False), (6, 3, 0.5, 1.2e7, 1.2e7, False), (10, 4, 1, 5e7, 2e7, False), (5, 4, 0.75, 2e7, 4e7, True), (3, 2.5, 0.625, 8e6, 1.5e7, False), (2, 6, 1, 1.5e7, 9e6, False)]:
        gamma = (270000 if metal else 180000) * d ** 1.5
        out.append(dict(n=n, spacingIn=s, diameterIn=d, mainStiffness=main, sideStiffness=side, metalSide=metal, factor=row(n, s, main, side, gamma)))
    return out


if __name__ == "__main__":
    print(json.dumps(dict(pynite=frames(), yields=yields(), rows=rows()), indent=1, default=float))
