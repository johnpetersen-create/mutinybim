// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Putting existing runs on another level (#278). A run's level used to be
 * fixed when it was drawn. `set_run_level` keeps where the run is in the
 * building by default, with its slope and connections, and refuses whole when
 * anything would come apart.
 */
import { DEFAULT_SETTINGS, executeCommand, levelElevationOf, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision, type RunFitting, type RunSegment } from "../src";

const FT = 304.8;
const IN = 25.4;
const pipe = (inches: number) => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" }) as const;
const san = { id: "san-1", kind: "sanitary", name: "Sanitary" } as const;
const vent = { id: "v-1", kind: "vent", name: "Vent" } as const;
const cw = { id: "cw-1", kind: "domestic_cold_water", name: "Cold Water" } as const;

const run = (m: ModelState, c: Command) => withUpgradePolicy(() => true, () => executeCommand(m, c));
function apply(m: ModelState, cmds: readonly Command[]): ModelState {
  return cmds.reduce((cur, c) => {
    const r = run(cur, c);
    if (!r.ok) throw new Error(`${c.type}: ${r.error.message}`);
    return { ...r.model, revision: (cur.revision + 1) as Revision };
  }, m);
}
/** The refusal's words; the model passed in must be left exactly as it was. */
function refusal(m: ModelState, c: Command): string {
  const before = JSON.stringify(m.elements);
  const r = run(m, c);
  if (r.ok) throw new Error(`${c.type} was expected to be refused`);
  expect(JSON.stringify(m.elements)).toBe(before);
  return r.error.message;
}
const seg = (m: ModelState, id: string) => m.elements[id] as RunSegment;
const fit = (m: ModelState, id: string) => m.elements[id] as RunFitting;
/** Every run piece's place in the building, whatever level it is measured from. */
function places(m: ModelState): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const el of Object.values(m.elements)) {
    if (el.kind !== "run_segment" && el.kind !== "run_fitting") continue;
    const floor = levelElevationOf(m.elements, el.levelId);
    const pts = el.kind === "run_segment" ? [el.start, el.end] : [el.position, ...el.ports.map((p) => p.position)];
    out[el.id] = pts.flatMap((p) => [p.x, p.y, Math.round((p.z + floor) * 100) / 100]);
  }
  return out;
}
const issues = (m: ModelState) => validateModel(m).map((i) => i.message);

/** Three 12 ft storeys, a vent stack drawn from Level 1 to 30 ft with a branch at 28 ft, and a sloped drain on Level 2. */
function model(): ModelState {
  const at = { x: 0, y: 0 };
  return apply({ modelId: "m278", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 12 * FT },
    { type: "create_level", levelId: "L3", name: "Level 3", elevationMm: 24 * FT },
    { type: "create_level", levelId: "L20", name: "Level 20", elevationMm: 228 * FT },
    { type: "route_run", idPrefix: "stk", levelId: "L1", domain: "pipe", system: vent, size: pipe(3), elevationMm: 1 * FT, points: [at, { ...at, elevationMm: 32 * FT }] },
    { type: "route_run", idPrefix: "br", levelId: "L1", domain: "pipe", system: vent, size: pipe(2), elevationMm: 28 * FT, points: [at, { x: 6 * FT, y: 0 }], from: { kind: "run_branch", segmentId: "stk-s3" }, slopeInPerFt: 0 },
    { type: "route_run", idPrefix: "bd", levelId: "L2", domain: "pipe", system: san, size: pipe(4), elevationMm: -1 * FT, points: [{ x: 0, y: 20 * FT }, { x: 20 * FT, y: 20 * FT }, { x: 20 * FT, y: 40 * FT }], slopeInPerFt: 0.25, flow: "with_points" },
    { type: "route_run", idPrefix: "cw", levelId: "L1", domain: "pipe", system: cw, size: { ...pipe(1), material: "copper" }, elevationMm: 9 * FT, points: [{ x: 0, y: 60 * FT }, { x: 20 * FT, y: 60 * FT }] },
  ] as Command[]);
}

describe("set_run_level puts an existing run on another level (#278)", () => {
  it("keeps where a connected upper stack section is, with its joints and its branch", () => {
    const m = model();
    expect(seg(m, "stk-s3").start.z).toBeCloseTo(24 * FT, 1);
    const next = apply(m, [{ type: "set_run_level", ids: ["stk-s3"], levelId: "L3" }]);
    const top = seg(next, "stk-s3");
    expect(top.levelId).toBe("L3");
    expect([top.start.z, top.end.z].map((z) => Math.round(z))).toEqual([0, Math.round(8 * FT)]);
    // The branch fitting is hosted on it, so it went too; the branch pipe stayed on Level 1.
    expect(fit(next, "br-f1").levelId).toBe("L3");
    expect(seg(next, "br-s1").levelId).toBe("L1");
    expect(seg(next, "stk-s2").levelId).toBe("L1");
    expect(top.links).toEqual(seg(m, "stk-s3").links);
    expect(places(next)).toEqual(places(m));
    expect(issues(next)).toEqual(issues(m));
  });

  it("keeps a drain's fall and takes the elbow between two named pieces", () => {
    const m = model();
    const next = apply(m, [{ type: "set_run_level", ids: ["bd-s1", "bd-s2"], levelId: "L1" }]);
    for (const id of ["bd-s1", "bd-s2"]) {
      expect(seg(next, id).levelId).toBe("L1");
      expect(seg(next, id).start.z - seg(next, id).end.z).toBeCloseTo(seg(m, id).start.z - seg(m, id).end.z, 2);
    }
    expect(fit(next, "bd-f1").levelId).toBe("L1");
    expect(places(next)).toEqual(places(m));
    expect(issues(next)).toEqual(issues(m));
  });

  it("goes back to exactly what it was", () => {
    const m = model();
    const back = apply(m, [{ type: "set_run_level", ids: ["bd-s1", "bd-s2"], levelId: "L3" }, { type: "set_run_level", ids: ["bd-s1", "bd-s2"], levelId: "L2" }]);
    expect(seg(back, "bd-s1").start).toEqual(seg(m, "bd-s1").start);
    expect(seg(back, "bd-s2").end).toEqual(seg(m, "bd-s2").end);
  });

  it("moves an unconnected run with the level change only when asked to keep its offset", () => {
    const m = model();
    const kept = apply(m, [{ type: "set_run_level", ids: ["cw-s1"], levelId: "L2" }]);
    expect(places(kept)["cw-s1"]).toEqual(places(m)["cw-s1"]);
    expect(seg(kept, "cw-s1").start.z).toBeCloseTo(-3 * FT, 1);
    const moved = apply(m, [{ type: "set_run_level", ids: ["cw-s1"], levelId: "L2", keep: "offset" }]);
    expect(seg(moved, "cw-s1").start.z).toBe(seg(m, "cw-s1").start.z);
    expect(seg(moved, "cw-s1").partition?.level).toBe("Level 2");
  });

  it("moves two joined pieces together with offset, and refuses one of them alone", () => {
    const m = model();
    const both = apply(m, [{ type: "set_run_level", ids: ["bd-s1", "bd-s2"], levelId: "L3", keep: "offset" }]);
    expect(seg(both, "bd-s1").start.z).toBe(seg(m, "bd-s1").start.z);
    expect(issues(both)).toEqual(issues(m));
    expect(refusal(m, { type: "set_run_level", ids: ["bd-s1"], levelId: "L3", keep: "offset" })).toMatch(/would move 12'-0" up and come away from bd-f1/);
  });

  it("can still be extended and moved after its level changed", () => {
    const m = apply(model(), [{ type: "set_run_level", ids: ["stk-s3"], levelId: "L3" }]);
    const next = apply(m, [
      { type: "move_elements", ids: ["bd-s1", "bd-s2", "bd-f1"], delta: { x: 5 * FT, y: 0 } },
      { type: "route_run", idPrefix: "vtr", levelId: "L3", domain: "pipe", system: vent, size: pipe(3), elevationMm: 11 * FT, points: [{ x: 0, y: 0, elevationMm: 11 * FT }], from: { kind: "run_end", elementId: "stk-s3", port: "end" } },
    ] as Command[]);
    expect(issues(next)).toEqual(issues(m));
  });

  it("refuses whole, changing nothing", () => {
    const m = model();
    expect(refusal(m, { type: "set_run_level", ids: ["cw-s1"], levelId: "L1" })).toMatch(/already on Level 1/);
    expect(refusal(m, { type: "set_run_level", ids: ["cw-s1", "L2"], levelId: "L2" })).toMatch(/isn't a run piece/);
    expect(refusal(m, { type: "set_run_level", ids: ["cw-s1"], levelId: "nope" })).toMatch(/nope/);
    expect(refusal(m, { type: "set_run_level", ids: ["br-f1"], levelId: "L3" })).toMatch(/sits on stk-s3 and stays on its level/);
    expect(refusal(m, { type: "set_run_level", ids: ["bd-s1", "cw-s1"], levelId: "L20" })).toMatch(/further than from Level/);
  });
});
