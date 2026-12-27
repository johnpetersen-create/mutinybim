# SPDX-License-Identifier: Apache-2.0
"""Mutation tests for check.py's severe-error and zone-sizing checks, on made-up EnergyPlus outputs. Standard library only.

  python3 benchmarks/station-9/heavy/energyplus/test-check.py

Each case writes a fake out-dir (compile summary, eplusout.end/.err/.eio, and for the zone cases station9.epJSON),
runs check.py on it and asserts the outcome of the rows under test only. Exit 0 when every case behaves.
"""
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import json
import subprocess
import sys

HERE = Path(__file__).resolve().parent
EXPECTED = json.loads((HERE / "expected.json").read_text())
RECORDED = next(c for c in EXPECTED["checks"] if c["id"] == "eplus.severe-messages")["allowed"][0]
VERSION = next(c for c in EXPECTED["checks"] if c["id"] == "eplus.version")["expect"]
failures = 0


def run(severes, reported=None):
    if reported is None:
        reported = len(severes)
    with TemporaryDirectory() as d:
        out = Path(d)
        (out / "compile-summary.json").write_text(json.dumps({
            "modelSha256": "0" * 64, "epJsonSha256": "0" * 64, "validateOk": True, "zones": 55,
            "surfaces": 364, "fenestration": 88, "doors": 46, "bayDoorsInEpJson": 1, "bayZone": "Z"}))
        (out / "eplusout.end").write_text(f"EnergyPlus Completed Successfully-- 0 Warning; {reported} Severe Errors; Elapsed Time=00hr 00min  1.00sec\n")
        err = [f"Program Version,{VERSION}, YMD=2026.12.03 21:37"]
        for s in severes:
            err += [f"   ** Severe  ** {s}", "   **   ~~~   ** a continuation line, not a new severe"]
        err += [f"   ************* EnergyPlus Completed Successfully-- 0 Warning; {len(severes)} Severe Errors"]
        (out / "eplusout.err").write_text("\n".join(err) + "\n")
        (out / "eplusout.eio").write_text("")
        p = subprocess.run([sys.executable, "-I", str(HERE / "check.py"), str(out), "--json", str(out / "r.json")], capture_output=True, text=True)
        r = json.loads((out / "r.json").read_text())
        return {x["id"]: x["outcome"] for x in r["results"]}, r.get("severeLines"), p.returncode


def case(name, severes, want_count, want_messages, reported=None):
    global failures
    rows, lines, rc = run(severes, reported)
    bad = [f"{k} {rows.get(k)}, wanted {v}" for k, v in (("eplus.severe", want_count), ("eplus.severe-messages", want_messages)) if rows.get(k) != v]
    if lines is None or len(lines) != len(severes):
        bad.append(f"results.json severeLines {lines!r}")
    failures += bool(bad)
    print(f"{'ok  ' if not bad else 'FAIL'} {name}" + (f": {'; '.join(bad)}" if bad else ""))


case("the recorded severe", [RECORDED], "PASS", "PASS")
case("no severe", [], "PASS", "PASS")
case("end file reports a severe missing from the log", [], "PASS", "FAIL", reported=1)
case("end file reports zero but the log contains the recorded severe", [RECORDED], "PASS", "FAIL", reported=0)
case("a different severe at the same count", ["GetSurfaceData: Surface X has a zero-area polygon."], "PASS", "FAIL")
case("the recorded severe plus another", [RECORDED, "SizingManager: a zone has no design day."], "FAIL", "FAIL")
case("the recorded severe twice", [RECORDED, RECORDED], "FAIL", "FAIL")
case("the recorded text with a changed count", [RECORDED.replace("There are 1 ", "There are 2 ")], "PASS", "FAIL")


# eplus.zones-sized: each epJSON zone needs exactly one heating and one cooling row, and nothing else.
HEADER = "! <Zone Sizing Information>, Zone Name, Load Type, Calc Des Load {W}, User Des Load {W}, Calc Des Air Flow Rate {m3/s}"
ZONES = [f"Zone_{100 + i}_s9ac-space-L1-{100 + i}" for i in range(55)]


def run_zones(rows, zones=ZONES, tamper=False, no_epjson=False):
    with TemporaryDirectory() as d:
        out = Path(d)
        ep = json.dumps({"Zone": {z: {} for z in zones}}).encode()
        sha = hashlib.sha256(ep).hexdigest()
        if not no_epjson:
            (out / "station9.epJSON").write_bytes(ep + (b" " if tamper else b""))
        (out / "compile-summary.json").write_text(json.dumps({
            "modelSha256": "0" * 64, "epJsonSha256": sha, "validateOk": True, "zones": len(zones),
            "surfaces": 364, "fenestration": 88, "doors": 46, "bayDoorsInEpJson": 1, "bayZone": "Z"}))
        (out / "eplusout.end").write_text("EnergyPlus Completed Successfully-- 0 Warning; 0 Severe Errors\n")
        (out / "eplusout.err").write_text(f"Program Version,{VERSION}\n")
        (out / "eplusout.eio").write_text("\n".join([HEADER] + [f" Zone Sizing Information, {z.upper()}, {t}, 100.0, 120.0, 0.01" for z, t in rows]) + "\n")
        subprocess.run([sys.executable, "-I", str(HERE / "check.py"), str(out), "--json", str(out / "r.json")], capture_output=True, text=True)
        r = json.loads((out / "r.json").read_text())
        return next(x["outcome"] for x in r["results"] if x["id"] == "eplus.zones-sized")


def zcase(name, want, rows, **kw):
    global failures
    got = run_zones(rows, **kw)
    failures += got != want
    print(f"{'ok  ' if got == want else 'FAIL'} {name}" + ("" if got == want else f": eplus.zones-sized {got}, wanted {want}"))


FULL = [(z, t) for z in ZONES for t in ("Cooling", "Heating")]
zcase("every zone sized once for heating and cooling", "PASS", FULL)
zcase("one zone's heating row dropped", "FAIL", [r for r in FULL if r != (ZONES[7], "Heating")])
zcase("one zone dropped, another doubled: still 110 rows", "FAIL", [r for r in FULL if r[0] != ZONES[7]] + [(ZONES[3], "Cooling"), (ZONES[3], "Heating")])
zcase("a row for a zone the epJSON lacks", "FAIL", FULL + [("Zone_999_elsewhere", "Heating")])
zcase("a 56th zone in the epJSON with no rows", "FAIL", FULL, zones=ZONES + ["Zone_999_s9ac-space-L2-999"])
zcase("an epJSON that doesn't match the summary's sha", "FAIL", FULL, tamper=True)
zcase("no epJSON in the out-dir", "FAIL", FULL, no_epjson=True)

print("\nall check.py cases behave as expected" if not failures else f"\n{failures} check.py case(s) misbehaved")
sys.exit(1 if failures else 0)
