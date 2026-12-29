# SPDX-License-Identifier: Apache-2.0
"""
Why the program's closed-form buckling stresses differ from a finite strip
analysis: mesh, corner shape, length and how far the cross-section changes
shape as it buckles. It uses independent.py and never reads the program.

  python3 buckling_study.py > buckling-study.json                (numpy, scipy)
  python3 buckling_study.py --cufsm <clone> > buckling-study.json

With --cufsm it also compares the finite strip analysis with the curves stored
in github.com/thinwalled/cufsm-git (MIT), read at commit
8f105f4e8f94109065a9fdc5d01592c5992fca34. Those files are not copied here.
"""
import hashlib
import inspect
import json
import sys

import numpy as np

import independent as ind
from independent import SECTIONS, buckles_at, corners_path, properties

# The half wave each closed form names, in, as the program gives it. The test checks they are still these.
HALF_WAVE = {
    "9CS2.5x059": (28.57, 25.83), "362S162-43": (15.05, 13.6), "600S162-54": (15.07, 13.64),
    "600S250-68": (20.1, 18.17), "800S162-54": (16.2, 14.68), "1000S200-97": (16.38, 14.9),
}
LENGTHS = (48, 60, 72, 96, 120, 144, 192)
CURVES = "examples/2006_dsm_design_guide/files_and_scripts/"


def mode_of():
    """buckles_at, returning the shape as well."""
    src = inspect.getsource(buckles_at).replace("def buckles_at", "def mode_at")
    old = "top = eigh(S, K, eigvals_only=True, subset_by_index=[4 * n - 1, 4 * n - 1])[0]\n    return 1 / top"
    if old not in src:
        raise SystemExit("independent.py changed: update mode_of")
    space = dict(vars(ind))
    exec(src.replace(old, "w, v = eigh(S, K, subset_by_index=[4 * n - 1, 4 * n - 1])\n    return 1 / w[0], v[:, 0]"), space)
    return space["mode_at"]


mode_at = mode_of()


def shape_change(p, v):
    """The part of the in-plane movement, squared, that moving and turning the section whole can't make. 0 is a whole-member mode."""
    along = np.r_[0, np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]
    w = np.sqrt(np.gradient(along))
    rows, moved = [], []
    for (x, y), dx, dy, q in zip(p, v[0::4], v[1::4], w):
        rows += [[q, 0, -y * q], [0, q, x * q]]
        moved += [dx * q, dy * q]
    rows, moved = np.array(rows), np.array(moved)
    rest = moved - rows @ np.linalg.lstsq(rows, moved, rcond=None)[0]
    return float(rest @ rest / (moved @ moved))


def closed(g, depth, L, cw, xo):
    """Appendix 2 for a section braced at L all ways: stress in compression, then in bending. E and G as S100 gives them."""
    E, G = 29500.0, 11300.0
    ro2 = (g["ix"] + g["iy"]) / g["area"] + xo**2
    ex, ey = (np.pi**2 * E * g[i] / g["area"] / L**2 for i in ("ix", "iy"))
    turn = (G * g["j"] + np.pi**2 * E * cw / L**2) / (g["area"] * ro2)
    b = 1 - xo**2 / ro2
    both = (ex + turn - np.sqrt((ex + turn) ** 2 - 4 * b * ex * turn)) / (2 * b)
    return float(min(ey, both)), float(np.sqrt(ro2 * ey * turn) * g["area"] / (g["ix"] / (depth / 2)))


def study(name):
    web, flange, lip, t, r, _fy = SECTIONS[name]
    path = lambda n, sharp=False: corners_path(web, flange, lip, t, r, n, max(2, n // 2), sharp)
    fine = properties(corners_path(web, flange, lip, t, r, 2000, 500), t)
    square = properties(corners_path(web, flange, lip, t, r, 2000, sharp=True), t)
    square_xo = square["centroid"] + square["xo"] - fine["centroid"]
    out = {}
    for k, action in enumerate(("compression", "bending")):
        stress = (lambda p: np.ones(len(p))) if k == 0 else (lambda p: p[:, 1] / (web / 2))
        half = HALF_WAVE[name][k]
        at = lambda p, L: float(buckles_at(p, t, stress(p), L))
        near = np.geomspace(half / 2, half * 2, 41)
        f = [at(path(8), L) for L in near]
        whole = {}
        for L in LENGTHS:
            ksi, v = mode_at(path(8), t, stress(path(8)), L)
            whole[str(L)] = dict(ksi=float(ksi), closedKsi=closed(fine, web, L, square["cw"], square_xo)[k], closedTrueCwKsi=closed(fine, web, L, fine["cw"], fine["xo"])[k], shapeChange=shape_change(path(8), v))
        out[action] = dict(
            halfWaveIn=half,
            distortional=dict(strips4=at(path(4), half), strips8=at(path(8), half), strips16=at(path(16), half), squareCorners=at(path(8, True), half)),
            ownMinimum=[dict(halfWaveIn=float(near[i]), ksi=f[i]) for i in range(1, 40) if f[i] < f[i - 1] and f[i] < f[i + 1]],
            wholeMember=whole)
    return dict(roundedCorners={k: fine[k] for k in ("area", "ix", "iy", "xo", "j", "cw")}, **out)


def cufsm(folder):
    from scipy.io import loadmat
    out = {}
    for name in ("cwlip_P", "cwlip_Mx"):
        file = f"{folder}/{CURVES}{name}.mat"
        m = loadmat(file)
        p, stress, t = m["node"][:, 1:3], m["node"][:, 7], m["elem"][0, 3]
        lengths, stored = m["curve"][:, 0, 0], m["curve"][:, 1, 0]
        off = np.array([buckles_at(p, t, stress, L) for L in lengths]) / stored - 1
        out[name] = dict(sha256=hashlib.sha256(open(file, "rb").read()).hexdigest(), lengths=len(lengths), least=float(off.min()), most=float(off.max()))
    return dict(commit="8f105f4e8f94109065a9fdc5d01592c5992fca34", license="MIT", section="9CS2.5x059", files=out)


if __name__ == "__main__":
    result = dict(sections={n: study(n) for n in SECTIONS})
    if "--cufsm" in sys.argv:
        result["cufsm"] = cufsm(sys.argv[sys.argv.index("--cufsm") + 1])
    print(json.dumps(result, indent=1))
