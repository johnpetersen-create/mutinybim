/**
 * @jest-environment node
 *
 * `trim_extend_runs` with `mode: "axis"`: a vertical run (a vent riser, a
 * stack) trims and extends along its own axis, and trims back to a takeoff
 * hosted on it. The real case: a 3 in. PVC vent-through-roof riser with a
 * header tee partway up and a capped dead leg below the tee (IPC 905.2 wants
 * vents to drain back, so the leg is trimmed back to the tee).
 */
import {
  DEFAULT_SETTINGS,
  applyChangeset,
  canonicalJson,
  planCommit,
  validateModel,
  withUpgradePolicy,
  type Changeset,
  type Command,
  type CommandRequest,
  type ModelState,
  type RunFitting,
  type RunSegment,
} from "../src";
import { hostedPipeLayout } from "../src/routing/pipe/run-checks";

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-16T00:00:00.000Z";
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent 1" };
const PIPE3 = { shape: "pipe" as const, nominalMm: 3 * IN, material: "pvc" as const };
const PIPE2 = { shape: "pipe" as const, nominalMm: 2 * IN, material: "pvc" as const };

let seq = 0;
class TestModel {
  head: ModelState;
  readonly log: Changeset[] = [];
  constructor(id: string) {
    this.head = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  }
  submit(command: Command) {
    seq += 1;
    const base = this.head.revision;
    const req: CommandRequest = {
      idempotencyKey: `axis-${seq}`,
      baseRevision: base,
      actor: { id: "engineer", name: "Engineer", kind: "human" },
      command,
      clientSessionId: "trim-axis",
    };
    const decision = withUpgradePolicy(
      () => true,
      () => planCommit(this.head, this.log.filter((cs) => cs.revision > base), req, NOW, this.log),
    );
    if (decision.ok) {
      expect(canonicalJson(applyChangeset(this.head, decision.changeset))).toBe(canonicalJson(decision.model));
      this.head = decision.model;
      this.log.push(decision.changeset);
    }
    return decision;
  }
  ok(command: Command): Changeset {
    const d = this.submit(command);
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    return d.changeset;
  }
  refused(command: Command): string {
    const before = this.head;
    const d = this.submit(command);
    if (d.ok) throw new Error(`expected ${command.type} to be refused`);
    expect(this.head).toBe(before);
    return d.error.message;
  }
  seg(id: string): RunSegment {
    const el = this.head.elements[id];
    if (el?.kind !== "run_segment") throw new Error(`${id} is not a run segment`);
    return el;
  }
  fitting(id: string): RunFitting | undefined {
    const el = this.head.elements[id];
    return el?.kind === "run_fitting" ? el : undefined;
  }
  fittings(): RunFitting[] {
    return Object.values(this.head.elements).filter((e): e is RunFitting => e.kind === "run_fitting");
  }
}

/** A VTR riser drawn top-down from 20 ft to a capped foot at 6 ft, with a header tee at 10 ft running 10 ft east. */
function vtr(id: string, header: typeof PIPE3 | typeof PIPE2 | null = PIPE3, capFoot = true): TestModel {
  const m = new TestModel(id);
  m.ok({
    type: "route_run",
    idPrefix: "vtr",
    levelId: "lvl-1",
    domain: "pipe",
    size: PIPE3,
    system: VENT,
    elevationMm: 20 * FT,
    points: [{ x: 0, y: 0, elevationMm: 20 * FT }, { x: 0, y: 0, elevationMm: 6 * FT }],
    ...(capFoot ? { capEnd: true } : {}),
  });
  if (!header) return m;
  m.ok({
    type: "route_run",
    idPrefix: "hdr",
    levelId: "lvl-1",
    domain: "pipe",
    size: header,
    system: VENT,
    elevationMm: 10 * FT,
    from: { kind: "run_branch", segmentId: "vtr-s1" },
    points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }],
  });
  return m;
}

const axis = (extra: Partial<Extract<Command, { type: "trim_extend_runs" }>>): Command => ({ type: "trim_extend_runs", mode: "axis", primaryId: "vtr-s1", idPrefix: "trim", ...extra });

describe("trim_extend_runs mode axis: a vertical run along its own axis", () => {
  it("builds the VTR case as the kernel models it: one riser, a hosted header tee, a capped foot", () => {
    const m = vtr("vtr-shape");
    const riser = m.seg("vtr-s1");
    expect(riser.start.z).toBeCloseTo(20 * FT, 3);
    expect(riser.end.z).toBeCloseTo(6 * FT, 3);
    expect(m.fitting(riser.links.end!.elementId)?.fittingType).toBe("cap");
    expect(riser.branches).toEqual(["hdr-f1"]);
    expect(m.fitting("hdr-f1")?.host?.s).toBeCloseTo(10 * FT, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("extends the top up to a height; the takeoff stays put and keeps its place on the riser", () => {
    const m = vtr("vtr-extend-up");
    const teeAt = m.fitting("hdr-f1")!.position;
    m.ok(axis({ end: "top", toHeightMm: 24 * FT }));
    const riser = m.seg("vtr-s1");
    expect(riser.start.z).toBeCloseTo(24 * FT, 3);
    expect(riser.end.z).toBeCloseTo(6 * FT, 3);
    expect(riser.start.x).toBe(0);
    expect(riser.start.y).toBe(0);
    const tee = m.fitting("hdr-f1")!;
    expect(tee.host?.s).toBeCloseTo(14 * FT, 3);
    expect(tee.position.z).toBeCloseTo(teeAt.z, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("picks the top when the height is above the riser, with no end given", () => {
    const m = vtr("vtr-extend-auto");
    m.ok(axis({ toHeightMm: 22 * FT }));
    expect(m.seg("vtr-s1").start.z).toBeCloseTo(22 * FT, 3);
  });

  it("trims the top down by a length", () => {
    const m = vtr("vtr-trim-top");
    m.ok(axis({ end: "top", byMm: -3 * FT }));
    expect(m.seg("vtr-s1").start.z).toBeCloseTo(17 * FT, 3);
    expect(m.fitting("hdr-f1")!.host?.s).toBeCloseTo(7 * FT, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("extends and trims the capped foot; its cap moves with it", () => {
    const m = vtr("vtr-foot");
    const capId = m.seg("vtr-s1").links.end!.elementId;
    m.ok(axis({ end: "bottom", byMm: 2 * FT }));
    expect(m.seg("vtr-s1").end.z).toBeCloseTo(4 * FT, 3);
    expect(m.fitting(capId)!.position.z).toBeCloseTo(4 * FT, 3);
    expect(m.fitting(capId)!.ports[0]!.position.z).toBeCloseTo(4 * FT, 3);
    m.ok(axis({ end: "bottom", toHeightMm: 8 * FT }));
    expect(m.seg("vtr-s1").end.z).toBeCloseTo(8 * FT, 3);
    expect(m.fitting(capId)!.position.z).toBeCloseTo(8 * FT, 3);
    // The tee's station counts from the top, which did not move.
    expect(m.fitting("hdr-f1")!.host?.s).toBeCloseTo(10 * FT, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("trims the capped dead leg back to the header tee: the leg and its cap go and the tee becomes an elbow", () => {
    const m = vtr("vtr-dead-leg");
    const capId = m.seg("vtr-s1").links.end!.elementId;
    m.ok(axis({ toFittingId: "hdr-f1" }));
    const riser = m.seg("vtr-s1");
    expect(riser.start.z).toBeCloseTo(20 * FT, 3);
    expect(riser.end.z).toBeCloseTo(10 * FT, 3);
    expect(riser.branches).toEqual([]);
    expect(m.fitting(capId)).toBeUndefined();
    expect(m.fitting("hdr-f1")).toBeUndefined();
    const elbow = m.fitting(riser.links.end!.elementId)!;
    expect(elbow.fittingType).toBe("elbow");
    expect(elbow.angleDeg).toBe(90);
    expect(elbow.position.z).toBeCloseTo(10 * FT, 3);
    expect(elbow.ports.map((p) => p.link)).toEqual([
      { elementId: "vtr-s1", port: "end" },
      { elementId: "hdr-s1", port: "start" },
    ]);
    expect(m.seg("hdr-s1").links.start).toEqual({ elementId: elbow.id, port: "b" });
    expect(m.fittings().filter((f) => f.fittingType === "cap")).toEqual([]);
    expect(validateModel(m.head)).toEqual([]);
  });

  it.each([PIPE3, PIPE2])("caps the stored start without moving the $nominalMm mm header", (header) => {
    const m = vtr("vtr-top-plug", header, false);
    const before = m.fitting("hdr-f1")!.position;
    m.ok(axis({ end: "top", toFittingId: "hdr-f1", closeWith: "cap" }));
    const riser = m.seg("vtr-s1");
    const tee = m.fitting("hdr-f1")!;
    const cap = m.fitting(riser.links.start!.elementId)!;
    const layout = hostedPipeLayout(m.head.elements, riser);
    const span = layout.spans.find((s) => s.id === tee.id)!;
    expect(cap.fittingType).toBe("cap");
    expect(cap.position).toEqual(riser.start);
    expect(tee.position).toEqual(before);
    expect(tee.host?.s).toBeCloseTo(riser.start.z - 10 * FT, 3);
    expect(span.s - span.half).toBeGreaterThanOrEqual(layout.lo - 0.5);
    expect(riser.end.z).toBeCloseTo(6 * FT, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("with closeWith cap, keeps the tee and plugs the riser just past it", () => {
    const m = vtr("vtr-plug");
    const capId = m.seg("vtr-s1").links.end!.elementId;
    m.ok(axis({ toFittingId: "hdr-f1", closeWith: "cap" }));
    const riser = m.seg("vtr-s1");
    expect(riser.branches).toEqual(["hdr-f1"]);
    expect(riser.end.z).toBeLessThan(10 * FT);
    expect(riser.end.z).toBeGreaterThan(9 * FT);
    expect(riser.links.end?.elementId).toBe(capId);
    expect(m.fitting(capId)!.position.z).toBeCloseTo(riser.end.z, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("plugs past a smaller header tee instead of placing a reducing elbow, and says why when an elbow is demanded", () => {
    const m = vtr("vtr-reducing", PIPE2);
    expect(m.refused(axis({ toFittingId: "hdr-f1", closeWith: "elbow" }))).toMatch(/can't become an elbow: its branch is 2.*no reducing elbow/);
    m.ok(axis({ toFittingId: "hdr-f1" }));
    const riser = m.seg("vtr-s1");
    expect(riser.branches).toEqual(["hdr-f1"]);
    expect(m.fitting(riser.links.end!.elementId)?.fittingType).toBe("cap");
    expect(riser.end.z).toBeLessThan(10 * FT);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("caps an open foot it plugs past", () => {
    const m = vtr("vtr-open-foot", PIPE2, false);
    m.ok(axis({ end: "bottom", toFittingId: "hdr-f1", closeWith: "cap" }));
    const riser = m.seg("vtr-s1");
    const cap = m.fitting(riser.links.end!.elementId)!;
    expect(cap.fittingType).toBe("cap");
    expect(cap.ports[0]!.link).toEqual({ elementId: "vtr-s1", port: "end" });
    expect(validateModel(m.head)).toEqual([]);
  });

  it.each(["start", "end"] as const)("leaves the required duct tap clearance when plugging the %s", (end) => {
    const m = new TestModel("duct-tap");
    const base = { type: "route_run" as const, levelId: "lvl-1", domain: "duct" as const, elevationMm: 10 * FT, system: { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air" } };
    m.ok({ ...base, idPrefix: "main", size: { shape: "rect", width: 14 * IN, height: 10 * IN }, points: [{ x: 0, y: 0 }, { x: 4000, y: 0 }] });
    m.ok({ ...base, idPrefix: "side", size: { shape: "round", diameter: 8 * IN }, from: { kind: "run_branch", segmentId: "main-s1" }, points: [{ x: 2000, y: 0 }, { x: 2000, y: 2000 }] });
    const tap = m.seg("main-s1").branches[0]!;
    const before = m.fitting(tap)!.position;
    m.ok(axis({ primaryId: "main-s1", end, toFittingId: tap, closeWith: "cap" }));
    const main = m.seg("main-s1");
    expect(Math.abs(main[end].x - before.x)).toBeCloseTo(m.head.settings.tapEndClearanceMm, 3);
    expect(m.fitting(tap)!.position).toEqual(before);
    expect(m.fitting(main.links[end]!.elementId)?.fittingType).toBe("cap");
    expect(validateModel(m.head)).toEqual([]);
  });

  it("undoes as one step: the leg, the cap and the tee come back", () => {
    const m = vtr("vtr-undo");
    // Undo restores every field; only the version stamps move on.
    const unversioned = (els: ModelState["elements"]) => canonicalJson(Object.fromEntries(Object.entries(els).map(([id, el]) => [id, { ...el, version: 0 }])));
    const before = unversioned(m.head.elements);
    const cs = m.ok(axis({ toFittingId: "hdr-f1" }));
    expect(cs.revision).toBe(m.head.revision);
    m.ok({ type: "undo", revision: cs.revision });
    expect(unversioned(m.head.elements)).toBe(before);
  });
});

describe("trim_extend_runs mode axis: refusals", () => {
  it("names the takeoff a trim would cut through", () => {
    const m = vtr("vtr-cut");
    expect(m.refused(axis({ end: "bottom", toHeightMm: 12 * FT }))).toMatch(/cuts through the .*\(hdr-f1\).*toFittingId/);
  });

  it("refuses a trim past the other end", () => {
    const m = vtr("vtr-past");
    expect(m.refused(axis({ end: "top", toHeightMm: 5 * FT }))).toMatch(/passes the other end/);
  });

  it("refuses to guess between two open ends", () => {
    const m = vtr("vtr-two-open", PIPE3, false);
    expect(m.refused(axis({ byMm: -FT }))).toMatch(/Both ends .* are open: say which end to move with end: "top" or "bottom"/);
  });

  it("refuses to move an end joined to an elbow", () => {
    const m = vtr("vtr-joined");
    m.ok(axis({ toFittingId: "hdr-f1" }));
    expect(m.refused(axis({ end: "bottom", byMm: FT }))).toMatch(/bottom of the .* joins the .*; trim or extend moves an open or capped end/);
  });

  it("refuses ambiguous or misplaced options", () => {
    const m = vtr("vtr-options");
    expect(m.refused(axis({ byMm: FT, toHeightMm: 22 * FT }))).toMatch(/exactly one of toHeightMm, byMm or toFittingId/);
    expect(m.refused(axis({ byMm: FT, closeWith: "cap" }))).toMatch(/closeWith applies only/);
    expect(m.refused(axis({ toFittingId: "hdr-s1" }))).toMatch(/not a takeoff/);
    expect(m.refused(axis({ byMm: FT, targetIds: ["hdr-s1"] }))).toMatch(/takes no targetIds/);
    expect(m.refused({ type: "trim_extend_runs", mode: "single", primaryId: "hdr-s1", targetIds: ["vtr-s1"], byMm: FT })).toMatch(/byMm applies only to mode "axis"/);
  });

  it("still refuses a vertical run in a plan trim, and points at the axis mode", () => {
    const m = vtr("vtr-plan");
    expect(m.refused({ type: "trim_extend_runs", mode: "single", primaryId: "hdr-s1", targetIds: ["vtr-s1"] })).toMatch(/Cannot trim or extend vertical run .*\(mode "axis"/);
  });

  it("refuses a trim that leaves no room for a takeoff at the new end", () => {
    const m = vtr("vtr-crowded");
    expect(m.refused(axis({ end: "top", toHeightMm: 10 * FT + 5 }))).toMatch(/leaves no room for the Vent tee .*\(hdr-f1\).*toFittingId/);
  });

  it("refuses a trim shorter than the shortest straight piece", () => {
    const m = vtr("vtr-short", null);
    expect(m.refused(axis({ end: "top", toHeightMm: 6 * FT + 5 }))).toMatch(/less than the shortest straight piece/);
  });
});
