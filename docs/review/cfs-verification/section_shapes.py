# SPDX-License-Identifier: Apache-2.0
"""
Other shapes bent from sheet in two other people's programs, for
cfs-thin-wall.test.ts. Neither is needed to build, run or test MutinyBIM.

  python3 section_shapes.py <folder holding cutwp_prop2.m> > section-shapes.json
  (sectionproperties 3.10.2, MIT; CUTWP as CUFSM carries it, thinwalled/cufsm-git
  8f105f4e, analysis/cutwp_prop2.m, unchanged, in GNU Octave)

sectionproperties meshes the steel itself, with its thickness and round bends.
CUTWP takes straight lines at mid-thickness, as MutinyBIM does. The lines here
are worked out by this file alone: outside corners moved in half a thickness,
then rounded about the bisector of each corner.

pyCUFSM 0.2.0's port of CUTWP wasn't used: its warping constant is always 0,
and its Ixy leaves the area out of one term for sloped pieces.
"""
import json
import math
import subprocess
import sys
from importlib.metadata import version

import numpy as np
from sectionproperties.analysis import Section
from sectionproperties.pre import Geometry
from sectionproperties.pre.library import cee_section, zed_section
from shapely import affinity
from shapely.geometry import LineString, Polygon
from shapely.ops import unary_union

T, R = 0.0713, 0.107


def rounded(corners, r, steps=24):
    """The line through these corners with each one an arc of radius r."""
    p = [np.array(c, float) for c in corners]
    out = [p[0]]
    for a, b, c in zip(p, p[1:], p[2:]):
        u, v = (a - b) / np.linalg.norm(a - b), (c - b) / np.linalg.norm(c - b)
        half = math.acos(np.clip(u @ v, -1, 1)) / 2
        middle = b + (u + v) / np.linalg.norm(u + v) * r / math.sin(half)
        start, end = b + u * r / math.tan(half) - middle, b + v * r / math.tan(half) - middle
        turn = math.atan2(start[0] * end[1] - start[1] * end[0], start @ end)
        out += [middle + np.array([[math.cos(q), -math.sin(q)], [math.sin(q), math.cos(q)]]) @ start for q in np.linspace(0, turn, steps + 1)]
    return np.array(out + [p[-1]])


def solid(geometry):
    s = Section(geometry.create_mesh(mesh_sizes=[T * T / 3]))
    s.calculate_geometric_properties()
    s.calculate_warping_properties()
    ix, iy, ixy = s.get_ic()
    (cx, cy), (sx, sy) = s.get_c(), s.get_sc()
    return dict(area=s.get_area(), ix=ix, iy=iy, ixy=ixy, xo=sx - cx, yo=sy - cy, j=s.get_j(), cw=s.get_gamma())


def lines(nodes, ends):
    text = lambda rows: "[" + ";".join(" ".join(repr(float(v)) for v in row) for row in rows) + "]"
    call = f"addpath('{sys.argv[1]}');[A,xc,yc,Ix,Iy,Ixy,~,~,~,J,xs,ys,Cw]=cutwp_prop2({text(nodes)},{text([[a + 1, b + 1, t] for a, b, t in ends])});printf('%.12g ',A,Ix,Iy,Ixy,xs-xc,ys-yc,J,Cw)"
    out = subprocess.run(["octave-cli", "--no-gui", "--quiet", "--eval", call], check=True, capture_output=True, text=True).stdout
    return dict(zip(["area", "ix", "iy", "ixy", "xo", "yo", "j", "cw"], map(float, out.split())))


def open_line(nodes, t=T):
    return lines(nodes, [[i, i + 1, t] for i in range(len(nodes) - 1)])


def both(corners, t=T, r=R, library=None):
    middle = rounded(corners, r + t / 2)
    steel = library or Geometry(LineString(middle).buffer(t / 2, cap_style="flat", join_style="mitre"))
    return dict(solid=solid(steel), lines=open_line(middle, t))


def inside(outer, side):
    """Outside corners all on one side of the sheet, moved to mid-thickness. The ends stay where they are along the sheet."""
    return list(LineString(outer).offset_curve(side * T / 2, join_style="mitre").coords)


def run():
    h, cases = T / 2, {}

    def add(name, shape, corners, library=None):
        cases[name] = dict(input={**shape, "thicknessIn": T, "radiusIn": R, "source": "synthetic"}, **both(corners, library=library))

    add("C with unequal flanges", dict(kind="c", webIn=8, flangeIn=3, topFlangeIn=2, lipIn=0.75),
        inside([(3, 0.75), (3, 0), (0, 0), (0, 8), (2, 8), (2, 7.25)], -1))
    add("lipped Z, upright lips", dict(kind="z", webIn=8, flangeIn=2.5, topFlangeIn=2.25, lipIn=0.75),
        [(2.5 - T, 0.75 - h), (2.5 - T, 0), (0, 0), (0, 8 - T), (-(2.25 - T), 8 - T), (-(2.25 - T), 8 - h - 0.75)],
        zed_section(d=8, b_l=2.25, b_r=2.5, l=0.75, t=T, r_out=R + T, n_r=16))
    k = math.radians(50)
    # Outside of a flange and its lip meet where both faces do: half a thickness by the half-angle's tangent beyond the lines' own corner.
    flange, lip = 2.5 - h - h * math.tan(k / 2), 0.9 - h * math.tan(k / 2)
    tip = (flange + lip * math.cos(k), lip * math.sin(k))
    add("lipped Z, lips at 50 degrees", dict(kind="z", webIn=8, flangeIn=2.5, lipIn=0.9, lipAngleDeg=50),
        [tip, (flange, 0), (0, 0), (0, 8 - T), (-flange, 8 - T), (-tip[0], 8 - T - tip[1])])
    add("plain Z", dict(kind="z", webIn=6, flangeIn=2), [(2 - h, 0), (0, 0), (0, 6 - T), (-(2 - h), 6 - T)])
    add("hat, upright webs", dict(kind="hat", depthIn=1.5, topIn=2, brimIn=0.75),
        [(-(1 - h + 0.75 - h), 0), (-(1 - h), 0), (-(1 - h), 1.5 - T), (1 - h, 1.5 - T), (1 - h, 0), (1 - h + 0.75 - h, 0)])
    q = math.radians(70)
    back = h * math.tan(q / 2)
    foot = 1 - back + (1.5 - T) / math.tan(q)
    end = foot + 0.75 - back
    add("hat, webs at 70 degrees", dict(kind="hat", depthIn=1.5, topIn=2, brimIn=0.75, webAngleDeg=70),
        [(-end, 0), (-foot, 0), (-(1 - back), 1.5 - T), (1 - back, 1.5 - T), (foot, 0), (end, 0)])
    add("angle, unequal legs", dict(kind="angle", legsIn=[2, 3]), [(0, 2 - h), (0, 0), (3 - h, 0)])
    add("lipped angle", dict(kind="angle", legsIn=[2.5, 2.5], lipIn=0.5), [(0.5 - h, 2.5 - T), (0, 2.5 - T), (0, 0), (2.5 - T, 0), (2.5 - T, 0.5 - h)])

    # Two C-sections back to back: a hairline apart and tied at mid-web in both. The lines are tied at mid-web by a piece too thin to count.
    one = rounded(inside([(1.625, 0.5), (1.625, 0), (0, 0), (0, 3)], -1), R + h)
    half = [list(p) for p in one[:-1]] + [[h, 3]]
    c = half + [[x, 6 - y] for x, y in half[-2::-1]]
    n = len(c)
    middle = len(half) - 1
    chain = [[i, i + 1, T] for i in range(n - 1)]
    pair = lines(c + [[-x, y] for x, y in c], chain + [[a + n, b + n, T] for a, b, _ in chain] + [[middle, middle + n, 1e-9]])
    right = Polygon(cee_section(d=6, b=1.625, l=0.5, t=T, r_out=R + T, n_r=16).geom.exterior)
    right = affinity.translate(right, T / 200)
    left = Polygon([(-x, y) for x, y in right.exterior.coords])
    cases["two C-sections back to back"] = dict(
        input=dict(kind="pair", arrangement="back_to_back", of=dict(kind="c", webIn=6, flangeIn=1.625, lipIn=0.5, thicknessIn=T, radiusIn=R, source="synthetic")),
        solid=solid(Geometry(unary_union([left, right, Polygon([(-T, 2.95), (T, 2.95), (T, 3.05), (-T, 3.05)])]))), lines=pair)

    # A tube: only the first program takes a closed section.
    tube = rounded([(2, 0), (4, 0), (4, 6), (0, 6), (0, 0), (2, 0)], R + h)
    steel = Polygon(LineString(tube).offset_curve(-h, join_style="mitre").coords, [LineString(tube).offset_curve(h, join_style="mitre").coords])
    cases["tube"] = dict(input=dict(kind="path", closed=True, points=[dict(x=0, y=0), dict(x=4, y=0), dict(x=4, y=6), dict(x=0, y=6)], thicknessIn=T, radiusIn=R, source="synthetic"),
                         solid=solid(Geometry(steel)), lines=None)
    return cases


if __name__ == "__main__":
    tidy = lambda v: {k: tidy(x) for k, x in v.items()} if isinstance(v, dict) else float(f"{v:.8g}") if isinstance(v, float) else v
    print(json.dumps(tidy(dict(programs={"sectionproperties": version("sectionproperties"), "cutwp": "thinwalled/cufsm-git 8f105f4e, analysis/cutwp_prop2.m, GNU Octave"}, cases=json.loads(json.dumps(run(), default=float)))), indent=1))
