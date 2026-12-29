# SPDX-License-Identifier: Apache-2.0
"""
Where a closely braced column's closed-form strength reads high: 225 lipped
C-sections, braced at the same spacing every way, at six lengths. It prints the
finite strip analysis's lowest stress for each. It uses independent.py and
never reads the program. cfs-verification.test.ts works out the program's
strength beside each and holds its caution to the result.

  OMP_NUM_THREADS=1 python3 short_columns.py > short-columns.json    (numpy, scipy; under a minute)
"""
import json
from multiprocessing import Pool

import numpy as np

from independent import buckles_at, corners_path

LENGTHS = (36, 48, 60, 72, 96, 120)
# Designation number: size, in. Flange widths with the trade's usual lip, and design thickness by mils.
DEPTHS = {250: 2.5, 350: 3.5, 362: 3.625, 400: 4, 550: 5.5, 600: 6, 800: 8, 1000: 10, 1200: 12}
FLANGES = {137: (1.375, 0.375), 162: (1.625, 0.5), 200: (2, 0.625), 250: (2.5, 0.625), 300: (3, 0.625)}
MILS = {33: 0.0346, 43: 0.0451, 54: 0.0566, 68: 0.0713, 97: 0.1017}


def strip(key):
    depth, flange, mils = key
    t = MILS[mils]
    width, lip = FLANGES[flange]
    p = corners_path(DEPTHS[depth], width, lip, t, max(3 / 32 - t / 2, 1.5 * t), 8, 4)
    return f"{depth}S{flange}-{mils}", [round(float(buckles_at(p, t, np.ones(len(p)), L)), 3) for L in LENGTHS]


if __name__ == "__main__":
    with Pool() as pool:
        rows = pool.map(strip, [(d, f, m) for d in DEPTHS for f in FLANGES for m in MILS], chunksize=5)
    body = ",\n  ".join(f"{json.dumps(name)}: {json.dumps(ksi)}" for name, ksi in rows)
    print('{\n "lengthsIn": ' + json.dumps(LENGTHS) + ',\n "stripKsi": {\n  ' + body + "\n }\n}")
