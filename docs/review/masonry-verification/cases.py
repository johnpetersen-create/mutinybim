# SPDX-License-Identifier: Apache-2.0
"""Masonry verification cases, worked from the provisions named beside each.

Imports nothing from the application. Run: python3 cases.py
Pounds and inches unless a name says otherwise. Every input is a sample.
"""
from math import acos, pi, sqrt

FM, FY, ES = 2000.0, 60_000.0, 29e6
EM, RT, T = 900 * FM, sqrt(FM), 7.625
N = ES / EM
RADIUS = T / sqrt(12)


def show(key, value):
    print(f"{key:26s} {value:.6g}")


def wall_strength(psf):
    """M1. Slender wall out of plane, solid grout, TMS 402-16 9.3.5: 16 ft, No. 5 at 24 in."""
    h, d, steel, b = 192, T / 2, 0.31 / 2, 12
    pu = 1000 + 81 * 8
    ig = b * T**3 / 12
    mcr = 163 * ig / (T / 2)
    a = (steel * FY + pu) / (0.8 * FM * b)
    c = a / 0.8
    icr = N * (steel + pu * T / (FY * 2 * d)) * (d - c) ** 2 + b * c**3 / 3
    first = psf / 144 * b * h * h / 8 + 1000 * 1.5 / 2
    k = 5 * h * h / (48 * EM)
    mu = first / (1 - pu * k / ig)
    if mu >= mcr:
        mu = (first + pu * k * mcr * (1 / ig - 1 / icr)) / (1 - pu * k / icr)
    return mu / 12, 0.9 * (steel * FY + pu) * (d - a / 2) / 12, a


mu, phi_mn, a = wall_strength(60)
show("M1 a in", a); show("M1 Mu lb-ft", mu); show("M1 phiMn lb-ft", phi_mn)
lo, hi = 0.0, 500.0
for _ in range(100):
    mid = (lo + hi) / 2
    lo, hi = (mid, hi) if wall_strength(mid)[0] < phi_mn else (lo, mid)
show("M1 most wind psf", lo)

# M2. Shear wall segment, TMS 402-16 9.3.4 and 9.3.2: 96 in, solid, P 20,000 lb.
BARS, LW, P = [(4, 0.44), (32, 0.31), (64, 0.31), (92, 0.44)], 96, 20_000


def section(c):
    comp = 0.8 * FM * T * 0.8 * c
    pull, moment = 0.0, comp * (LW / 2 - 0.4 * c)
    for x, area in BARS:
        stress = max(0.0, min(FY, ES * 0.0025 * (x - c) / c))
        pull += area * stress
        moment += area * stress * (x - LW / 2)
    return comp - pull, moment


lo, hi = 0.1, float(LW)
for _ in range(200):
    mid = (lo + hi) / 2
    lo, hi = (mid, hi) if section(mid)[0] < P else (lo, mid)
show("M2 c in", lo); show("M2 phiMn lb-ft", 0.9 * section(lo)[1] / 12)
ratio, net = 100_000 * 12 / (18_000 * LW), T * LW
vnm, vns = (4 - 1.75 * ratio) * net * RT + 0.25 * P, 0.5 * 0.31 / 32 * FY * LW
cap = (6 - (ratio - 0.25) * 2 / 0.75) * net * RT
show("M2 Vnm lb", vnm); show("M2 Vns lb", vns); show("M2 phiVn lb", 0.8 * min(vnm + vns, cap))

# M3. Lintel, TMS 402-16 5.2.1, 9.3.4.2 and 9.1.8: 96 in clear, 8 in bearing, two No. 5 at 20 in.
w, steel, d = 1500 / 12, 0.62, 20
span = min(96 + 23.625, 96 + 8)
a = steel * FY / (0.8 * FM * T)
show("M3 Mu lb-ft", w * span**2 / 8 / 12); show("M3 phiMn lb-ft", 0.9 * steel * FY * (d - a / 2) / 12)
show("M3 Vu lb", w * 96 / 2); show("M3 phiVn lb", 0.8 * 2.25 * T * d * RT)
show("M3 bearing psi", w * (48 + 8) / (T * 8)); show("M3 most load plf", 0.8 * 2.25 * T * d * RT / 48 * 12)

# M4. Development and laps, TMS 402-16 Eq. 6-1, bars centred.
for size, db, gamma in ((5, 0.625, 1.0), (6, 0.75, 1.3), (8, 1.0, 1.5)):
    show(f"M4 No. {size} in", 0.13 * db**2 * FY * gamma / (min((T - db) / 2, 9 * db) * RT))

# M5. Allowable stress, TMS 402-16 8.3, bending alone: solid, No. 5 at 16 in, 10 ft, 20 psf.
steel, d = 0.31 * 12 / 16, T / 2
rho = steel / (12 * d)
k = sqrt(2 * N * rho + (N * rho) ** 2) - N * rho
j, moment = 1 - k / 3, 20 / 12 * 120**2 / 8
show("M5 steel psi", moment / (steel * j * d)); show("M5 masonry psi", 2 * moment / (j * k * 12 * d * d))

# M6. Unreinforced segment, allowable stress, TMS 402-16 8.2: 72 in, solid, 8 ft.
area, modulus = T * 72, T * 72**2 / 6
axial, bend = 6000 / area, 96_000 / modulus
fa, fb = 0.25 * FM * (1 - (96 / RADIUS / 140) ** 2), FM / 3
show("M6 tension psi", bend - axial); show("M6 unity", axial / fa + bend / fb)
show("M6 shear psi", 1.5 * 2000 / area); show("M6 allowed shear psi", min(1.5 * RT, 120, 60 + 0.45 * axial))

# M7. Headed bolt in tension, TMS 402-16 9.1.6.3.1: 5/8 in, 6 in deep, cone cut by both faces.
r, q = 6, T / 2
apt = pi * r * r - 2 * (r * r * acos(q / r) - q * sqrt(r * r - q * q))
show("M7 projected area in2", apt); show("M7 breakout lb", 0.5 * 4 * apt * RT); show("M7 steel lb", 0.9 * 0.226 * 36_000)

# M8. Hooked dowel, ACI 318-19 25.4.3: No. 5, f'c 3,000, bars apart and edges clear.
show("M8 hook in", max(FY * (3000 / 15_000 + 0.6) * 0.625**1.5 / (55 * sqrt(3000)), 8 * 0.625, 6))

# M9. Strip footing, ACI 318-19 13.2, 22.2, 7.6.1: 60 x 14 in, D 1,200 and L 300 plf, No. 5 at 10 in, f'c 4,000.
width, thick, steel = 60, 14, 0.31 * 12 / 10
pu, arm, d = 1.2 * 1200 + 1.6 * 300, (width - T / 2) / 2, thick - 3 - 0.3125
a = steel * FY / (0.85 * 4000 * 12)
show("M9 soil psf", (1500 + 150 * 5 * 14 / 12) / 5); show("M9 Mu lb-in", pu / width * arm**2 / 2)
show("M9 phiMn lb-in", 0.9 * steel * FY * (d - a / 2)); show("M9 steel ratio", 0.0018 * 12 * thick / steel)

# M10. Arching, CMHA CMU-MAN-007 5.2, Example 1 geometry: 64 in clear, 8 in bearings, 52 psf sample wall.
span = 64 + 8
show("M10 masonry needed in", span / 2 + 8); show("M10 triangle lb", 52 * (span / 12) * (span / 24) / 2)
