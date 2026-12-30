# SPDX-License-Identifier: Apache-2.0
"""
Two lipped C-sections back to back, tied at mid-web: CFS-SEC-05 worked out apart
from MutinyBIM, for cfs-built-up-pairs.test.ts. Nothing here reads the program,
and nothing here is needed to build, run or test it.

  python3 built_up_pairs.py <folder holding cutwp_prop2.m> > built-up-pairs.json
  (numpy, scipy, sectionproperties 3.10.2, and CUTWP in GNU Octave)

Three questions, each answered another way:
  where the shear center is, and so the pair's Cw: CUTWP and a mesh of the steel;
  whether G J + pi2 E Cw / L2 over A ro2 is when the pair twists: finite strips,
  one stud under even compression with the point where the two touch held still;
  what the column then carries: S100 E2 and E3.1 with effective widths by
  Appendix 1, written here from the text.
"""
import json
import sys
from concurrent.futures import ThreadPoolExecutor
from math import hypot, pi, sqrt

import numpy as np
from scipy.linalg import LinAlgError, cholesky_banded
from sectionproperties.analysis import Section
from sectionproperties.pre import Geometry
from sectionproperties.pre.library import cee_section
from shapely import affinity
from shapely.geometry import Polygon, box
from shapely.ops import unary_union

from buckling_catalog import matrices, section
from independent import corners_path, properties
from section_shapes import lines

E, G = 29500.0, 11300.0
MILS = {33: 0.0346, 43: 0.0451, 54: 0.0566, 68: 0.0713, 97: 0.1017}
STUDS = [(350, 33), (362, 43), (362, 68), (550, 54), (600, 54), (800, 54), (800, 97), (1000, 68), (1200, 97)]
FLANGE, LIP = 1.625, 0.5
KEYS = ["area", "ix", "iy", "xo", "yo", "j", "cw"]


def cutwp(d, t, r, sharp):
    """Both studs as lines, their webs a thickness apart and joined at mid-web by a piece too thin to count."""
    c = corners_path(d, FLANGE, LIP, t, r, 8, 8, sharp) + [t / 2, 0]
    n, middle = len(c), int(np.argmin(np.hypot(c[:, 0] - t / 2, c[:, 1])))
    assert np.allclose(c[middle], [t / 2, 0])
    chain = [[i, i + 1, t] for i in range(n - 1)]
    out = lines(np.r_[c, c * [-1, 1]], chain + [[a + n, b + n, t] for a, b, _ in chain] + [[middle, middle + n, 1e-9]])
    return {k: out[k] for k in KEYS}


def mesh(d, t, r):
    right = affinity.translate(Polygon(cee_section(d=d, b=FLANGE, l=LIP, t=t, r_out=r + t, n_r=12).geom.exterior), t / 200)
    left = affinity.scale(right, -1, 1, origin=(0, 0))
    s = Section(Geometry(unary_union([left, right, box(-t, d / 2 - 0.05, t, d / 2 + 0.05)])).create_mesh(mesh_sizes=[t * t / 2]))
    s.calculate_geometric_properties()
    s.calculate_warping_properties()
    (cx, cy), (sx, sy) = s.get_c(), s.get_sc()
    ix, iy, _ = s.get_ic()
    return dict(zip(KEYS, [s.get_area(), ix, iy, sx - cx, sy - cy, s.get_j(), s.get_gamma()]))


def lips_together(d, t, r):
    """The other pair, lip to lip: the steel's area and inertias, which no shear center enters."""
    one = affinity.translate(Polygon(cee_section(d=d, b=FLANGE, l=LIP, t=t, r_out=r + t, n_r=12).geom.exterior), -FLANGE - t / 200)
    s = Section((Geometry(one) + Geometry(affinity.scale(one, -1, 1, origin=(0, 0)))).create_mesh(mesh_sizes=[t * t / 2]))
    s.calculate_geometric_properties()
    return dict(zip(["area", "ix", "iy"], [s.get_area(), *s.get_ic()[:2]]))


def twist(d, t, r, length, side):
    """Stress at which one stud twists about a point half a thickness from its web's middle: behind it (-1), where the other stud is, or in front (+1)."""
    p, solid, _ = section(d, FLANGE, LIP, t, r)
    node = int(np.argmin(np.hypot(p[:, 0], p[:, 1])))
    assert np.allclose(p[node], 0)
    K, S = matrices(p, solid, t, np.ones(len(p)), length)
    hold, x, y, turn, arm = 1e6 * K[7].max(), 4 * node, 4 * node + 1, 4 * node + 3, side * t / 2
    # The point moves by the node's own movement and the web's turn times the arm.
    K[7, [x, y]] += hold
    K[7, turn] += hold * arm**2
    K[7 + y - turn, turn] += hold * arm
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


def stiffened(w, t, f, k):
    if w <= 0:
        return 0.0
    slender = sqrt(f / (k * pi**2 * E / (12 * 0.91) * (t / w) ** 2))
    return w if slender <= 0.673 else w * (1 - 0.22 / slender) / slender


def effective_area(d, t, r, f):
    """S100 Appendix 1, 1.1 to 1.3, in even compression."""
    w, b, c = d - 2 * (r + t), FLANGE - 2 * (r + t), LIP - (r + t)
    gross = 2 * properties(corners_path(d, FLANGE, LIP, t, r, 500, 200), t)["area"] / 2
    lip = stiffened(c, t, f, 0.43)
    s = 1.28 * sqrt(E / f)
    if b / t <= 0.328 * s:
        flange = b
    else:
        needed = min(399 * t**4 * (b / t / s - 0.328) ** 3, t**4 * (115 * b / t / s + 5))
        ratio = min(1.0, c**3 * t / 12 / needed)
        n = max(1 / 3, 0.582 - b / t / (4 * s))
        k = min(4.0, 3.57 * ratio**n + 0.43) if LIP / b <= 0.25 else min(4.0, (4.82 - 5 * LIP / b) * ratio**n + 0.43)
        flange, lip = stiffened(b, t, f, k), lip * ratio
    return gross - t * ((w - stiffened(w, t, f, 4)) + 2 * (b - flange) + 2 * (c - lip))


def carries(d, t, r, g, cw, fy, height, ly, lt, spacing):
    """Nominal strength of the pair by E2 and E3.1, kips, with I1.2's slenderness, what governs Fcre, and Fn in bending, ksi."""
    A, reach = 2 * g["area"], g["centroid"] + t / 2
    iy = 2 * (g["iy"] + g["area"] * reach**2)
    rx, ry, ri = sqrt(g["ix"] / g["area"]), sqrt(iy / A), sqrt(min(g["ix"], g["iy"]) / g["area"])
    stress = dict(strong=pi**2 * E / (height / rx) ** 2, weak=pi**2 * E / hypot(ly / ry, spacing / ri) ** 2,
                  twist=(2 * G * g["j"] + pi**2 * E * cw / lt**2) / (A * (rx**2 + ry**2)))
    fcre = min(stress.values())
    slender = sqrt(fy / fcre)
    fn = 0.658 ** (slender**2) * fy if slender <= 1.5 else 0.877 / slender**2 * fy
    # Bent about the strong axis, by F2.1: the classical moment of a doubly symmetric beam, its Iy cut to I1.2's slenderness.
    moment = sqrt(A * stress["weak"] * (G * 2 * g["j"] + pi**2 * E * cw / lt**2))
    f = moment / (2 * g["ix"] / (d / 2))
    bent = fy if f >= 2.78 * fy else f if f <= 0.56 * fy else 10 / 9 * fy * (1 - 10 * fy / 36 / f)
    return 2 * effective_area(d, t, r, fn) * fn, min(stress, key=stress.get), bent


def stud(key):
    depth, mils = key
    d, t = depth / 100 if depth != 362 else 3.625, MILS[mils]
    r = max(3 / 32 - t / 2, 1.5 * t)
    round_, square = (properties(corners_path(d, FLANGE, LIP, t, r, 2000, 500, sharp=x), t) for x in (False, True))
    shear_center = lambda g: -g["xo"] - g["centroid"]
    # The checks' own mix: round bends for area and inertia, square corners for Cw and the shear center.
    pair = lambda arm: 2 * (square["cw"] + round_["ix"] * arm**2)
    right, was = pair(shear_center(square) - t / 2), pair(shear_center(square) + t / 2)
    ro2 = (round_["ix"] + round_["iy"]) / round_["area"] + (round_["centroid"] + t / 2) ** 2
    formula = lambda L, side: (G * round_["j"] + pi**2 * E * (round_["cw"] + round_["ix"] * (shear_center(round_) + side * t / 2) ** 2) / L**2) / round_["area"] / ro2
    columns = []
    for fy in (33, 50):
        for ly, lt in ((48, 48), (96, 48), (48, 96), (32, 96), (48, 144)):
            args = (d, t, r, round_)
            n, by, bent = carries(*args, right, fy, 144, ly, lt, 12)
            before = carries(*args, was, fy, 144, ly, lt, 12)
            columns.append(dict(fyKsi=fy, heightIn=144, lyIn=ly, ltIn=lt, spacingIn=12, nominalKip=n, governs=by, bendingKsi=bent, withTheOldArm=dict(nominalKip=before[0], bendingKsi=before[2])))
    return f"{depth}S162-{mils}", dict(
        dimensions=dict(webIn=d, flangeIn=FLANGE, lipIn=LIP, thicknessIn=t, radiusIn=r), shearCenterBehindWebIn=dict(round=shear_center(round_), square=shear_center(square)),
        cutwp=dict(round=cutwp(d, t, r, False), square=cutwp(d, t, r, True)), solid=mesh(d, t, r), toeToToe=lips_together(d, t, r),
        twist=[dict(lengthIn=L, stripsKsi=twist(d, t, r, L, -1), stripsOtherSideKsi=twist(d, t, r, L, 1), minusHalfKsi=formula(L, -1), plusHalfKsi=formula(L, 1)) for L in (96, 144, 192)],
        columns=columns)


if __name__ == "__main__":
    tidy = lambda v: {k: tidy(x) for k, x in v.items()} if isinstance(v, dict) else [tidy(x) for x in v] if isinstance(v, list) else float(f"{v:.8g}") if isinstance(v, float) else v
    with ThreadPoolExecutor(4) as pool:
        print(json.dumps(tidy(dict(pairs=dict(pool.map(stud, STUDS)))), indent=1))
