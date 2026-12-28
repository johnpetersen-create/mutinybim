/** @jest-environment node */
import assert from "node:assert/strict";
import {
  asElementId, DEFAULT_SETTINGS, executeCommand, sightlineVisibility, withUpgradePolicy,
  type Command, type ModelState, type MepSystem, type RunSegment,
} from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-pack";
import { OUTER_DIAMETER_KEY } from "@permitzip/bim-pack/runtime";
import { qty } from "@permitzip/bim-units";
import { CIVIL_PACK } from "../src/pack";
import { CIVIL_SITE_CONSTRAINTS_READ, CIVIL_SITE_EVIDENCE_PINS_READ } from "../src/site-constraints";
import { gradingSurfaceRecord } from "../src/surfaces";
import { UTILITY_SERVICE } from "../src/utility-catalog";
import { BETWEEN_SAMPLE_OFFSETS_MM, BETWEEN_SAMPLE_SPAN_MM, betweenSampleInterval } from "./fixtures/between-samples";

const datum = "Synthetic datum";
const level = asElementId("L1");
const surfaceId = asElementId("gs-between-samples");
const mainId = asElementId("pipe");
const systemId = asElementId("water");
const set = PackSet.create([CIVIL_PACK]);
const base = { version: 1, authoredRev: {} };
const span = BETWEEN_SAMPLE_SPAN_MM;
type Interval = ReturnType<typeof betweenSampleInterval>;
type Ground = "ditch" | "hole" | "flat";

function model(modelId: string, commands: readonly Command[]): ModelState {
  let head: ModelState = { modelId, revision: 0 as ModelState["revision"], settings: DEFAULT_SETTINGS, elements: {}, connections: [] };
  for (const cmd of commands) {
    const next = withUpgradePolicy(() => true, () => executeCommand(head, cmd));
    if (!next.ok) throw new Error(`${cmd.type}: ${next.error.message}`);
    head = next.model;
  }
  return head;
}

const levelCommand = { type: "create_level", levelId: level, name: "Ground", elevationMm: 0 } as const;
const length = (value: number) => qty("length", value, "mm");

function coverModel(open: Interval, ground: Ground, reversed: boolean) {
  const head = model("between-samples-cover", [levelCommand, { type: "set_site_crs", crs: { verticalDatum: datum } }]);
  const { startMm, endMm, middleMm } = open;
  // Crown at 0 mm; flat cover 1,400 mm, ditch-bottom cover 800 mm. The
  // harmless twin has the same stations and faces, but no dip.
  const stations = [-100, startMm, middleMm, endMm, span + 100];
  const points = stations.flatMap((x, i) => [-100, 100].map((y, j) => ({
    id: `p${i}-${j}`, easting: length(x), northing: length(y),
    elevation: length(ground === "ditch" && x === middleMm ? 800 : 1_400),
  })));
  const faces = stations.slice(1).flatMap((_, i) =>
    ground === "hole" && (i === 1 || i === 2) ? []
      : [{ a: 2 * i, b: 2 * i + 2, c: 2 * i + 3 }, { a: 2 * i, b: 2 * i + 3, c: 2 * i + 1 }]);
  const tin = gradingSurfaceRecord(surfaceId, {
    id: surfaceId, name: "Synthetic strip", role: "proposed",
    linearUnit: "mm", sourceLinearUnit: "millimeter", points, faces,
  }, { levelId: level, levelName: "Ground" });
  const system: MepSystem = { ...base, kind: "mep_system", id: systemId, domain: "pipe", systemKind: UTILITY_SERVICE.water, name: "Water" };
  const p = (x: number) => ({ x, y: 0, z: -100 });
  const pipe: RunSegment = {
    ...base, id: mainId, kind: "run_segment", domain: "pipe", systemId, levelId: level,
    start: p(reversed ? span : 0), end: p(reversed ? 0 : span),
    size: { shape: "pipe", nominalMm: 150, material: "pvc" }, links: {}, branches: [], flow: 0,
    values: { [OUTER_DIAMETER_KEY]: 200 },
  };
  return { ...head, elements: { ...head.elements, [tin.id]: tin, [system.id]: system, [pipe.id]: pipe } };
}

function cover(head: ModelState, stepMm: number) {
  const pins = CIVIL_SITE_EVIDENCE_PINS_READ.run(head, ["site", surfaceId, mainId, level, systemId]);
  if (!Array.isArray(pins) || pins.some((pin) => !pin)) throw new Error("Missing fixture evidence");
  const [site, surface, segment, hostLevel, system] = pins;
  const result = withPackSet(set, () => CIVIL_SITE_CONSTRAINTS_READ.run(head, { site, datum, rules: [{
    id: "sampled", kind: "sampled_utility_cover", basis: datum, surface, segment, level: hostLevel, system, stepMm, minimumMm: 1_000,
  }] }));
  if (!("rows" in result) || !result.rows[0]) throw new Error("Missing site-constraint row");
  const row = result.rows[0];
  if (row.criterion.kind !== "sampled_utility_cover") throw new Error("Wrong constraint receipt");
  assert.equal(row.criterion.stepMm, stepMm);
  return row;
}

function sightlineModel(open: Interval, closed: boolean) {
  const wall = (wallId: string, a: number, b: number, y: number) => ({
    wallId, start: { x: a, y }, end: { x: b, y }, heightMm: 4_000, thicknessMm: 20,
  });
  return model("between-samples-sightline", [levelCommand, {
    type: "add_architecture", levelId: level, openings: [], rooms: [], casework: [],
    walls: [wall("target", -3_000, 5_000, 4_000), ...(closed
      ? [wall("screen-closed", -4_000, 8_000, 0)]
      : [wall("screen-west", -4_000, open.startMm, 0), wall("screen-east", open.endMm, 8_000, 0)])],
  }]);
}

for (const offset of BETWEEN_SAMPLE_OFFSETS_MM) {
  const open = betweenSampleInterval(offset);
  test(`Civil sampled cover preserves native scope for a ditch or a hole at ${offset} mm`, () => {
    for (const reverse of [false, true]) {
      for (const ground of ["ditch", "hole", "flat"] as const) {
        const head = coverModel(open, ground, reverse);
        const coarse = cover(head, 1_000);
        // Stations 0, 1000, ... 4000 all lie outside both 600 mm intervals.
        // Characterize the finite-sampling API, not a continuous guarantee. Revise
        // this expectation if the contract becomes exact or refuses unresolved spans.
        assert.equal(coarse.status, "meets");
        assert.match(coarse.message, /sampled cover/i);
        assert.deepEqual(coarse.measurements, { minimumCoverMm: 1_400, outerDiameterMm: 200, checkedSamples: 5 });
        const fine = cover(head, 50);
        if (ground === "hole") {
          assert.equal(fine.status, "unresolved");
          assert.match(fine.message, /requested samples/);
          assert.equal(fine.measurements, undefined);
        } else {
          assert.equal(fine.status, ground === "ditch" ? "does_not_meet" : "meets");
          assert.equal(fine.measurements?.checkedSamples, 81);
          assert.ok(Math.abs((fine.measurements?.minimumCoverMm ?? Infinity) - (ground === "ditch" ? 800 : 1_400)) < 1e-6);
        }
      }
    }
  });

  test(`kernel sightline counts finite rays for a slit at ${offset} mm`, () => {
    const head = sightlineModel(open, false);
    // Similar triangles: at the screen midpoint the coarse face columns
    // project near x=0,1000,2000,3000; the independent critical ray is near
    // x=2000 (eye X already inside the target span). The fine face grid includes x near 250 and 2750, inside the slits.
    const query = { eye: { x: 2_000, y: -4_000, z: 2_000 }, targets: ["target"] };
    const coarse = sightlineVisibility(head, { ...query, samplesPerSide: 4 });
    assert.equal(coarse.verdict, "hidden");
    assert.equal(coarse.rays, 21);
    assert.equal(coarse.targets[0]?.visibleSamples, 0);
    const fine = sightlineVisibility(head, { ...query, samplesPerSide: 8 });
    assert.equal(fine.verdict, "partly_visible");
    assert.equal(fine.rays, 73);
    assert.ok((fine.targets[0]?.visibleSamples ?? 0) > 0);
    const closed = sightlineVisibility(sightlineModel(open, true), { ...query, samplesPerSide: 8 });
    assert.equal(closed.verdict, "hidden");
    assert.equal(closed.targets[0]?.visibleSamples, 0);
    const missing = sightlineVisibility(head, { ...query, targets: ["missing"] });
    assert.equal(missing.verdict, "unmeasured");
    assert.deepEqual(missing.unmeasured, ["missing"]);
    assert.equal(missing.rays, 0);
  });
}
