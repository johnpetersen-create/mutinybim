#!/usr/bin/env python3
# SPDX-License-Identifier: Apache-2.0
"""Check a Station 9 heavy-tier run against expected.json. Standard library only.

  python3 check.py <out-dir> [--compile-only] [--json <results.json>]

<out-dir> holds compile-summary.json (from compile.mts) and, unless --compile-only, the EnergyPlus outputs
eplusout.end, eplusout.err and eplusout.eio. eplus.zones-sized also reads station9.epJSON, which must match the
summary's epJSON sha256.

Exit codes, as the fast tier: 0 every check passed or failed as recorded; 1 a check failed that should pass;
2 a recorded known gap now passes (update expected.json and ../../answers.json); 3 setup error.
"""
import hashlib
import json
import re
from collections import Counter
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
argv = sys.argv[1:]
json_out = None
if "--json" in argv:
    i = argv.index("--json")
    json_out = argv[i + 1] if i + 1 < len(argv) else None
    del argv[i:i + 2]
args = [a for a in argv if not a.startswith("--")]
compile_only = "--compile-only" in argv
if not args:
    print(__doc__)
    sys.exit(3)
out = Path(args[0])
expected = json.loads((HERE / "expected.json").read_text())
try:
    summary = json.loads((out / "compile-summary.json").read_text())
except OSError as e:
    print(f"SETUP ERROR: {e}")
    sys.exit(3)


def eplus_files():
    try:
        return ((out / "eplusout.end").read_text(errors="replace"), (out / "eplusout.err").read_text(errors="replace"),
                (out / "eplusout.eio").read_text(errors="replace"))
    except OSError as e:
        print(f"SETUP ERROR: EnergyPlus outputs missing ({e})")
        sys.exit(3)


end = err = eio = ""
if not compile_only:
    end, err, eio = eplus_files()


def sizing_rows():
    """Zone Sizing Information rows as dicts keyed by the eio header's column names."""
    header = None
    rows = []
    for line in eio.splitlines():
        if line.startswith("! <Zone Sizing Information>"):
            header = [h.strip() for h in line.split(",")[1:]]
        elif line.strip().startswith("Zone Sizing Information,") and header:
            cells = [c.strip() for c in line.split(",")[1:]]
            rows.append(dict(zip(header, cells)))
    return rows


def measure(cid):
    """Return the measured value for a check id."""
    if cid == "compile.validator":
        return summary["validateOk"]
    if cid == "compile.zones":
        return summary["zones"]
    if cid == "compile.counts":
        return {k: summary[k] for k in ("surfaces", "fenestration", "doors")}
    if cid == "compile.bay-doors":
        return summary["bayDoorsInEpJson"]
    if cid == "eplus.version":
        m = re.search(r"EnergyPlus, Version [0-9.]+-[0-9a-f]+", err)
        return m.group(0) if m else None
    if cid == "eplus.completed":
        return "Completed Successfully" if "Completed Successfully" in end else end.strip()[:80]
    if cid == "eplus.severe":
        m = re.search(r"(\d+) Severe Errors", end)
        return int(m.group(1)) if m else None
    if cid == "eplus.severe-messages":
        return severe_messages()
    if cid == "eplus.zones-sized":
        return zone_coverage()
    if cid == "eplus.bay-heating-load":
        zone = str(summary.get("bayZone") or "").upper()
        for r in sizing_rows():
            if r.get("Zone Name", "").upper() == zone and r.get("Load Type") == "Heating":
                return float(r["Calc Des Load {W}"])
        return None
    raise KeyError(cid)


def zone_coverage():
    """How many of the epJSON's zones have exactly one heating and one cooling sizing row, and how many rows don't
    fit (a zone the epJSON lacks, a duplicate or another load type). The epJSON is bound to the compile summary by
    its sha256, so a run can't swap in a smaller model."""
    try:
        text = (out / "station9.epJSON").read_bytes()
    except OSError:
        return None
    if hashlib.sha256(text).hexdigest() != summary["epJsonSha256"]:
        return "station9.epJSON does not match the compile summary's sha256"
    zones = {z.upper() for z in json.loads(text).get("Zone", {})}
    rows = Counter((r.get("Zone Name", "").upper(), r.get("Load Type")) for r in sizing_rows())
    once = sum(1 for z in zones if rows[(z, "Heating")] == 1 and rows[(z, "Cooling")] == 1)
    other = sum(n for (z, t), n in rows.items() if z not in zones or t not in ("Heating", "Cooling")) + \
        sum(n - 1 for (z, t), n in rows.items() if z in zones and t in ("Heating", "Cooling") and n > 1)
    return {"zones": len(zones), "sizedOnceForHeatingAndCooling": once, "otherRows": other}


def severe_messages():
    """The text of each severe error in eplusout.err, without the '** Severe  **' prefix, sorted."""
    return sorted(re.sub(r"\s+", " ", line.split("**", 2)[2]).strip() for line in err.splitlines() if re.match(r"\s*\*\* Severe\s+\*\*", line))


def same(a, b, c):
    if isinstance(b, float) and a is not None:
        return abs(a - b) <= c.get("relTol", 0) * abs(b)
    return a == b


results = []
for c in expected["checks"]:
    cid = c["id"]
    if compile_only and cid.startswith("eplus."):
        results.append((cid, "SKIP", "compile-only run"))
        continue
    got = measure(cid)
    if "target" in c:  # a known gap: the target is what should be true, expect is what main gives today
        if got == c["target"]:
            outcome = "XPASS"
        elif got == c["expect"]:
            outcome = "XFAIL"
        else:
            outcome = "FAIL"
        detail = f"{got} (target {c['target']}, recorded {c['expect']}; known gap)"
    elif "allowed" in c:  # every severe message must be one recorded here, as often as recorded
        left = list(c["allowed"])
        extra = [m for m in got if not (m in left and not left.remove(m))]
        reported = measure("eplus.severe")
        outcome = "PASS" if not extra and reported == len(got) else "FAIL"
        detail = f"{len(got)} severe, {len(extra)} not recorded" + (f": {extra[0][:120]}" if extra else "")
        if reported != len(got):
            detail += f" (eplusout.end reports {reported}, eplusout.err contains {len(got)})"
    elif "max" in c:
        outcome = "PASS" if got is not None and got <= c["max"] else "FAIL"
        detail = f"{got} (max {c['max']})"
    else:
        if same(got, c["expect"], c):
            outcome = "PASS"
        elif "gapClosed" in c and same(got, c["gapClosed"], c):
            outcome = "XPASS"
        else:
            outcome = "FAIL"
        detail = f"{got} (expected {c['expect']}" + (f", or {c['gapClosed']} once the gap closes" if "gapClosed" in c else "") + ")"
    results.append((cid, outcome, detail))

print(f"\nStation 9 heavy tier, EnergyPlus job{' (compile only)' if compile_only else ''}; model {summary['modelSha256'][:12]}, epJSON {summary['epJsonSha256'][:12]}\n")
for cid, o, d in results:
    print(f"  {o:5s} {cid:24s} {d}")
n = {k: sum(1 for r in results if r[1] == k) for k in ("PASS", "XFAIL", "FAIL", "XPASS", "SKIP")}
print(f"\n  {n['PASS']} pass, {n['XFAIL']} known gaps, {n['FAIL']} fail, {n['XPASS']} gaps now passing, {n['SKIP']} skipped\n")
code = 1 if n["FAIL"] else 2 if n["XPASS"] else 0
if json_out:
    Path(json_out).write_text(json.dumps({
        "benchmark": "station-9", "job": "heavy.five-door-energyplus", "compileOnly": compile_only, "exit": code,
        "modelSha256": summary["modelSha256"], "epJsonSha256": summary["epJsonSha256"],
        "eplusVersion": None if compile_only else measure("eplus.version"),
        "severeLines": None if compile_only else severe_messages(),
        "counts": n, "results": [{"id": c, "outcome": o, "detail": d} for c, o, d in results],
        "compile": {k: summary.get(k) for k in ("zones", "surfaces", "fenestration", "doors", "bayZone", "bayDoors", "bayDoorsInEpJson", "validateOk")},
    }, indent=2) + "\n")
sys.exit(code)
