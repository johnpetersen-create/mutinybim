# SPDX-License-Identifier: Apache-2.0
"""
Cold-formed C-sections worked out apart from MutinyBIM's own code.

Nothing here reads the program. Section properties come from summing 1/2000ths
of the steel's middle line, with the shear centre and warping constant from the
sectorial coordinate. Buckling comes from a finite strip analysis: the plate
equations for the whole section, not the standard's closed forms.

  python3 independent.py > results.json      (needs numpy and scipy)
"""
import json
from math import cos, pi, sin

import numpy as np
from scipy.linalg import eigh

E, NU = 29500.0, 0.3
G_FSM = E / (2 * (1 + NU))


def corners_path(web, flange, lip, t, r, per_flat=8, per_bend=4, sharp=False):
    """The middle line of a lipped C from one lip's tip to the other, web on x = 0, middle of the web at y = 0."""
    h, b, d, rm = web - t, flange - t, lip - t / 2, r + t / 2
    sharp_points = [(b, h / 2 - d), (b, h / 2), (0, h / 2), (0, -h / 2), (b, -h / 2), (b, -h / 2 + d)]
    if sharp:
        out = [sharp_points[0]]
        for a, c in zip(sharp_points, sharp_points[1:]):
            out += [(a[0] + (c[0] - a[0]) * k / per_flat, a[1] + (c[1] - a[1]) * k / per_flat) for k in range(1, per_flat + 1)]
        return np.array(out)
    pts = [sharp_points[0]]
    for k in range(1, 5):
        p, a, c = (np.array(sharp_points[i], float) for i in (k, k - 1, k + 1))
        u, v = (a - p) / np.linalg.norm(a - p), (c - p) / np.linalg.norm(c - p)
        start, end, centre = p + u * rm, p + v * rm, p + (u + v) * rm
        here = np.array(pts[-1], float)
        pts += [tuple(here + (start - here) * j / per_flat) for j in range(1, per_flat + 1)]
        pts += [tuple(centre - v * rm * cos(q) - u * rm * sin(q)) for q in (pi / 2 * j / per_bend for j in range(1, per_bend + 1))]
        assert np.allclose(pts[-1], end)
    here, last = np.array(pts[-1], float), np.array(sharp_points[5], float)
    pts += [tuple(here + (last - here) * j / per_flat) for j in range(1, per_flat + 1)]
    return np.array(pts)


def properties(p, t):
    """Area, centroid, inertias, shear centre, J and Cw of a thin open line."""
    a, b = p[:-1], p[1:]
    ds = np.linalg.norm(b - a, axis=1)
    dA = ds * t
    A = dA.sum()
    cx = (dA * (a + b)[:, 0] / 2).sum() / A
    x0, x1, y0, y1 = a[:, 0] - cx, b[:, 0] - cx, a[:, 1], b[:, 1]
    line = lambda f0, f1, g0, g1: (dA * (2 * f0 * g0 + 2 * f1 * g1 + f0 * g1 + f1 * g0) / 6).sum()
    Ix, Iy = line(y0, y1, y0, y1), line(x0, x1, x0, x1)
    # Sectorial coordinate about the centroid, then moved to the shear centre.
    w = np.concatenate([[0], np.cumsum(x0 * y1 - x1 * y0)])
    w -= (dA * (w[:-1] + w[1:]) / 2).sum() / A
    ex = line(w[:-1], w[1:], y0, y1) / Ix
    q = np.concatenate([[0], np.cumsum((x0 - ex) * y1 - (x1 - ex) * y0)])
    q -= (dA * (q[:-1] + q[1:]) / 2).sum() / A
    return dict(area=A, ix=Ix, iy=Iy, centroid=cx, xo=-abs(ex), j=ds.sum() * t**3 / 3, cw=line(q[:-1], q[1:], q[:-1], q[1:]))


GAUSS = [(x / 2 + 0.5, w / 2) for x, w in zip(*np.polynomial.legendre.leggauss(5))]


def strip(b, t, f0, f1, length):
    """Stiffness of one strip, and of its stress f0 to f1 (compression positive), in half a sine wave along the member."""
    k = pi / length
    plane = t * E / (1 - NU**2) * np.array([[1, NU, 0], [NU, 1, 0], [0, 0, (1 - NU) / 2]])
    bend = E * t**3 / (12 * (1 - NU**2)) * np.array([[1, NU, 0], [NU, 1, 0], [0, 0, (1 - NU) / 2]])
    K, S = np.zeros((8, 8)), np.zeros((8, 8))
    for z, weight in GAUSS:
        x, dx = z * b, weight * b
        N, dN = np.array([1 - z, z]), np.array([-1 / b, 1 / b])
        H = np.array([1 - 3 * z**2 + 2 * z**3, x * (1 - z) ** 2, 3 * z**2 - 2 * z**3, x * (z**2 - z)])
        dH = np.array([(-6 * z + 6 * z**2) / b, 1 - 4 * z + 3 * z**2, (6 * z - 6 * z**2) / b, 3 * z**2 - 2 * z])
        ddH = np.array([(-6 + 12 * z) / b**2, (-4 + 6 * z) / b, (6 - 12 * z) / b**2, (6 * z - 2) / b])
        # Order: u1 v1 u2 v2 (in the strip's plane), w1 r1 w2 r2 (out of it).
        Bm, Bb = np.zeros((3, 8)), np.zeros((3, 8))
        Bm[0, [0, 2]] = dN
        Bm[1, [1, 3]] = -k * N
        Bm[2, [0, 2]], Bm[2, [1, 3]] = k * N, dN
        Bb[0, 4:], Bb[1, 4:], Bb[2, 4:] = ddH, -(k**2) * H, 2 * k * dH
        K += (Bm.T @ plane @ Bm + Bb.T @ bend @ Bb) * dx * length / 2
        move = np.zeros((3, 8))
        move[0, [0, 2]], move[1, [1, 3]], move[2, 4:] = N, N, H
        S += (f0 + (f1 - f0) * z) * t * k**2 * (move.T @ move) * dx * length / 2
    return K, S


def buckles_at(p, t, stress, length):
    """The least multiple of `stress` (one value a node) that buckles the section in a half wave of this length."""
    n = len(p)
    K, S = np.zeros((4 * n, 4 * n)), np.zeros((4 * n, 4 * n))
    for i in range(n - 1):
        d = p[i + 1] - p[i]
        b = np.linalg.norm(d)
        c, s = d / b
        k, g = strip(b, t, stress[i], stress[i + 1], length)
        # Each node: X, Z in the section's plane, V along the member, rotation.
        T = np.zeros((8, 8))
        for end in (0, 1):
            o, l, m = 4 * end, 2 * end, 4 + 2 * end
            T[l, o], T[l, o + 1] = c, s
            T[l + 1, o + 2] = 1
            T[m, o], T[m, o + 1] = -s, c
            T[m + 1, o + 3] = 1
        at = slice(4 * i, 4 * i + 8)
        K[at, at] += T.T @ k @ T
        S[at, at] += T.T @ g @ T
    # Largest 1/factor of S x = (1/factor) K x: K is positive definite, S need not be.
    top = eigh(S, K, eigvals_only=True, subset_by_index=[4 * n - 1, 4 * n - 1])[0]
    return 1 / top


def curve(p, t, stress, lengths):
    return np.array([buckles_at(p, t, stress, L) for L in lengths])


def minima(lengths, f):
    return [(float(lengths[i]), float(f[i])) for i in range(1, len(f) - 1) if f[i] < f[i - 1] and f[i] < f[i + 1]]


SECTIONS = {
    # name: web, flange, lip, thickness, inside radius (in), Fy (ksi). The first is AISI's own example.
    "9CS2.5x059": (9, 2.5, 0.773, 0.059, 0.1875, 55),
    "362S162-43": (3.625, 1.625, 0.5, 0.0451, 0.0712, 33),
    "600S162-54": (6, 1.625, 0.5, 0.0566, 0.0849, 50),
    "600S250-68": (6, 2.5, 0.625, 0.0713, 0.10695, 50),
    "800S162-54": (8, 1.625, 0.5, 0.0566, 0.0849, 50),
    "1000S200-97": (10, 2, 0.625, 0.1017, 0.15255, 50),
}


def osb_drift(v_plf, height_ft, length_ft, chord_area, edge_in, stud_in, gt_lb_in, stretch_in):
    """The four parts of a sheathed wall's movement (S400-15 E1.4.1.4, the same as S213-07 C2.1-1), one face of OSB, in pounds and inches."""
    v, h, b = v_plf / 12, height_ft * 12, length_ft * 12
    chords = 2 * v * h**3 / (3 * E * 1000 * chord_area * b)
    sheet = (edge_in / 6) * (0.033 / stud_in) * v * h / (1.05 * gt_lb_in)
    screws = (edge_in / 6) ** 1.25 * (0.033 / stud_in) * (h / b / 2) ** 0.5 * (v / 55) ** 2
    return [chords, sheet, screws, h / b * stretch_in]


# CFS-NEES building narrative (RR01b, 2012), Appendix 3 sheet 3: plf, wall length ft, movement at the hold-down in,
# then its four printed parts and total. 9 ft walls, chords 0.69 sq in, 33 mil framing, screws at 6 in, Gt 77,500 lb/in.
NEES = [
    ("L2S1", 241, 4, 0.043, [0.017, 0.027, 0.141, 0.097], 0.282),
    ("L2S2", 267, 5, 0.048, [0.015, 0.030, 0.156, 0.087], 0.287),
    ("L2N1", 174, 12, 0.031, [0.004, 0.019, 0.043, 0.023], 0.089),
    ("L2N2", 147, 8, 0.026, [0.005, 0.016, 0.037, 0.030], 0.088),
    ("L2W1", 193, 4, 0.035, [0.014, 0.021, 0.091, 0.078], 0.204),
    ("L2W3", 245, 7, 0.044, [0.010, 0.027, 0.111, 0.057], 0.204),
]


def drift():
    rows = []
    for name, v, length, stretch, parts, total in NEES:
        got = osb_drift(v, 9, length, 0.69, 6, 0.033, 77500, stretch)
        assert all(abs(a - b) <= 0.0012 for a, b in zip(got, parts)), (name, got, parts)
        rows.append(dict(wall=name, printed=total, worked=sum(got)))
    # The case the program is asked: 9 ft x 8 ft, two 600S162-54 at each end, 54 mil framing, screws at 4 in, 7/16 OSB with G = 200 ksi, 0.1 in at the hold-down.
    area = 2 * properties(corners_path(6, 1.625, 0.5, 0.0566, 0.0849, 2000, 500), 0.0566)["area"]
    return dict(published=rows, case=sum(osb_drift(400, 9, 8, area, 4, 0.054, 200_000 * 0.4375, 0.1)))


def main():
    out = {}
    lengths = np.geomspace(2, 60, 60)
    for name, (web, flange, lip, t, r, fy) in SECTIONS.items():
        fine = properties(corners_path(web, flange, lip, t, r, 2000, 500), t)
        square = properties(corners_path(web, flange, lip, t, r, 2000, sharp=True), t)
        p = corners_path(web, flange, lip, t, r)
        even = np.ones(len(p))
        bent = p[:, 1] / (web / 2)
        row = dict(dimensions=dict(webIn=web, flangeIn=flange, lipIn=lip, thicknessIn=t, radiusIn=r), fyKsi=fy,
                   gross=fine, squareCorners=dict(xoFromWeb=square["centroid"] + square["xo"], cw=square["cw"], xo=square["xo"], centroid=square["centroid"]))
        for action, stress in (("compression", even), ("bending", bent)):
            f = curve(p, t, stress, lengths)
            row[action] = dict(minima=[dict(halfWaveIn=l, ksi=v) for l, v in minima(lengths, f)],
                               at={str(L): float(buckles_at(p, t, stress, L)) for L in (12, 14, 16, 18, 20, 22, 24, 26, 28, 30)},
                               global_={str(L): float(buckles_at(p, t, stress, L)) for L in (72, 96, 120, 144, 192)})
        out[name] = row
    print(json.dumps(dict(sections=out, drift=drift()), indent=1, default=float))


if __name__ == "__main__":
    main()
