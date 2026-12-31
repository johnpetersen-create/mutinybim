/**
 * @jest-environment node
 *
 * #1176: back-to-back fixtures share one riser. A second branch routed from
 * the opposite side at the same point as an existing tee turns it into one
 * double fitting (double sanitary tee, double fixture fitting, double wye,
 * cross) instead of being refused as an overlap. Synthetic fixtures only.
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  canonicalJson,
  hostedHalfLength,
  pipeDims,
  pipeFittingBody,
  planCommit,
  resolveFitting,
  validateModel,
  type Changeset,
  type Command,
  type CommandRequest,
  type ModelState,
  type RunFitting,
  type RunSegment,
} from "@permitzip/bim-kernel";
import { installFirstPartyPacks } from "@permitzip/bim-kernel/packs";
import { PLUMBING_GAS_PACK, plumbingDiagramGraph } from "../src";

const IN = 25.4;
const NOW = () => "2026-12-16T00:00:00.000Z";
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary 1" };
const CW = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "DCW 1" };
const PVC15 = { shape: "pipe" as const, nominalMm: 1.5 * IN, material: "pvc" as const };
const PVC125 = { shape: "pipe" as const, nominalMm: 1.25 * IN, material: "pvc" as const };
const PVC2 = { shape: "pipe" as const, nominalMm: 2 * IN, material: "pvc" as const };
const PVC4 = { shape: "pipe" as const, nominalMm: 4 * IN, material: "pvc" as const };
const CU1 = { shape: "pipe" as const, nominalMm: 1 * IN, material: "copper" as const };
const CU075 = { shape: "pipe" as const, nominalMm: 0.75 * IN, material: "copper" as const };

let seq = 0;
class Model {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(id: string) {
    this.head = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  }
  /** Commit, or return the refusal's message. */
  run(command: Command): string | null {
    seq += 1;
    const base = this.head.revision;
    const req: CommandRequest = { idempotencyKey: `dbl-${seq}`, baseRevision: base, actor: { id: "e", name: "Engineer", kind: "human" }, command, clientSessionId: "dbl" };
    const d = planCommit(this.head, this.log.filter((cs) => cs.revision > base), req, NOW, this.log);
    if (!d.ok) return d.error.message;
    expect(canonicalJson(applyChangeset(this.head, d.changeset))).toBe(canonicalJson(d.model));
    this.head = d.model;
    this.log.push(d.changeset);
    return null;
  }
  ok(command: Command): void {
    const why = this.run(command);
    if (why) throw new Error(`expected ${command.type} to commit: ${why}`);
  }
  fitting(id: string): RunFitting {
    const f = this.head.elements[id];
    if (f?.kind !== "run_fitting") throw new Error(`${id} is not a fitting`);
    return f;
  }
  seg(id: string): RunSegment {
    const s = this.head.elements[id];
    if (s?.kind !== "run_segment") throw new Error(`${id} is not a segment`);
    return s;
  }
}

/** A 1½" PVC sanitary riser at the origin, and a lavatory arm leaving it east at 600 mm. */
function riserWithOneArm(id: string): Model {
  const m = new Model(id);
  m.ok({ type: "route_run", idPrefix: "riser", levelId: "lvl-1", domain: "pipe", size: PVC15, system: SAN, elevationMm: 0, points: [{ x: 0, y: 0, elevationMm: 0 }, { x: 0, y: 0, elevationMm: 1500 }] });
  m.ok({ type: "route_run", idPrefix: "lav1", levelId: "lvl-1", domain: "pipe", size: PVC125, system: SAN, elevationMm: 600, from: { kind: "run_branch", segmentId: "riser-s1" }, points: [{ x: 0, y: 0 }, { x: 300, y: 0 }] });
  return m;
}
const westArm = (extra: Partial<Extract<Command, { type: "route_run" }>> = {}): Command =>
  ({ type: "route_run", idPrefix: "lav2", levelId: "lvl-1", domain: "pipe", size: PVC125, system: SAN, elevationMm: 600, from: { kind: "run_branch", segmentId: "riser-s1" }, points: [{ x: 0, y: 0 }, { x: -300, y: 0 }], ...extra }) as Command;

describe("#1176 double fittings: back-to-back branches share one point on a run", () => {
  beforeAll(() => installFirstPartyPacks([PLUMBING_GAS_PACK]));

  it("a second lavatory arm opposite the first, at the same height, makes the sanitary tee a double sanitary tee", () => {
    const m = riserWithOneArm("dbl-santee");
    expect(m.fitting("lav1-f1").family).toBe("dwv.sanitary_tee");
    m.ok(westArm());
    const riser = m.seg("riser-s1");
    // Still one fitting on the riser, now with both branches.
    expect(riser.branches).toEqual(["lav1-f1"]);
    const f = m.fitting("lav1-f1");
    expect(f.family).toBe("dwv.double_sanitary_tee");
    expect(f.label).toBe("Double sanitary tee");
    expect(f.ports.map((p) => p.id)).toEqual(["branch", "branch_2"]);
    expect(f.ports[0]!.direction).toEqual({ x: 1, y: 0, z: 0 });
    expect(f.ports[1]!.direction.x).toBeCloseTo(-1, 6);
    expect(f.ports[1]!.link).toEqual({ elementId: "lav2-s1", port: "start" });
    expect(m.seg("lav2-s1").links.start).toEqual({ elementId: "lav1-f1", port: "branch_2" });
    expect(Object.keys(m.head.elements).filter((k) => k.startsWith("lav2-f"))).toEqual([]);
    expect(validateModel(m.head)).toEqual([]);

    // One body: a run, both branch barrels, and a face for each opening.
    const sys = m.head.elements["sys-san"];
    const rf = resolveFitting(sys?.kind === "mep_system" ? sys : null, f)!;
    const body = pipeFittingBody(m.head.elements, f, rf);
    expect(Object.keys(body.faces).sort()).toEqual(["branch", "branch_2"]);
    expect(body.faces.branch!.center.x).toBeGreaterThan(0);
    expect(body.faces.branch_2!.center.x).toBeLessThan(0);
    expect(body.lengthMm).toBeCloseTo(2 * hostedHalfLength(m.head.elements, f, rf), 6);
  });

  it("refuses an incompatible double in the branch slot and ignores choices for other slots", () => {
    const m = riserWithOneArm("dbl-choice");
    const before = m.head;
    expect(m.run(westArm({ fittings: { drain_branch_hv: { family: "dwv.double_wye" } } }))).toMatch(/double wye.*sanitary tee/i);
    expect(m.head).toBe(before);
    m.ok(westArm({ fittings: { drain_branch_hh: { family: "dwv.double_fixture_fitting" } } }));
    expect(m.fitting("lav1-f1").family).toBe("dwv.double_sanitary_tee");
  });

  it("the riser diagram names both arms of a double fitting by the fitting, leaving no unnamed branch", () => {
    const m = riserWithOneArm("dbl-diagram");
    m.ok(westArm());
    const graph = plumbingDiagramGraph(m.head.elements, { systemKinds: ["sanitary"] });
    type N = (typeof graph.roots)[number];
    const all: N[] = [];
    const walk = (n: N) => {
      all.push(n);
      n.children.forEach(walk);
    };
    graph.roots.forEach(walk);
    expect(all.filter((n) => n.name === "BRANCH")).toEqual([]);
    expect(all.some((n) => n.name === "Double sanitary tee")).toBe(true);
  });

  it("the route can ask for the long-turn double fixture fitting instead", () => {
    const m = riserWithOneArm("dbl-fixture");
    m.ok(westArm({ fittings: { drain_branch_hv: { family: "dwv.double_fixture_fitting" } } }));
    const f = m.fitting("lav1-f1");
    expect(f.family).toBe("dwv.double_fixture_fitting");
    const sys = m.head.elements["sys-san"];
    const rf = resolveFitting(sys?.kind === "mep_system" ? sys : null, f)!;
    const fixtureHalf = hostedHalfLength(m.head.elements, f, rf);
    const plain = riserWithOneArm("dbl-plain");
    plain.ok(westArm());
    const pf = plain.fitting("lav1-f1");
    const prf = resolveFitting(sys?.kind === "mep_system" ? sys : null, pf)!;
    // The longer turn takes more of the stack.
    expect(fixtureHalf).toBeGreaterThan(hostedHalfLength(plain.head.elements, pf, prf));
    expect(validateModel(m.head)).toEqual([]);
  });

  it("draws a long-turn double fitting's branches with the long-turn curve its body is sized for", () => {
    // How far down the stack each branch curve starts, over the branch's outside diameter.
    const starts = (id: string, family?: string) => {
      const m = riserWithOneArm(id);
      m.ok(westArm(family ? { fittings: { drain_branch_hv: { family } } } : {}));
      const f = m.fitting("lav1-f1");
      const sys = m.head.elements["sys-san"];
      const rf = resolveFitting(sys?.kind === "mep_system" ? sys : null, f)!;
      const curves = pipeFittingBody(m.head.elements, f, rf).tubes.filter((t) => t.rings.length > 5);
      return curves.map((t) => (f.position.z - t.rings[0]!.center.z) / pipeDims(PVC125).odMm);
    };
    expect(starts("dbl-long", "dwv.double_fixture_fitting")).toEqual([expect.closeTo(0.55, 6), expect.closeTo(0.55, 6)]);
    expect(starts("dbl-short")).toEqual([expect.closeTo(0.25, 6), expect.closeTo(0.25, 6)]);
  });

  it("taking one arm off leaves the single sanitary tee the other still needs, on the other's side", () => {
    const m = riserWithOneArm("dbl-unpair");
    m.ok(westArm());
    // Delete the first (east) arm: the west arm's opening becomes the tee's only branch.
    m.ok({ type: "delete_elements", ids: ["lav1-s1"], policy: "disconnect" });
    const f = m.fitting("lav1-f1");
    expect(f.family).toBe("dwv.sanitary_tee");
    expect(f.label).toBe("Sanitary tee");
    expect(f.ports.map((p) => p.id)).toEqual(["branch"]);
    expect(f.ports[0]!.link).toEqual({ elementId: "lav2-s1", port: "start" });
    expect(f.host?.dir?.x).toBeCloseTo(-1, 6);
    expect(m.seg("lav2-s1").links.start).toEqual({ elementId: "lav1-f1", port: "branch" });
    expect(validateModel(m.head)).toEqual([]);
    // And the east arm can be routed back in, opposite it.
    m.ok({ type: "route_run", idPrefix: "lav3", levelId: "lvl-1", domain: "pipe", size: PVC125, system: SAN, elevationMm: 600, from: { kind: "run_branch", segmentId: "riser-s1" }, points: [{ x: 0, y: 0 }, { x: 300, y: 0 }] });
    expect(m.fitting("lav1-f1").family).toBe("dwv.double_sanitary_tee");
    expect(validateModel(m.head)).toEqual([]);
  });

  it("deleting both arms takes the double fitting off the riser", () => {
    const m = riserWithOneArm("dbl-both");
    m.ok(westArm());
    m.ok({ type: "delete_elements", ids: ["lav1-s1", "lav2-s1"], policy: "disconnect" });
    expect(m.head.elements["lav1-f1"]).toBeUndefined();
    expect(m.seg("riser-s1").branches).toEqual([]);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("sliding the double fitting up the riser takes both arms with it", () => {
    const m = riserWithOneArm("dbl-slide");
    m.ok(westArm());
    const s0 = m.fitting("lav1-f1").host!.s;
    m.ok({ type: "slide_branch", tapId: "lav1-f1", s: s0 + 100 });
    const f = m.fitting("lav1-f1");
    expect(f.host!.s).toBeCloseTo(s0 + 100, 3);
    for (const id of ["lav1-s1", "lav2-s1"]) expect(m.seg(id).start.z).toBeCloseTo(f.position.z, 3);
    expect(f.ports[1]!.position.z).toBeCloseTo(f.position.z, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("dragging the riser across takes the double fitting and both arms' ends with it", () => {
    const m = riserWithOneArm("dbl-drag");
    m.ok(westArm());
    m.ok({ type: "drag_run", elementId: "riser-s1", delta: { x: 0, y: 50, z: 0 } });
    const f = m.fitting("lav1-f1");
    expect(f.position.y).toBeCloseTo(50, 3);
    expect(m.seg("lav1-s1").start.y).toBeCloseTo(50, 3);
    expect(m.seg("lav2-s1").start.y).toBeCloseTo(50, 3);
    expect(f.ports.map((p) => p.position.y)).toEqual([50, 50]);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("requires opposite riser headings even when both plan grids allow the arms", () => {
    const m = riserWithOneArm("dbl-grid");
    // Model east and working west differ from an opposite pair by 1.91 degrees.
    m.ok({ type: "set_working_angle", from: { x: 0, y: 0 }, to: { x: -300, y: 10 } });
    const before = m.head;
    const reason = m.run(westArm({ points: [{ x: 0, y: 0 }, { x: -300, y: 10 }] }));
    expect(reason).toMatch(/overlap/);
    expect(reason).not.toMatch(/bring both branches/);
    expect(m.head).toBe(before);
    m.ok(westArm());
    expect(m.fitting("lav1-f1").family).toBe("dwv.double_sanitary_tee");
  });

  it("still refuses a second branch on the same side, or one a little along the riser", () => {
    const same = riserWithOneArm("dbl-same-side");
    expect(same.run({ ...westArm(), points: [{ x: 0, y: 0 }, { x: 600, y: 0 }] } as Command)).toMatch(/overlap/);
    const square = riserWithOneArm("dbl-square");
    expect(square.run({ ...westArm(), points: [{ x: 0, y: 0 }, { x: 0, y: 300 }] } as Command)).toMatch(/overlap/);
    const offset = riserWithOneArm("dbl-offset");
    // Opposite but 40 mm higher: still an overlap, and the refusal says how to make it one double fitting.
    expect(offset.run(westArm({ elevationMm: 640 }))).toMatch(/overlap .*bring both branches into it at the same height \(they are 0'-1 9\/16" apart\) and one double sanitary tee takes both/);
    // A double fitting doesn't take a third.
    const third = riserWithOneArm("dbl-third");
    third.ok(westArm());
    expect(third.run({ ...westArm(), idPrefix: "lav3", points: [{ x: 0, y: 0 }, { x: 0, y: 300 }] } as Command)).toMatch(/overlap/);
  });

  it("refuses with the reason when the double can't take the flow (a double sanitary tee on a level drain)", () => {
    const m = new Model("dbl-level-santee");
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: PVC4, system: SAN, elevationMm: 1000, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }] });
    m.ok({ type: "route_run", idPrefix: "b1", levelId: "lvl-1", domain: "pipe", size: PVC2, system: SAN, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 2500, y: 0 }, { x: 2500, y: 1500 }] });
    expect(m.fitting("b1-f1").family).toBe("dwv.combo_wye_eighth");
    // The default double for a combination wye is the double combination wye.
    m.ok({ type: "route_run", idPrefix: "b2", levelId: "lvl-1", domain: "pipe", size: PVC2, system: SAN, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 2500, y: 0 }, { x: 2500, y: -1500 }] });
    const f = m.fitting("b1-f1");
    expect(f.family).toBe("dwv.double_combo_wye_eighth");
    expect(f.ports[1]!.direction.y).toBeCloseTo(-1, 6);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("two 45° laterals from opposite sides of a sloped drain make a double wye, both leaning upstream", () => {
    const m = new Model("dbl-wye");
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: PVC4, system: SAN, elevationMm: 1000, slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 5000, y: 0 }] });
    m.ok({ type: "route_run", idPrefix: "w1", levelId: "lvl-1", domain: "pipe", size: PVC2, system: SAN, from: { kind: "run_branch", segmentId: "main-s1", angleDeg: 45 }, points: [{ x: 2500, y: 0 }, { x: 1500, y: 1000 }] });
    m.ok({ type: "route_run", idPrefix: "w2", levelId: "lvl-1", domain: "pipe", size: PVC2, system: SAN, from: { kind: "run_branch", segmentId: "main-s1", angleDeg: 45 }, points: [{ x: 2500, y: 0 }, { x: 1500, y: -1000 }] });
    const f = m.fitting("w1-f1");
    expect(f.family).toBe("dwv.double_wye");
    const [a, b] = f.ports;
    expect(a!.direction.x).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(a!.direction.y).toBeCloseTo(Math.SQRT1_2, 2);
    expect(b!.direction.x).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(b!.direction.y).toBeCloseTo(-Math.SQRT1_2, 2);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("a water main takes a cross the same way (the rule is not drain-only)", () => {
    const m = new Model("dbl-cross");
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: CU1, system: CW, elevationMm: 2400, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] });
    m.ok({ type: "route_run", idPrefix: "n", levelId: "lvl-1", domain: "pipe", size: CU075, system: CW, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 2000, y: 0 }, { x: 2000, y: 1000 }] });
    m.ok({ type: "route_run", idPrefix: "s", levelId: "lvl-1", domain: "pipe", size: CU075, system: CW, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 2000, y: 0 }, { x: 2000, y: -1000 }] });
    expect(m.fitting("n-f1").family).toBe("pipe.water.cross");
    expect(validateModel(m.head)).toEqual([]);
  });
});
