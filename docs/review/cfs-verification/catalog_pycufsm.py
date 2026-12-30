# SPDX-License-Identifier: Apache-2.0
"""
The local buckling catalog against pyCUFSM, someone else's finite strip program
(github.com/brookshsmith/pyCUFSM, LGPL-3.0, commit 7e5a25aedff60ea23d76cd64f3d82bede43131fe).
Every one of the 900 analyses in buckling-catalog.json is run again there: plain and
beside the hole, in compression and in bending. pyCUFSM is run, not copied.

It is given the section, the stress and 13 half waves around the catalog's, and
its own lowest value is what is compared.

  OMP_NUM_THREADS=1 python3 catalog_pycufsm.py buckling-catalog.json > catalog-pycufsm.json     (pycufsm; two to three minutes)
  add k/n (1/3) to run a share of the sections
"""
import json
import sys
from multiprocessing import Pool

import numpy as np

from buckling_catalog import section
from independent import E, NU, corners_path, properties


def lowest(p, solid, t, stress, lengths, held=()):
    from pycufsm.fsm import strip
    G = E / (2 * (1 + NU))
    nodes = np.array([[i, x, y, 1, 1, 1, 1, f] for i, ((x, y), f) in enumerate(zip(p, stress))], float)
    for h in held:
        nodes[h, 3:5] = 0
    elements = np.array([[k, i, i + 1, t, 100] for k, i in enumerate(np.flatnonzero(solid))], float)
    none = dict(glob=[0], dist=[0], local=[0], other=[0], o_space=1, couple=1, orth=2, norm=0)
    props = dict(cx=0, cy=0, x0=0, y0=0, phi=0, A=1, Ixx=1, Ixy=0, Iyy=1, I11=1, I22=1, Cw=0, J=0, B1=0, B2=0, wn=np.array([]))
    signature, _curve, _shapes = strip(np.array([[100, E, E, NU, NU, G]]), nodes, elements, np.array(lengths), np.array([]), np.array([]), none, "S-S", np.ones((len(lengths), 1)), 1, props)
    return np.asarray(signature, float).ravel()


def work(item):
    name, row = item
    d = row["dimensions"]
    depth, width, lip, t, r = d.values()
    g = properties(corners_path(depth, width, lip, t, r, 2000, 500), t)
    out = {}
    for action in ("compression", "bending"):
        even = lambda p: np.ones(len(p)) if action == "compression" else p[:, 1] / (depth / 2)
        a = row[action]
        p, solid, _ = section(depth, width, lip, t, r, 0, 8)
        near = a["halfWaveIn"] * np.geomspace(0.8, 1.25, 13)
        v = lowest(p, solid, t, even(p), near)
        h = a["hole"]
        q, some, held = section(depth, width, lip, t, r, h["depthIn"], 8)
        grown = g["area"] / (g["area"] - h["depthIn"] * t) if action == "compression" else g["ix"] / (g["ix"] - t * h["depthIn"]**3 / 12)
        waves = h["besideHalfWaveIn"] * np.geomspace(0.8, 1.25, 13)
        w = lowest(q, some, t, even(q) * grown, waves[waves <= h["lengthIn"] * (1 + 1e-9)], held)
        out[action] = dict(ksi=round(float(v.min()), 4), turns=bool(0 < int(v.argmin()) < 12), besideKsi=round(float(w.min()), 4))
    return name, out


if __name__ == "__main__":
    items = list(json.load(open(sys.argv[1]))["sections"].items())
    if len(sys.argv) > 2:
        k, n = map(int, sys.argv[2].split("/"))
        items = items[k - 1::n]
    with Pool() as pool:
        rows = dict(pool.map(work, items, chunksize=2))
    print('{\n "program": "pyCUFSM",\n "commit": "7e5a25aedff60ea23d76cd64f3d82bede43131fe",\n "sections": {\n  ' + ",\n  ".join(f"{json.dumps(n)}: {json.dumps(r)}" for n, r in rows.items()) + "\n }\n}")
