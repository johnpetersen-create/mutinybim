# SPDX-License-Identifier: Apache-2.0
"""
The same cases in other people's programs, for cfs-outside-programs.test.ts.
None of them is needed to build, run or test MutinyBIM.

  python3 outside_programs.py > outside-programs.json
  (sectionproperties 3.10.2 and PyNiteFEA 3.4.0, both MIT)

The S100 equations come from AisiS100Check.cs. Give its output with
--s100 <file> to put it in the same results.
"""
import json
import sys
from importlib.metadata import version

from independent import SECTIONS


def sections():
    from sectionproperties.analysis import Section
    from sectionproperties.pre.library import cee_section
    out = {}
    for name, (web, flange, lip, t, r, _fy) in SECTIONS.items():
        g = cee_section(d=web, b=flange, l=lip, t=t, r_out=r + t, n_r=10)
        s = Section(g.create_mesh(mesh_sizes=[t * t / 3]))
        s.calculate_geometric_properties()
        s.calculate_warping_properties()
        ix, iy, _ = s.get_ic()
        out[name] = dict(area=s.get_area(), ix=ix, iy=iy, j=s.get_j(), cw=s.get_gamma(), centroid=s.get_c()[0], xo=s.get_sc()[0] - s.get_c()[0])
    return out


def material(m):
    m.add_material("m", 1, 1, 0.3, 0)


def beam(breaks, supports, w, points):
    """EI is 1. Loads act down."""
    from Pynite import FEModel3D
    m = FEModel3D()
    material(m)
    m.add_section("s", 1, 1, 1, 1)
    at = sorted({*breaks, *supports, *(x for x, _ in points)})
    for i, x in enumerate(at):
        m.add_node(f"N{i}", x, 0, 0)
        up = x in supports
        m.def_support(f"N{i}", i == 0, up, True, True, False, False)
    for i in range(len(at) - 1):
        m.add_member(f"M{i}", f"N{i}", f"N{i + 1}", "m", "s")
        load = next(v for a, b, v in zip(breaks, breaks[1:], w) if a <= at[i] < b)
        m.add_member_dist_load(f"M{i}", "Fy", -load, -load)
    for x, p in points:
        m.add_node_load(f"N{at.index(x)}", "FY", -p)
    m.analyze(check_statics=False)
    c = "Combo 1"
    moments = [m.members[f"M{at.index(x)}"].moment("Mz", 0, c) if x != at[-1] else 0 for x in supports]
    return dict(breaks=breaks, supports=supports, w=w, points=points,
                reactions=[m.nodes[f"N{at.index(x)}"].RxnFY[c] for x in supports], supportMoments=[abs(v) for v in moments],
                sagAt={str(x): -m.nodes[f"N{i}"].DY[c] for i, x in enumerate(at) if x not in supports})


def frame():
    """A portal on pins, 150 wide and 100 tall, pushed at one corner and loaded along its beam."""
    from Pynite import FEModel3D
    m = FEModel3D()
    material(m)
    m.add_section("post", 0.9, 1, 3, 1)
    m.add_section("beam", 1.4, 1, 8, 1)
    nodes = [(0, 0), (0, 100), (150, 100), (150, 0)]
    for i, (x, y) in enumerate(nodes):
        base = y == 0
        m.add_node(f"N{i}", x, y, 0)
        m.def_support(f"N{i}", base, base, True, True, True, False)
    for i, s in enumerate(("post", "beam", "post")):
        m.add_member(f"M{i}", f"N{i}", f"N{i + 1}", "m", s)
    m.add_node_load("N1", "FX", 5)
    m.add_member_dist_load("M1", "Fy", -0.05, -0.05)
    m.analyze(check_statics=False)
    c = "Combo 1"
    return dict(nodes=nodes, ea=[0.9, 1.4, 0.9], ei=[3, 8, 3], push=5, along=0.05,
                reactions=[[m.nodes[n].RxnFX[c], m.nodes[n].RxnFY[c]] for n in ("N0", "N3")], moves=[[m.nodes[n].DX[c], m.nodes[n].DY[c]] for n in ("N1", "N2")])


if __name__ == "__main__":
    part = sys.argv[sys.argv.index("--only") + 1] if "--only" in sys.argv else "all"
    out = {}
    if part in ("all", "sections"):
        out["sectionproperties"] = dict(version=version("sectionproperties"), sections=sections())
    if part in ("all", "frames"):
        out["pynite"] = dict(version=version("PyNiteFEA"), beams=[
            beam([0, 120, 300, 444], [0, 120, 300, 444], [0.01, 0.004, 0.012], [(200, 1.5)]),
            beam([0, 36, 180, 324, 372], [36, 180, 324], [0.008, 0.008, 0.002, 0.008], [(0, 0.4), (250, 0.9)]),
            beam([0, 96, 192, 288, 384, 480], [0, 96, 192, 288, 384, 480], [0.01, 0, 0.01, 0, 0.01], []),
        ], frame=frame())
    if "--s100" in sys.argv:
        out["aisis100"] = json.load(open(sys.argv[sys.argv.index("--s100") + 1]))
    if "--join" in sys.argv:
        for f in sys.argv[sys.argv.index("--join") + 1:]:
            out.update(json.load(open(f)))
    print(json.dumps(out, indent=1, default=float))
