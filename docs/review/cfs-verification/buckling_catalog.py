# SPDX-License-Identifier: Apache-2.0
"""
Elastic local buckling of the common lipped C-sections, by finite strip, for the
Direct Strength Method (AISI S100-16 E3.2 and F3.2). It writes the table the
program reads. The program itself runs no solver.

  OMP_NUM_THREADS=1 python3 buckling_catalog.py > buckling-catalog.json         (numpy, scipy; under two minutes)
  python3 buckling_catalog.py --write buckling-catalog.json ../../../packages/bim-pack-structural/src/cfs/cfs-buckling-catalog.generated.ts

The sections are short_columns.py's: 225 in all. Each is worked out in uniform
compression and in strong-axis bending, plain and with the trade's usual web
hole (cfs-punchouts.ts, `standard`).

Stresses are on the gross section: the buckling load over the gross area, or the
buckling moment over the gross modulus.

- Plain: the first minimum of the signature curve. A local buckle's half wave is
  no longer than the larger of the web's depth and the flange's width
  (commentary C-2.2.1). Where the first minimum is past that the section has no
  local minimum of its own and `mixed` is true: the low point then has some
  distortional buckling in it, and is less than local buckling alone would be.
- With a hole (commentary C-2.2.6): the lower of the plain value and the section
  without the strip of web the hole takes, its folds held in place, in half
  waves no longer than the hole and under the same load or moment.
"""
import json
import sys
from datetime import date
from multiprocessing import Pool

import numpy as np
from scipy.linalg import LinAlgError, cholesky_banded

from independent import corners_path, properties, strip
from short_columns import DEPTHS, FLANGES, MILS

PER_FLAT, PER_BEND = 12, 4


def section(depth, width, lip, t, r, hole=0.0, per_flat=PER_FLAT, per_bend=PER_BEND):
    """Nodes of the middle line, the strips that carry steel, and the node at the middle of each bend."""
    p = corners_path(depth, width, lip, t, r, per_flat, per_bend)
    folds = [per_flat + per_bend // 2 + k * (per_flat + per_bend) for k in range(4)]
    solid = np.ones(len(p) - 1, bool)
    if hole:
        web = [i for i in range(len(p)) if abs(p[i, 0]) < 1e-9]
        first, last = web[0], web[-1]
        top = np.linspace(p[first, 1], hole / 2, per_flat + 1)
        line = np.r_[top, -top[::-1]]
        middle = np.c_[np.zeros(len(line)), line]
        extra = len(line) - (last - first + 1)
        p = np.r_[p[:first], middle, p[last + 1:]]
        solid = np.ones(len(p) - 1, bool)
        solid[first + per_flat] = False
        folds = folds[:2] + [f + extra for f in folds[2:]]
    return p, solid, folds


def matrices(p, solid, t, stress, length, held=()):
    """Stiffness and stress matrices of the whole section in upper banded form, `held` nodes kept in place."""
    n = len(p)
    K, S = np.zeros((8, 4 * n)), np.zeros((8, 4 * n))
    seen = {}
    rows, cols = np.triu_indices(8)
    for i in np.flatnonzero(solid):
        d = p[i + 1] - p[i]
        b = np.linalg.norm(d)
        c, s = d / b
        key = round(b, 9)
        if key not in seen:
            k, s0 = strip(b, t, 1, 0, length)
            seen[key] = k, s0, strip(b, t, 0, 1, length)[1]
        k, s0, s1 = seen[key]
        T = np.zeros((8, 8))
        for end in (0, 1):
            o, l, m = 4 * end, 2 * end, 4 + 2 * end
            T[l, o], T[l, o + 1], T[l + 1, o + 2] = c, s, 1
            T[m, o], T[m, o + 1], T[m + 1, o + 3] = -s, c, 1
        for out, a in ((K, k), (S, stress[i] * s0 + stress[i + 1] * s1)):
            out[7 + rows - cols, 4 * i + cols] += (T.T @ a @ T)[rows, cols]
    stiff = K[7].max()
    # A stiff spring holds a node, and one stands in for steel that isn't there.
    for node in held:
        K[7, [4 * node, 4 * node + 1]] += 1e6 * stiff
    return K, S


def factor(p, solid, t, stress, length, held=()):
    """The least multiple of `stress` that buckles it: the first at which the stiffness left is no longer positive definite."""
    K, S = matrices(p, solid, t, stress, length, held)

    def stands(f):
        try:
            cholesky_banded(K - f * S, check_finite=False)
            return True
        except LinAlgError:
            return False

    low, high = 0.0, 1.0
    while stands(high):
        low, high = high, 2 * high
    while high - low > 1e-7 * high:
        mid = (low + high) / 2
        low, high = (mid, high) if stands(mid) else (low, mid)
    return high


def close_in(f, a, b):
    """The least of f between two half waves that have one low point between them, and where."""
    g = (5**0.5 - 1) / 2
    x, y = b - g * (b - a), a + g * (b - a)
    fx, fy = f(x), f(y)
    while b - a > 1e-3 * a:
        if fx < fy:
            b, y, fy = y, x, fx
            x = b - g * (b - a)
            fx = f(x)
        else:
            a, x, fx = x, y, fy
            y = a + g * (b - a)
            fy = f(y)
    return min(fx, fy), float((a + b) / 2)


def first_low(f, start, step=1.12):
    """The first minimum of the curve, going up from a short half wave."""
    at, was = [start, start * step], [f(start), f(start * step)]
    while was[-1] < was[-2] or len(was) < 3 or was[-2] >= was[-3]:
        at.append(at[-1] * step)
        was.append(f(at[-1]))
    return close_in(f, at[-3], at[-1])


def least_up_to(f, low, high, points=16):
    """The least of f in half waves no longer than `high`."""
    L = np.geomspace(low, high, points)
    v = [f(x) for x in L]
    i = int(np.argmin(v))
    return (v[i], float(L[i])) if i in (0, points - 1) else close_in(f, L[i - 1], L[i + 1])


def local(depth, width, lip, t, r, action, hole=None, per_flat=PER_FLAT, per_bend=PER_BEND):
    """Local buckling stress on the gross section, ksi."""
    p, solid, folds = section(depth, width, lip, t, r, 0, per_flat, per_bend)
    stress = np.ones(len(p)) if action == "compression" else p[:, 1] / (depth / 2)
    value, half = first_low(lambda L: factor(p, solid, t, stress, L), 0.3 * min(depth, width))
    out = dict(ksi=value, halfWaveIn=half, mixed=half > max(depth, width))
    if hole:
        across, along = hole
        g = properties(corners_path(depth, width, lip, t, r, 2000, 500), t)
        q, some, held = section(depth, width, lip, t, r, across, per_flat, per_bend)
        # The same load, or the same moment, on what is left of the section.
        grown = g["area"] / (g["area"] - across * t) if action == "compression" else g["ix"] / (g["ix"] - t * across**3 / 12)
        pressed = np.ones(len(q)) if action == "compression" else q[:, 1] / (depth / 2)
        beside, at = least_up_to(lambda L: factor(q, some, t, pressed * grown, L, held), min(1, along / 3), along)
        out["hole"] = dict(depthIn=across, lengthIn=along, besideKsi=beside, besideHalfWaveIn=at, ksi=min(value, beside), at="hole" if beside < value else "between")
    return out


def sized(key):
    depth, flange, mils = key
    t = MILS[mils]
    width, lip = FLANGES[flange]
    return dict(webIn=DEPTHS[depth], flangeIn=width, lipIn=lip, thicknessIn=t, radiusIn=max(3 / 32 - t / 2, 1.5 * t))


def usual_hole(web):
    return (1.5 if web > 2.5 else 0.75, 4)


def work(key):
    depth, flange, mils = key
    d = sized(key)
    return f"{depth}S{flange}-{mils}", dict(dimensions=d, **{a: local(*d.values(), a, usual_hole(d["webIn"])) for a in ("compression", "bending")})


def main():
    with Pool() as pool:
        rows = dict(pool.map(work, [(d, f, m) for d in DEPTHS for f in FLANGES for m in MILS], chunksize=3))
    clean = lambda v: {k: clean(x) for k, x in v.items()} if isinstance(v, dict) else round(v, 5) if isinstance(v, float) else v
    body = ",\n  ".join(f"{json.dumps(n)}: {json.dumps(clean(r))}" for n, r in rows.items())
    print(f'{{\n "program": "buckling_catalog.py, a finite strip analysis",\n "made": "{date.today().isoformat()}",\n "sections": {{\n  {body}\n }}\n}}')


def write(source, target):
    """The table the program reads: the same numbers to five figures, stresses rounded down."""
    c = json.load(open(source))
    five = lambda v: float(f"{v:.5g}")
    down = lambda v: five(v) if five(v) <= v else five(v - 10 ** (np.floor(np.log10(v)) - 4))
    rows = []
    for name, r in c["sections"].items():
        d, a, b = r["dimensions"], r["compression"], r["bending"]
        hole = lambda x: [down(x["hole"]["ksi"]), five(x["hole"]["besideHalfWaveIn"] if x["hole"]["at"] == "hole" else x["halfWaveIn"])]
        rows.append(f'  "{name}": {json.dumps([five(v) for v in d.values()] + [down(a["ksi"]), five(a["halfWaveIn"]), down(b["ksi"]), five(b["halfWaveIn"]), a["hole"]["depthIn"], a["hole"]["lengthIn"]] + hole(a) + hole(b))},')
    open(target, "w").write("""// SPDX-License-Identifier: Apache-2.0
// Written by docs/review/cfs-verification/buckling_catalog.py --write. Change that and run it again, never this.

/** Who worked these out, and when. */
export const CFS_BUCKLING_SOURCE = { program: "MutinyBIM's own finite strip analysis, docs/review/cfs-verification/buckling_catalog.py", made: "%s" } as const;

/**
 * Elastic local buckling of common lipped C-sections with the trade's usual lip and bends, stress on the gross section.
 * In and ksi: web, flange, lip, thickness, inside radius; compression stress and half wave; bending stress and half wave;
 * a web hole's depth and length; then the same four numbers with that hole.
 */
export const CFS_BUCKLING: Readonly<Record<string, readonly number[]>> = {
%s
};
""" % (c["made"], "\n".join(rows)))


if __name__ == "__main__":
    if sys.argv[1:2] == ["--write"]:
        write(*sys.argv[2:4])
    else:
        main()
