# SPDX-License-Identifier: Apache-2.0
"""
The Direct Strength Method's local step (AISI S100-16 E3.2, F3.2) and the
properties of a member with web holes (Appendix 2 Table 2.3.2-1), written apart
from the program. It uses independent.py for the section, buckling-catalog.json
for the local stress, and S100's equations. It never reads the program.

  python3 direct_strength.py buckling-catalog.json > direct-strength.json      (numpy; seconds)

Area and inertia are the rounded section's, shear center and warping constant
the square-cornered one's, as the trade's tables have them.
"""
import json
import sys
from math import inf, pi, sqrt

import numpy as np

from independent import corners_path, properties

E, G = 29500.0, 11300.0
SAMPLE = ("250S137-33", "362S162-43", "550S162-54", "600S162-33", "600S162-54", "600S162-97", "600S250-68", "800S200-54", "1000S162-54", "1200S250-97")
LENGTHS = (24, 60, 96, 160)
SPACING, END = 24, 12


def cut(p, gap):
    """The same line with a node at each edge of the gap in the web, and which pieces are steel."""
    web = [i for i in range(len(p)) if abs(p[i, 0]) < 1e-9]
    a, b = web[0], web[-1]
    line = np.r_[p[:a + 1], [[0, gap / 2], [0, -gap / 2]], p[b:]]
    solid = np.ones(len(line) - 1, bool)
    solid[a + 1] = False
    return line, solid


def pieces(p, solid, t):
    """Area, centroid from the web, inertias, J, shear center from the web and warping constant, piece by piece."""
    a, b = p[:-1], p[1:]
    ds = np.linalg.norm(b - a, axis=1)
    dA = ds * t * solid
    A = dA.sum()
    line = lambda f, g: (dA * (2 * f[:-1] * g[:-1] + 2 * f[1:] * g[1:] + f[:-1] * g[1:] + f[1:] * g[:-1]) / 6).sum()
    one = np.ones(len(p))
    x, y = p[:, 0], p[:, 1]
    cx = line(x, one) / A
    Ix, Iy = line(y, y), line(x - cx, x - cx)
    sweep = lambda x0: np.r_[0, np.cumsum((a[:, 0] - x0) * b[:, 1] - (b[:, 0] - x0) * a[:, 1])]
    w = sweep(0)
    w = w - line(w, one) / A
    e = line(w, y) / Ix
    q = sweep(e)
    q = q - line(q, one) / A
    if abs(line(q, y)) > 1e-6 * sqrt(line(q, q) * Ix):
        q = sweep(-e)
        q, e = q - line(q, one) / A, -e
    return dict(area=A, ix=Ix, iy=Iy, j=(ds * solid).sum() * t**3 / 3, centroid=cx, shear=e, cw=line(q, q))


def member(d, hole):
    depth, width, lip, t, r = d.values()
    fine, square = (corners_path(depth, width, lip, t, r, 400, 100, sharp) for sharp in (False, True))
    gap = hole[0] if hole else 0
    gross, net = [], []
    for out, g in ((gross, 0), (net, gap)):
        if g:
            a, b = (pieces(*cut(p, g), t) for p in (fine, square))
        else:
            a, b = (pieces(p, np.ones(len(p) - 1, bool), t) for p in (fine, square))
        out.append(dict(a, cw=b["cw"], xo=a["centroid"] - b["shear"]))
    return gross[0], net[0]


def works(d, hole, L, fy, fcrl_c, fcrl_b):
    g, n = member(d, hole)
    share = min(1, hole[1] / min(SPACING, 2 * END + hole[1])) if hole else 0
    mean = {k: g[k] + share * (n[k] - g[k]) for k in g}
    A, S = g["area"], g["ix"] / (d["webIn"] / 2)
    ro2 = mean["xo"]**2 + (mean["ix"] + mean["iy"]) / mean["area"]
    ex, ey = (pi**2 * E * mean[k] / (A * L**2) for k in ("ix", "iy"))
    turn = (G * mean["j"] + pi**2 * E * (n if hole else g)["cw"] / L**2) / (A * ro2)
    beta = 1 - mean["xo"]**2 / ro2
    column = min(ey, (ex + turn - sqrt((ex + turn)**2 - 4 * beta * ex * turn)) / (2 * beta))
    beam = sqrt(ro2 * ey * turn) * A / S
    c = sqrt(fy / column)
    pne = A * fy * (0.658**c**2 if c <= 1.5 else 0.877 / c**2)
    fn = beam if beam <= 0.56 * fy else fy if beam >= 2.78 * fy else 10 / 9 * fy * (1 - 10 * fy / (36 * beam))

    def local(whole, critical):
        lam = sqrt(whole / critical)
        return whole if lam <= 0.776 else (1 - 0.15 * lam**-0.8) * lam**-0.8 * whole

    return dict(fcreColumn=column, fcreBeam=beam, pnl=min(local(pne, A * fcrl_c), n["area"] * fy if hole else inf), mnl=min(local(S * fn, S * fcrl_b), n["ix"] / (d["webIn"] / 2) * fy if hole else inf))


if __name__ == "__main__":
    catalog = json.load(open(sys.argv[1]))["sections"]
    out = {}
    for name in SAMPLE:
        row = catalog[name]
        d, h = row["dimensions"], row["compression"]["hole"]
        check = properties(corners_path(*d.values(), 400, 100), d["thicknessIn"])
        g = member(d, None)[0]
        assert all(abs(g[k] / check[k] - 1) < 1e-9 for k in ("area", "ix", "iy", "j")), name
        hole = (h["depthIn"], h["lengthIn"])
        _, net = member(d, hole)
        out[name] = dict(net=net, strengths=[
            dict(hole=bool(o), lengthIn=L, fyKsi=fy, **works(d, o, L, fy, *(row[a]["hole"]["ksi"] if o else row[a]["ksi"] for a in ("compression", "bending"))))
            for o in (None, hole) for L in LENGTHS for fy in (33, 50)])
    print(json.dumps(dict(hole=dict(spacingIn=SPACING, endClearIn=END), sections=out), indent=1, default=float))
