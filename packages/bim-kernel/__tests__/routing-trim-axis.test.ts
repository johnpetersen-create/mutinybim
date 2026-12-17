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
  FITTING_FAMILY_POINT,
  fittingFamily,
  slotFor,
  systemDefault,
  type FittingFamily,
  type MepSystem,
  applyChangeset,
  canonicalJson,
  executeCommand,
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
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "../src/packs";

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

  /** The header's pieces from the riser out, and the fitting joining the riser's moved end. */
  function reducedHeader(m: TestModel) {
    const riser = m.seg("vtr-s1");
    const elbow = m.fitting(riser.links.end!.elementId)!;
    const stub = m.seg(elbow.ports.find((p) => p.id === "b")!.link!.elementId);
    const farEnd = stub.links.start?.elementId === elbow.id ? "end" : "start";
    const reducer = m.fitting(stub.links[farEnd]!.elementId)!;
    const rest = m.seg(reducer.ports.find((p) => p.link?.elementId !== stub.id)!.link!.elementId);
    return { riser, elbow, stub, reducer, rest };
  }

  it.each([undefined, "elbow"] as const)("turns a 3 in. vent riser onto its 2 in. header on a 3 in. elbow with a 3x2 reducer past it (closeWith %s)", (closeWith) => {
    const m = vtr(`vtr-reducing-${closeWith ?? "auto"}`, PIPE2);
    const capId = m.seg("vtr-s1").links.end!.elementId;
    const dry = withUpgradePolicy(() => true, () => executeCommand(m.head, axis({ toFittingId: "hdr-f1", ...(closeWith ? { closeWith } : {}) })));
    const said = dry.ok ? (dry.summary ?? []).join(" | ") : dry.error.message;
    const cs = m.ok(axis({ toFittingId: "hdr-f1", ...(closeWith ? { closeWith } : {}) }));
    const { riser, elbow, stub, reducer, rest } = reducedHeader(m);
    // The dead leg is gone: the riser ends on the elbow at the tee's height, with no cap anywhere.
    expect(riser.end.z).toBeCloseTo(10 * FT, 3);
    expect(riser.branches).toEqual([]);
    expect(m.fitting(capId)).toBeUndefined();
    expect(m.fitting("hdr-f1")).toBeUndefined();
    expect(m.fittings().filter((f) => f.fittingType === "cap")).toEqual([]);
    // A plain 3 in. elbow, then a short 3 in. stub, then a 3x2 reducer onto the 2 in. header.
    expect(elbow.fittingType).toBe("elbow");
    expect(elbow.angleDeg).toBe(90);
    expect(elbow.ports.map((p) => p.size)).toEqual([PIPE3, PIPE3]);
    expect(stub.size).toEqual(PIPE3);
    expect(reducer.fittingType).toBe("transition");
    expect(reducer.ports.map((p) => p.size.shape === "pipe" && p.size.nominalMm).sort()).toEqual([2 * IN, 3 * IN].sort());
    expect(rest.size).toEqual(PIPE2);
    const stubLength = Math.hypot(stub.end.x - stub.start.x, stub.end.y - stub.start.y, stub.end.z - stub.start.z);
    expect(stubLength).toBeLessThanOrEqual(12 * IN);
    // The header's far end didn't move.
    expect(rest.end.x).toBeCloseTo(10 * FT, 3);
    expect(cs.revision).toBe(m.head.revision);
    expect(said).toMatch(/back to the Vent tee \(2" PVC\)/);
    expect(said).toMatch(/3" PVC by 2" PVC reducer/);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("undoes the reducing trim as one step: the leg, its cap, the tee and the 2 in. header come back", () => {
    const m = vtr("vtr-reducing-undo", PIPE2);
    // Undo restores every field; the version and authored-revision stamps move on (the reducer step authored the header's size).
    const unversioned = (els: ModelState["elements"]) => canonicalJson(Object.fromEntries(Object.entries(els).map(([id, el]) => [id, { ...el, version: 0, authoredRev: {} }])));
    const before = unversioned(m.head.elements);
    const cs = m.ok(axis({ toFittingId: "hdr-f1" }));
    m.ok({ type: "undo", revision: cs.revision });
    expect(unversioned(m.head.elements)).toBe(before);
  });

  it("on a pressure system, auto still plugs past a smaller takeoff, and closeWith elbow places the reducer", () => {
    const water = { id: "sys-hw", kind: "heating_water_supply" as const, name: "HWS" };
    const CU3 = { shape: "pipe" as const, nominalMm: 3 * IN, material: "copper" as const };
    const CU2 = { shape: "pipe" as const, nominalMm: 2 * IN, material: "copper" as const };
    const build = (id: string) => {
      const m = new TestModel(id);
      m.ok({ type: "route_run", idPrefix: "vtr", levelId: "lvl-1", domain: "pipe", size: CU3, system: water, elevationMm: 20 * FT, points: [{ x: 0, y: 0, elevationMm: 20 * FT }, { x: 0, y: 0, elevationMm: 6 * FT }], capEnd: true });
      m.ok({ type: "route_run", idPrefix: "hdr", levelId: "lvl-1", domain: "pipe", size: CU2, system: water, elevationMm: 10 * FT, from: { kind: "run_branch", segmentId: "vtr-s1" }, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }] });
      return m;
    };
    const auto = build("hw-auto");
    auto.ok(axis({ toFittingId: "hdr-f1" }));
    expect(auto.seg("vtr-s1").branches).toEqual(["hdr-f1"]);
    expect(auto.fitting(auto.seg("vtr-s1").links.end!.elementId)?.fittingType).toBe("cap");
    const elbow = build("hw-elbow");
    elbow.ok(axis({ toFittingId: "hdr-f1", closeWith: "elbow" }));
    const { elbow: el, reducer, rest } = reducedHeader(elbow);
    expect(el.fittingType).toBe("elbow");
    expect(reducer.fittingType).toBe("transition");
    expect(rest.size).toEqual(CU2);
    expect(validateModel(elbow.head)).toEqual([]);
  });

  it("uses one reducing elbow where the system's elbow family is made reducing", () => {
    const m = vtr("vtr-reducing-elbow", PIPE2);
    const slot = slotFor("elbow", [PIPE3], { angleDeg: 90, gravity: false });
    const plain = systemDefault(m.head.elements["sys-vent"] as MepSystem, slot, PIPE3);
    const base = fittingFamily(plain.family);
    if (!base) throw new Error(`no elbow family ${plain.family}`);
    const REDUCING: FittingFamily = { ...base, id: "zzre.reducing_elbow", name: "Reducing elbow", reducing: true };
    const ADDON = definePack({ id: "zzre", name: "Reducing elbow test add-on", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(FITTING_FAMILY_POINT, [{ family: REDUCING, defaults: [] }])]);
    withPackSet(PackSet.create([ADDON]), () => {
      m.ok({ type: "set_system_design", systemId: "sys-vent", fittingDefaults: { [slot]: { family: REDUCING.id } } });
      m.ok(axis({ toFittingId: "hdr-f1" }));
      const riser = m.seg("vtr-s1");
      const elbow = m.fitting(riser.links.end!.elementId)!;
      expect(elbow.family).toBe(REDUCING.id);
      expect(elbow.ports.map((p) => p.size)).toEqual([PIPE3, PIPE2]);
      expect(m.seg("hdr-s1").size).toEqual(PIPE2);
      expect(m.fittings().filter((f) => f.fittingType === "transition")).toEqual([]);
      expect(validateModel(m.head)).toEqual([]);
    });
  });

  it("still refuses an elbow onto a branch larger than its run", () => {
    const m = new TestModel("vtr-bigger-branch");
    m.ok({ type: "route_run", idPrefix: "vtr", levelId: "lvl-1", domain: "pipe", size: PIPE2, system: VENT, elevationMm: 20 * FT, points: [{ x: 0, y: 0, elevationMm: 20 * FT }, { x: 0, y: 0, elevationMm: 6 * FT }], capEnd: true });
    const tee = m.submit({ type: "route_run", idPrefix: "hdr", levelId: "lvl-1", domain: "pipe", size: PIPE3, system: VENT, elevationMm: 10 * FT, from: { kind: "run_branch", segmentId: "vtr-s1" }, points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }] });
    if (!tee.ok) return; // The system refuses a branch larger than its run outright: nothing to trim.
    expect(m.refused(axis({ toFittingId: "hdr-f1", closeWith: "elbow" }))).toMatch(/can't become an elbow: its branch is 3.*larger than its run/);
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
    expect(m.refused(axis({ end: "top", toHeightMm: 10 * FT + 5 }))).toMatch(/leaves no room for the Vent tee .*\(hdr-f1\) at its end: it needs \d.* of straight pipe past its centre and the trim leaves \d.*; trim back to it with toFittingId/);
  });

  it("refuses a trim shorter than the shortest straight piece", () => {
    const m = vtr("vtr-short", null);
    expect(m.refused(axis({ end: "top", toHeightMm: 6 * FT + 5 }))).toMatch(/less than the shortest straight piece/);
  });
});

/**
 * #1345: an 8"x8" outside air duct riser whose side branch leaves through a
 * straight 8"x3" tap near its foot, with the foot left open after a reroute.
 * Odd coordinates (as a hosted model has) once put the cap a hair inside the
 * tap's end clearance and the trim refused its own result.
 */
describe("trim_extend_runs mode axis: capping a duct riser's open end (#1345)", () => {
  const OA = { id: "sys-oa", kind: "outside_air" as const, name: "Outside Air" };
  const RECT8 = { shape: "rect" as const, width: 8 * IN, height: 8 * IN };
  const RECT8x3 = { shape: "rect" as const, width: 8 * IN, height: 3 * IN };

  function ductRiser(id: string, o: { x?: number; y?: number; lo?: number; hi?: number; tap?: number | null; topDown?: boolean; capFoot?: boolean } = {}): TestModel {
    const { x = 0, y = 0, lo = 1 * FT, hi = 11 * FT, tap = 3 * FT, topDown = true, capFoot = false } = o;
    const m = new TestModel(id);
    const pts = [{ x, y, elevationMm: hi }, { x, y, elevationMm: lo }];
    m.ok({ type: "route_run", idPrefix: "oa", levelId: "lvl-1", domain: "duct", size: RECT8, system: OA, elevationMm: topDown ? hi : lo, points: topDown ? pts : [...pts].reverse(), ...(capFoot ? { capEnd: true } : {}) });
    if (tap !== null) {
      m.ok({ type: "route_run", idPrefix: "tap", levelId: "lvl-1", domain: "duct", size: RECT8x3, system: OA, elevationMm: tap, from: { kind: "run_branch", segmentId: "oa-s1" }, points: [{ x, y }, { x: x + 6 * FT, y }], capEnd: true });
    }
    return m;
  }
  const riserAxis = (extra: Partial<Extract<Command, { type: "trim_extend_runs" }>>): Command => axis({ primaryId: "oa-s1", ...extra });
  const footOf = (m: TestModel) => {
    const r = m.seg("oa-s1");
    return r.start.z < r.end.z ? ("start" as const) : ("end" as const);
  };

  it("closeWith cap trims to the takeoff's end clearance and caps there, on any riser coordinates", () => {
    // Seeded odd placements, top-down and bottom-up. Before the fix about one in ten refused with outside_host.
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    let capped = 0;
    for (let i = 0; i < 40; i++) {
      const lo = 300 + rnd() * 1000;
      const hi = lo + 2500 + rnd() * 2000;
      const m = ductRiser(`oa-seeded-${i}`, { x: rnd() * 50000, y: rnd() * 50000, lo, hi, tap: lo + 400 + rnd() * 600, topDown: rnd() < 0.5 });
      const tap = m.seg("oa-s1").branches[0]!;
      const tapZ = m.fitting(tap)!.position.z;
      m.ok(riserAxis({ end: "bottom", toFittingId: tap, closeWith: "cap" }));
      const riser = m.seg("oa-s1");
      const foot = footOf(m);
      const cap = m.fitting(riser.links[foot]!.elementId)!;
      expect(cap.fittingType).toBe("cap");
      expect(cap.position.z).toBeCloseTo(riser[foot].z, 3);
      // At the clearance (300 mm), not inside it and not more than a hair past it.
      const below = tapZ - riser[foot].z;
      expect(below).toBeGreaterThan(m.head.settings.tapEndClearanceMm - 1e-6);
      expect(below).toBeLessThan(m.head.settings.tapEndClearanceMm + 0.1);
      expect(riser.branches).toEqual([tap]);
      expect(validateModel(m.head)).toEqual([]);
      capped++;
    }
    expect(capped).toBe(40);
  });

  it.each([true, false])("caps an open riser end where it is with byMm 0 and cap (top-down %s)", (topDown) => {
    const m = ductRiser(`oa-in-place-${topDown}`, { topDown });
    const before = m.seg("oa-s1");
    const tap = before.branches[0]!;
    const tapS = m.fitting(tap)!.host!.s;
    const dry = withUpgradePolicy(() => true, () => executeCommand(m.head, riserAxis({ end: "bottom", byMm: 0, cap: true })));
    expect(dry.ok && dry.summary).toEqual([expect.stringMatching(/^Capped the bottom of the 8"x8" outside air duct where it is \(trim-cap\)$/)]);
    m.ok(riserAxis({ end: "bottom", byMm: 0, cap: true }));
    const riser = m.seg("oa-s1");
    const foot = footOf(m);
    // The riser keeps its length, its ends and its tap; only the cap is new.
    expect(riser.start).toEqual(before.start);
    expect(riser.end).toEqual(before.end);
    expect(m.fitting(tap)!.host!.s).toBe(tapS);
    const cap = m.fitting(riser.links[foot]!.elementId)!;
    expect(cap).toMatchObject({ id: "trim-cap", fittingType: "cap", position: riser[foot] });
    expect(cap.ports[0]!.link).toEqual({ elementId: "oa-s1", port: foot });
    expect(cap.ports[0]!.size).toEqual(RECT8);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("caps where it is as one undo step, and says so when the end is already capped", () => {
    const m = ductRiser("oa-in-place-undo");
    const before = canonicalJson(Object.fromEntries(Object.entries(m.head.elements).map(([id, el]) => [id, { ...el, version: 0 }])));
    const cs = m.ok(riserAxis({ end: "bottom", byMm: 0, cap: true }));
    const again = withUpgradePolicy(() => true, () => executeCommand(m.head, riserAxis({ end: "bottom", byMm: 0, cap: true })));
    expect(again.ok && again.summary).toEqual(["The bottom of the 8\"x8\" outside air duct is already capped"]);
    m.ok({ type: "undo", revision: cs.revision });
    expect(canonicalJson(Object.fromEntries(Object.entries(m.head.elements).map(([id, el]) => [id, { ...el, version: 0 }])))).toBe(before);
  });

  it("trims an open dead leg to a height and caps it in the same step (toHeightMm with cap)", () => {
    const m = ductRiser("oa-height-cap");
    m.ok(riserAxis({ end: "bottom", toHeightMm: 2 * FT, cap: true }));
    const riser = m.seg("oa-s1");
    const foot = footOf(m);
    expect(riser[foot].z).toBeCloseTo(2 * FT, 3);
    const cap = m.fitting(riser.links[foot]!.elementId)!;
    expect(cap.fittingType).toBe("cap");
    expect(cap.position.z).toBeCloseTo(2 * FT, 3);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("still moves a cap that is already there with toHeightMm and cap", () => {
    const m = ductRiser("oa-height-capped", { capFoot: true });
    const capId = m.seg("oa-s1").links[footOf(m)]!.elementId;
    m.ok(riserAxis({ end: "bottom", toHeightMm: 2 * FT, cap: true }));
    const riser = m.seg("oa-s1");
    expect(riser.links[footOf(m)]!.elementId).toBe(capId);
    expect(m.fittings().filter((f) => f.fittingType === "cap" && f.ports[0]?.link?.elementId === "oa-s1")).toHaveLength(1);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("refuses a height that leaves the tap inside its end clearance and says how far to stop", () => {
    const m = ductRiser("oa-height-inside");
    expect(m.refused(riserAxis({ end: "bottom", toHeightMm: 3 * FT - 100, cap: true }))).toMatch(/leaves the Straight tap \(8"x3"\) \(tap-f1\) within 0'-11 13\/16" of its end; stop 0'-11 13\/16" past it, or trim back to it with toFittingId and closeWith: "cap"/);
  });

  it("refuses cap where it doesn't apply", () => {
    const m = ductRiser("oa-cap-options");
    const tap = m.seg("oa-s1").branches[0]!;
    expect(m.refused(riserAxis({ end: "bottom", toFittingId: tap, cap: true }))).toMatch(/cap goes with toHeightMm or byMm; to cap the run past a takeoff, use closeWith: "cap"/);
    expect(m.refused({ type: "trim_extend_runs", mode: "single", primaryId: "tap-s1", targetIds: ["oa-s1"], cap: true })).toMatch(/cap applies only to mode "axis"/);
    // A joined end is not capped: the top of a pipe riser trimmed back to its tee ends on an elbow.
    const v = vtr("vtr-cap-joined");
    v.ok(axis({ toFittingId: "hdr-f1" }));
    expect(v.refused(axis({ end: "bottom", byMm: 0, cap: true }))).toMatch(/joins the .*; trim or extend moves an open or capped end/);
  });

  it("caps an open pipe riser foot in place the same way (a vent stack left open)", () => {
    const v = vtr("vtr-open-in-place", PIPE3, false);
    v.ok(axis({ end: "bottom", byMm: 0, cap: true }));
    const riser = v.seg("vtr-s1");
    expect(v.fitting(riser.links.end!.elementId)?.fittingType).toBe("cap");
    expect(riser.end.z).toBeCloseTo(6 * FT, 3);
    expect(validateModel(v.head)).toEqual([]);
  });
});
