# SPDX-License-Identifier: Apache-2.0
"""
Braces, bearings with stiffeners and strap joints worked out apart from
MutinyBIM's own code, from the equations in AISI S100-16 w/S2-20 and S240-15.
The same agent wrote both, so this is a second working, not somebody else's.

Properties come from results.json (independent.py), which sums the steel's
middle line. Nothing here reads the program.

  python3 connections.py > connections.json      (needs nothing but Python)
"""
import json
from math import cos, pi, radians, sin, sqrt
from pathlib import Path

E, MU = 29500.0, 0.3
SEC = json.loads((Path(__file__).parent / "results.json").read_text())["sections"]


def section(name):
    d, g, q = SEC[name]["dimensions"], SEC[name]["gross"], SEC[name]["squareCorners"]
    t, r = d["thicknessIn"], d["radiusIn"]
    return dict(D=d["webIn"], t=t, R=r, h=d["webIn"] - 2 * (t + r), b=d["flangeIn"] - 2 * (t + r), lip=d["lipIn"] - t - r,
                A=g["area"], Ix=g["ix"], Iy=g["iy"], back=g["centroid"] + t / 2, m=-q["xoFromWeb"])


def summed(web, flange, lip, t, r, n=4000):
    """A lipped C's area, inertia about its weak axis and distance from its back, summed in short lengths of its middle line."""
    q, straight = r + t / 2, [web - 2 * (r + t), flange - 2 * (r + t), lip - r - t]
    far = flange - t
    bits = [(straight[0], 0.0)]
    bits += [(straight[1] / n, r + t / 2 + straight[1] * (i + .5) / n) for i in range(n)] * 2
    bits += [(straight[2], far)] * 2
    for i in range(n):
        a = pi / 2 * (i + .5) / n
        bits += [(q * pi / 2 / n, q - q * sin(a)), (q * pi / 2 / n, far - q + q * sin(a))] * 2
    length = sum(b[0] for b in bits)
    x = sum(b[0] * b[1] for b in bits) / length
    return dict(A=length * t, back=x + t / 2, Iy=t * sum(b[0] * (b[1] - x) ** 2 for b in bits))


# Eq. G5-1. (C, CR, CN, Ch, safety, resistance) for flanges fastened to the support, single webs.
G5 = {"end1": (4, .14, .35, .02, 1.75, .85), "in1": (13, .23, .14, .01, 1.65, .90), "end2": (7.5, .08, .12, .048, 1.75, .85), "in2": (20, .10, .08, .031, 1.75, .85),
      "loose": (4, .14, .35, .02, 1.85, .80)}
# Two webs back to back at a member's end, per web: a load on one flange, then on both. The second is given for loose flanges only, and is
# here to show what CFS-P4-03 turned down: pressed from both sides, a fastened pair is two single webs.
PAIR = {"pair1": (10, .14, .28, .001, 2, .75), "pair2": (15.5, .09, .08, .04, 2, .75)}


def crippling(s, fy, n, case):
    c, cr, cn, ch, _o, _p = {**G5, **PAIR}[case]
    return c * s["t"] ** 2 * fy * (1 - cr * sqrt(s["R"] / s["t"])) * (1 + cn * sqrt(n / s["t"])) * (1 - ch * sqrt(s["h"] / s["t"]))


def share(l, a):
    """The part of a load, l from a brace with the next one a away, that the brace answers for."""
    x = l / a
    return 1 if x <= .3 else 1.4 * (1 - x) if x < 1 else 0


def braces(name, length, at, w, points, off=0, across=0, axial=0, part=.01):
    s = section(name)
    arm = abs(s["m"] + off) / s["D"]
    line = [0, *at, length]
    out = []
    for i, x in enumerate(at, 1):
        a, b = x - line[i - 1], line[i + 1] - x
        reach = (a + b) / 2
        twist = 1.5 * arm * w * reach + arm * sum(p * share(abs(q - x), a if q < x else b) for q, p in points)
        out.append([twist + part * axial + 1.5 * across * reach, twist + part * axial])
    return out


def wide(w, t, k, f):
    """Appendix 1: how much of a flat counts at stress f."""
    fcr = k * pi ** 2 * E / (12 * (1 - MU ** 2)) * (t / w) ** 2
    lam = sqrt(f / fcr)
    return w if lam <= .673 else w * (1 - .22 / lam) / lam


def lipped_area(s, f):
    """A lipped C under one stress all over it (Appendix 1, 1.1 and 1.3)."""
    t, w, d = s["t"], s["b"], s["lip"]
    big = 1.28 * sqrt(E / f)
    ds = wide(d, t, .43, f)
    if w / t <= .328 * big:
        flange, lip = w, ds
    else:
        need = min(399 * t ** 4 * (w / t / big - .328) ** 3, t ** 4 * (115 * w / t / big + 5))
        ri = min(1, (d ** 3 * t / 12) / need)
        n = max(1 / 3, .582 - w / t / (4 * big))
        out = (d + t + s["R"]) / w
        k = min(4, (3.57 * ri ** n + .43) if out <= .25 else ((4.82 - 5 * out) * ri ** n + .43))
        flange, lip = wide(w, t, k, f), ds * ri
    bend = pi / 2 * (s["R"] + t / 2)
    return t * (wide(s["h"], t, 4, f) + 2 * flange + 2 * lip + 4 * bend)


def thin(beam, fy, n, case, piece, fys, full=True):
    """F5.2."""
    pwc = crippling(beam, fy, n, case)
    p = .7 * (pwc + lipped_area(piece, fys) * fys)
    return max(p, pwc) if full else p / 2


def full(beam, fy, end, piece, fys, length):
    """F5.1: crushing, and the piece with its strip of web as a short column that bends off the web."""
    t, f = beam["t"], min(fy, fys)
    crush = f * ((10 if end else 18) * t * t + piece["A"])
    strip = 12 * t * min(1, .0044 * length / t + .83) if end else 25 * t * min(1, .0024 * length / t + .72)
    parts = [(strip * t, 0.0, 0.0), (piece["A"], t / 2 + piece["back"], piece["Iy"])]
    area = sum(p[0] for p in parts)
    y = sum(p[0] * p[1] for p in parts) / area
    i = sum(p[2] + p[0] * (p[1] - y) ** 2 for p in parts)
    fe = pi ** 2 * E * i / area / length ** 2
    lam = sqrt(f / fe)
    return min(crush, area * (.658 ** (lam ** 2) * f if lam <= 1.5 else .877 / lam ** 2 * f))


def clip(joist, fy, n, leg, tc, fyc):
    """S240 B2.5.1 with the rim track left out, as it has to be where its bends are larger than Table G5-2 takes."""
    return .9 * (crippling(joist, fy, n, "end2") + .5 * tc * (2 * leg - tc) * fyc)


def rupture(width, t, fu, d, n, steps=0, along=0, gauge=1):
    """J6.2: flat steel pulled at a row of n screws, or along a path that steps between rows."""
    net = t * (width - n * d + steps * along ** 2 / (4 * gauge + 2 * d))
    return fu * net * (1 if steps else min(1, .9 + .1 * d * n / width))


def header_ends(s, fy, n):
    """What the end of a two-web header can hold, lb, with the nearest load across 1.5 webs clear or more (far) and less (near)."""
    def lb(case):
        c = {**G5, **PAIR}[case]
        v = 2000 * crippling(s, fy, n, case)
        return dict(asd=v / c[4], lrfd=v * c[5])
    return dict(clearIn=1.5 * s["h"], box=dict(far=lb("end1"), near=lb("end2")), back_to_back=dict(far=lb("pair1"), near=lb("end2")), rejected=lb("pair2"))


def main():
    big, small, joist = section("1000S200-97"), section("362S162-43"), section("800S162-54")
    # 350S162-97 cut as a stiffener: its flats are stout enough to yield at 33 ksi, 1.28 and 0.42 times the root of E / Fy.
    post = summed(3.5, 1.625, .5, .1017, .15255)
    out = dict(
        shearCenters={k: section(k)["m"] for k in SEC},
        braces=dict(
            uniform=braces("800S162-54", 16, [4, 8, 12], 120, []),
            uneven=braces("800S162-54", 15, [4, 9], 90, [(3, 400), (6, 250), (8.9, 300), (14.5, 200)]),
            pushed=braces("1000S200-97", 12, [6], 150, [], off=.5, across=20),
            column=braces("362S162-43", 9, [3, 6], 0, [], axial=2400),
            wall=braces("600S162-54", 10, [5], 40, [], axial=3000, part=.02),
        ),
        # C2.3, lb per in: two braces 36 in apart on 2,400 lb, ASD and LRFD.
        stiffness=dict(asd=2 * (4 - 2 / 2) / 36 * 2 * 2400, lrfd=2 * (4 - 2 / 2) / 36 * 2400 / .75, leaning=2 * (4 - 2 / 2) / 36 * 2 * 2400 / cos(radians(30)) ** 2),
        crippling={k: {c: crippling(section(k), SEC[k]["fyKsi"], 3.5, c) for c in G5} for k in SEC},
        thin=dict(interior=thin(joist, 50, 1.5, "in2", small, 33), end=thin(joist, 50, 1.5, "end2", small, 33), half=thin(joist, 50, 1.5, "end2", small, 33, False)),
        full=dict(interior=full(big, 50, False, post, 33, 9.5), end=full(big, 50, True, post, 33, 9.5), tall=full(big, 50, True, post, 33, 90),
                  tallInterior=full(big, 50, False, post, 33, 90)),
        headerEnds=header_ends(joist, 50, 1.625),
        clip=clip(big, 50, 1.5, 1.5, .0566, 33),
        rupture=dict(row=rupture(2, .0451, 65, .19, 2), stepped=rupture(3, .0451, 65, .19, 3, 2, .75, .75), wide=rupture(6, .0346, 45, .164, 2)),
    )
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
