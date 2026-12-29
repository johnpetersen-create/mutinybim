/**
 * @jest-environment node
 *
 * #1147: stack-vent-check judged individually vented fixture drops and wet-vented water closets as
 * stack-vented (seven false findings on the Showcase model).
 *  - A vertical drain that only one fixture drains through is that fixture's drain, however many
 *    segments lie between the fixture and the drop.
 *  - Only fixtures whose flow passes through a stack count toward its fixture units and levels.
 *  - A fixture vented some other way (its own vent or AAV, a branch or circuit vent, a horizontal wet
 *    vent) does not rely on the stack vent.
 *  - A fixture's individual vent beside the top of its drop is not a stack vent.
 * A real stack-vented stack is still checked: over its DFU, across too many stories and with an
 * undersized stack vent.
 */
import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type Command, type ModelState, type ParamDef, type PartTypeDefinition, type RunSize } from "@permitzip/bim-kernel";
import { analyzeVentLayout } from "../src/checks/vent-layout";
import { checkCircuitVenting, checkStackVenting, checkVentConnections } from "../src/checks/venting";
import { checkTrapVenting } from "../src/checks/trap-venting";
import { projectPlumbingSettings } from "../src/routing/pipe/plumbing-catalog";
import { resolvePlumbingCodeRulesFromEntry } from "../src/routing/pipe/plumbing-settings";
import { DrainageBuilding, FT } from "../../bim-kernel/__tests__/drainage-fixtures";

const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const numParam = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "none" });
const NOW = "2026-12-01T00:00:00.000Z";

/** A fixture: waste straight down at its centre, vent port `ventUpMm` above it. */
function fixtureType(familyName: string, dfu: number, wasteIn: number, ventUpMm = 400): PartTypeDefinition {
  return {
    familyName,
    typeName: "Standard",
    category: "plumbing_fixture",
    typeParams: [numParam("dfu", "DFU")],
    typeValues: { dfu },
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: wasteIn * IN, flowDirection: "out" },
      { id: "v", label: "Vent", domain: "pipe", systemKind: "vent", position: [0, 0, ventUpMm], direction: [0, 0, 1], shape: "round", diameter: 1.25 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

const AAV: PartTypeDefinition = {
  ...fixtureType("Air Admittance Valve", 0, 1.25),
  category: "generic",
  typeParams: [],
  typeValues: {},
  connectors: [{ id: "inlet", label: "Vent inlet", domain: "pipe", systemKind: "vent", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: 1.25 * IN, flowDirection: "in" }],
};

let seq = 0;

/** A one-storey building: a single level at 0. */
class OneStoreyBuilding {
  head: ModelState = { modelId: "issue-1147", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  constructor() {
    this.ok({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  }
  ok(command: Command): ModelState {
    seq += 1;
    const d = withUpgradePolicy(() => true, () =>
      planCommit(this.head, [], { idempotencyKey: `issue-1147-${seq}-key`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command }, () => NOW),
    );
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    this.head = d.model;
    return this.head;
  }
}

/** Levels at -10 ft, 0 and 12 ft. */
class TwoStoreyBuilding extends DrainageBuilding {
  override ok(command: Command): ModelState {
    return withUpgradePolicy(() => true, () => super.ok(command));
  }
}

type Builder = { ok(command: Command): ModelState; head: ModelState };

/** The project's code rules with a firm or jurisdiction story limit of 1 on waste stack vents (not an IPC rule). */
const oneStoryRule = (model: ModelState): Parameters<typeof checkStackVenting>[1] => {
  const rules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(model.elements));
  return { ...rules, venting: { ...rules.venting, stackVentMaxStories: 1 } };
};
const stackCodes = (model: ModelState, rules?: Parameters<typeof checkStackVenting>[1]): string[] => checkStackVenting(model, rules).map((f) => f.code).sort();
const trapFlags = (model: ModelState): string[] => checkTrapVenting(model).filter((f) => f.code === "unvented_fixture_trap").map((f) => f.anchorId).sort();

/**
 * The Showcase toilet room on its own: a 3" building drain 3 ft under the floor; a lavatory whose 2" drain
 * drops a little from its trap, runs back 1 ft and drops again 4 ft to a short arm into the drain; its
 * 1-1/2" individual vent rises from its vent port just beside the top of that drop; two water closets
 * drain into the same building drain with no vent of their own (horizontal wet vent, IPC 912).
 */
function toiletRoom({ lavVent = true, drainFt = 20 } = {}): OneStoreyBuilding {
  const b = new OneStoreyBuilding();
  b.ok({ type: "route_run", idPrefix: "bd", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -3 * FT, system: SAN, points: [{ x: 0, y: 0 }, { x: drainFt * FT, y: 0 }] });
  b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: fixtureType("Lavatory", 1, 1.25, 200), levelId: "lvl-1", position: { x: 5 * FT, y: 2 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "L-1", values: {} });
  b.ok({
    type: "route_run", idPrefix: "lav-d", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 500, system: SAN,
    from: { kind: "part", partId: "lav-1", connectorId: "waste" },
    points: [{ x: 5 * FT, y: 2 * FT, elevationMm: 500 }, { x: 5 * FT, y: 1 * FT, elevationMm: 500 }, { x: 5 * FT, y: 1 * FT, elevationMm: -3 * FT }, { x: 5 * FT, y: 0, elevationMm: -3 * FT }],
    to: { kind: "run_branch", segmentId: "bd-s1" },
  });
  if (lavVent) {
    b.ok({ type: "route_run", idPrefix: "lav-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 5 * FT, system: VENT, from: { kind: "part", partId: "lav-1", connectorId: "v" }, points: [{ x: 5 * FT, y: 2 * FT, elevationMm: 5 * FT }, { x: 8 * FT, y: 2 * FT, elevationMm: 5 * FT }] });
  }
  for (const [i, x] of [12, 16].entries()) {
    b.ok({ type: "place_part", partId: `wc-${i + 1}`, typeId: "pt-wc", ...(i === 0 ? { partType: fixtureType("Water Closet", 3, 3) } : {}), levelId: "lvl-1", position: { x: x * FT, y: 2 * FT }, offsetMm: 0, rotationDeg: 0, mark: `WC-${i + 1}`, values: {} });
    b.ok({ type: "route_run", idPrefix: `wc${i + 1}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: -3 * FT, system: SAN, from: { kind: "part", partId: `wc-${i + 1}`, connectorId: "waste" }, points: [{ x: x * FT, y: 2 * FT, elevationMm: -3 * FT }, { x: x * FT, y: 0, elevationMm: -3 * FT }], to: { kind: "run_branch", segmentId: "bd-s1" } });
  }
  return b;
}

describe("#1147 stack-vent-check: a fixture's drain is not a stack", () => {
  it("an individually vented lavatory's drop, several segments from its trap, with wet-vented water closets on the drain: no stack finding", () => {
    const b = toiletRoom();
    expect(stackCodes(b.head)).toEqual([]);
    // The room is vented: the lavatory by its own vent, the water closets by the horizontal wet vent (IPC 912).
    expect(trapFlags(b.head)).toEqual([]);
  });

  it("a drop into the top of a pitched drain does not serve fixtures farther up the drain", () => {
    const b = toiletRoom({ lavVent: false, drainFt: 100 });
    // Both closets join the same main well above the low tap, but neither flows through this lavatory drop.
    const x = 90 * FT;
    b.ok({ type: "place_part", partId: "lav-2", typeId: "pt-lav", levelId: "lvl-1", position: { x, y: 2 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "L-2", values: {} });
    b.ok({
      type: "route_run", idPrefix: "lav2-d", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 500, system: SAN,
      from: { kind: "part", partId: "lav-2", connectorId: "waste" },
      points: [{ x, y: 2 * FT }, { x, y: 0 }],
      to: { kind: "run_branch", segmentId: "bd-s1", face: "top" },
    });
    expect(stackCodes(b.head)).toEqual([]);
    expect(trapFlags(b.head)).toEqual(["lav-1", "lav-2", "wc-1", "wc-2"]);
  });

  it("the same room with no vent on the lavatory: still no stack finding on its drop, and the trap check flags all three fixtures", () => {
    const b = toiletRoom({ lavVent: false });
    expect(stackCodes(b.head)).toEqual([]);
    expect(trapFlags(b.head)).toEqual(["lav-1", "wc-1", "wc-2"]);
  });
});

/**
 * A stack-vented stack: a sanitary stack at x = 0 from `topFt` down to the building drain `baseFt`
 * under the floor, the drain leaving its foot, and (unless `ventIn` is null) a vent going on up from its top.
 */
function stack(b: Builder, { stackIn, ventIn, topFt, baseFt = -2, ventTopFt = 16 }: { stackIn: number; ventIn: number | null; topFt: number; baseFt?: number; ventTopFt?: number }): void {
  b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(stackIn), elevationMm: topFt * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: topFt * FT }, { x: 0, y: 0, elevationMm: baseFt * FT }, { x: 20 * FT, y: 0, elevationMm: baseFt * FT }] });
  if (ventIn !== null) {
    b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(ventIn), elevationMm: topFt * FT, system: VENT, points: [{ x: 0, y: 0, elevationMm: topFt * FT }, { x: 0, y: 0, elevationMm: ventTopFt * FT }] });
  }
}

/** A fixture with no vent pipe, on `levelId`, whose branch runs in from (x, y) and joins the stack at `joinFt`. */
function joinStack(b: Builder, id: string, typeId: string, def: PartTypeDefinition | null, at: { levelId: string; x: number; y: number; offsetFt: number; joinFt: number; branchIn: number }): void {
  b.ok({ type: "place_part", partId: id, typeId, ...(def ? { partType: def } : {}), levelId: at.levelId, position: { x: at.x * FT, y: at.y * FT }, offsetMm: at.offsetFt * FT, rotationDeg: 0, mark: id.toUpperCase(), values: {} });
  b.ok({ type: "route_run", idPrefix: `${id}-br`, levelId: "lvl-1", domain: "pipe", size: PVC(at.branchIn), elevationMm: at.joinFt * FT, system: SAN, from: { kind: "part", partId: id, connectorId: "waste" }, points: [{ x: at.x * FT, y: at.y * FT, elevationMm: at.joinFt * FT }, { x: 0, y: 0, elevationMm: at.joinFt * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
}

/**
 * Three unvented fixtures across three branch intervals (>= 8 ft apart) draining into a 2" stack
 * that goes on up full size: 2 + 2 + 1 = 5 DFU total (> 4 DFU), with <= 2 DFU per branch interval
 * so IPC Table 913.4's per-branch-interval column stays clear and isolates the total-DFU check (#1182).
 * `ks-1` sits near the top of the stack (no upper-story drainage above it) so circuit-vent checks on
 * `ks-1`'s branch stay focused on pipe size.
 */
function overloadedTwoInchStack(ventMethod?: string): OneStoreyBuilding {
  const b = new OneStoreyBuilding();
  stack(b, { stackIn: 2, ventIn: 2, topFt: 6, baseFt: -18 });
  const sink = fixtureType("Kitchen Sink", 2, 1.5);
  const tagged: PartTypeDefinition = ventMethod === undefined ? sink : {
    ...sink,
    typeParams: [...sink.typeParams, { name: "vent_method", label: "Vent method", kind: "text" }],
    typeValues: { ...sink.typeValues, vent_method: ventMethod },
  };
  joinStack(b, "ks-1", "pt-ks", tagged, { levelId: "lvl-1", x: 0, y: 4, offsetFt: 3, joinFt: 2, branchIn: 1.5 });
  joinStack(b, "ks-2", "pt-ks2", sink, { levelId: "lvl-1", x: 0, y: -4, offsetFt: -6, joinFt: -7, branchIn: 1.5 });
  joinStack(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { levelId: "lvl-1", x: -4, y: 0, offsetFt: -15, joinFt: -16, branchIn: 1.5 });
  return b;
}

describe("#1147 stack-vent-check: a real stack-vented stack is still checked", () => {
  it("over its DFU: three unvented fixtures (5 DFU) on a 2\" stack vented full size (IPC Table 913.4: 4 DFU)", () => {
    const b = overloadedTwoInchStack();
    const findings = checkStackVenting(b.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_over_dfu"]);
    expect(findings[0]!.message).toMatch(/carries 5 DFU, exceeding the 4 DFU limit/);
    expect([...findings[0]!.elementIds].sort()).toEqual(["ks-1", "ks-2", "lav-1", "stk-s1"]);
  });

  it("a side takeoff does not remove a sink's load from the stack vent", () => {
    const b = overloadedTwoInchStack();
    b.ok({ type: "route_run", idPrefix: "side", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: 2 * FT, system: VENT, from: { kind: "run_branch", segmentId: "ks-1-br-s2" }, points: [{ x: 0, y: 2 * FT }, { x: 3 * FT, y: 2 * FT }] });
    expect(stackCodes(b.head)).toEqual(["stack_vent_over_dfu"]);
    expect(checkStackVenting(b.head)[0]!.message).toContain("carries 5 DFU");
  });

  it("IPC Table 913.4's 2-1/2\" row: 10 DFU on a 2-1/2\" waste stack vented full size is over its 8 DFU; 8 DFU fits", () => {
    for (const [dfus, expected] of [[[4, 4, 2], ["stack_vent_over_dfu"]], [[4, 2, 2], []]] as const) {
      const b = new OneStoreyBuilding();
      stack(b, { stackIn: 2.5, ventIn: 2.5, topFt: 6 });
      const at = [{ x: 0, y: 4, joinFt: 2 }, { x: 0, y: -4, joinFt: 1.5 }, { x: -4, y: 0, joinFt: 1 }];
      dfus.forEach((dfu, i) => {
        joinStack(b, `fx-${i + 1}`, `pt-fx-${i + 1}`, fixtureType("Floor Sink", dfu, 1.5), { levelId: "lvl-1", x: at[i]!.x, y: at[i]!.y, offsetFt: 3, joinFt: at[i]!.joinFt, branchIn: 1.5 });
      });
      const findings = checkStackVenting(b.head);
      expect(findings.map((f) => f.code)).toEqual(expected);
      if (expected.length > 0) expect(findings[0]!.message).toMatch(/carries 10 DFU, exceeding the 8 DFU limit/);
    }
  });

  it.each(["TBD", "not set", "circut", "none", "unvented", "stack", " Circuit ", "ISLAND"])("keeps all 5 DFU when the sinks' vent method is %s", (method) => {
    const b = overloadedTwoInchStack(method);
    const findings = checkStackVenting(b.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_over_dfu"]);
    expect(findings[0]!.message).toContain("carries 5 DFU");
  });

  it.each(["side", "bottom", "top"] as const)("the %s takeoff on a horizontal drain can vent a trap independently without removing the drainage load", (face) => {
    for (const method of [undefined, "circuit", "island"]) {
      const b = overloadedTwoInchStack(method);
      const arm = Object.values(b.head.elements).find((e) => e.kind === "run_segment" && e.id.startsWith("ks-1-br-") && Math.abs(e.end.y - e.start.y) > 2 * FT);
      if (arm?.kind !== "run_segment") throw new Error("missing sink arm");
      const tap = { x: 0, y: 2 * FT };
      const out = { x: 2 * FT, y: 2 * FT };
      b.ok({
        type: "route_run", idPrefix: "cv", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), system: VENT,
        elevationMm: (face === "top" ? 9 : face === "side" ? 2 : 1) * FT,
        from: { kind: "run_branch", segmentId: arm.id, ...(face === "side" ? {} : { face }) },
        points: face === "top" ? [tap] : [tap, out, { ...out, elevationMm: 9 * FT }],
      });
      const valid = face === "top";
      expect(checkVentConnections(b.head).map((f) => f.code)).toEqual(valid ? [] : ["vent_takeoff_below_centerline"]);
      // A rejected takeoff leaves both sinks and the lavatory on the full-size stack vent.
      const stackFindings = checkStackVenting(b.head);
      expect(stackFindings.map((f) => f.code)).toEqual(["stack_vent_over_dfu"]);
      expect(stackFindings[0]!.message).toContain(valid ? "2 of 3" : "3 of 3");
      expect(stackFindings[0]!.message).toContain("carries 5 DFU, exceeding the 4 DFU limit");
      expect(analyzeVentLayout(b.head).fixtures.find((f) => f.fixtureId === "ks-1")?.ventedBy).toBe(valid ? "dry" : "stack");
      if (method === "circuit") {
        // Pipe size is independently checkable even when its connection is invalid.
        expect(checkCircuitVenting(b.head).map((f) => f.code)).toEqual(["circuit_vent_undersized"]);
      }
    }
  });

  it.each(["circuit", "island"])("the %s tag cannot borrow the vent of another branch 300 mm away", (method) => {
    // KS-1's branch runs at x = 0 and z = 2 ft. A separate sink and drain run parallel to it.
    const b = overloadedTwoInchStack(method);
    const x = 300;
    const y = 3 * FT;
    b.ok({ type: "place_part", partId: "other", typeId: "pt-other", partType: fixtureType("Sink", 2, 1.5, FT / 2), levelId: "lvl-1", position: { x, y }, offsetMm: 1.5 * FT, rotationDeg: 0, mark: "OTHER", values: {} });
    b.ok({ type: "route_run", idPrefix: "other-d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: FT, system: SAN, from: { kind: "part", partId: "other", connectorId: "waste" }, points: [{ x, y }, { x, y: 0 }] });
    // Its own vent connector is at the same elevation as KS-1's branch.
    b.ok({ type: "route_run", idPrefix: "other-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: 6 * FT, system: VENT, from: { kind: "part", partId: "other", connectorId: "v" }, points: [{ x, y }] });
    const findings = checkStackVenting(b.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_over_dfu"]);
    expect(findings[0]!.message).toContain("carries 5 DFU");
    expect(checkCircuitVenting(b.head).filter((f) => f.code === "circuit_vent_undersized")).toEqual([]);
    // Connecting a vent to KS-1 protects the trap but all 5 DFU still reach the waste stack.
    b.ok({ type: "route_run", idPrefix: "ks-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: 6 * FT, system: VENT, from: { kind: "part", partId: "ks-1", connectorId: "v" }, points: [{ x: 0, y: 4 * FT }] });
    expect(stackCodes(b.head)).toEqual(["stack_vent_over_dfu"]);
    expect(checkStackVenting(b.head)[0]!.message).toContain("2 of 3");
  });

  it.each(["circuit", "island"])("the %s vent foot must land on the fixture's branch, not a parallel drain", (method) => {
    // At x = 50 the two drains are equidistant. At x = 60 both are within the drawing
    // tolerance, but the neighbour is closer. A foot 300 mm above the drain misses it.
    for (const [otherX, x, dz, serves] of [[300, 300, 0, false], [100, 50, 0, false], [100, 60, 0, false], [300, 0, 300, false], [300, 0, 0, true]] as const) {
      const b = overloadedTwoInchStack(method);
      b.ok({ type: "route_run", idPrefix: "other-d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 2 * FT, system: SAN, points: [{ x: otherX, y: 4 * FT }, { x: otherX, y: 0 }] });
      b.ok({ type: "route_run", idPrefix: "cv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 2 * FT + dz, system: VENT, points: [{ x, y: 3 * FT, elevationMm: 2 * FT + dz }, { x, y: 3 * FT, elevationMm: 6 * FT }] });
      const findings = checkStackVenting(b.head);
      expect(findings.map((f) => f.code)).toEqual(["stack_vent_over_dfu"]);
      expect(findings[0]!.message).toContain(serves ? "2 of 3" : "3 of 3");
      expect(findings[0]!.message).toContain("carries 5 DFU");
    }
  });

  it("a circuit-tagged battery counts as vented only with a circuit vent on its branch (IPC 914.2)", () => {
    for (const circuitVent of [false, true]) {
      const b = new OneStoreyBuilding();
      stack(b, { stackIn: 3, ventIn: 3, topFt: 6 });
      // A horizontal branch 1 ft above the floor into the stack, with three circuit-tagged floor sinks (2 DFU each).
      b.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 1 * FT, system: SAN, points: [{ x: -16 * FT, y: 0, elevationMm: 1 * FT }, { x: 0, y: 0, elevationMm: 1 * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
      const branch = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("br-") && el.start.x < -10 * FT);
      if (branch?.kind !== "run_segment") throw new Error("branch");
      const base = fixtureType("Floor Sink", 2, 1.5);
      const tagged: PartTypeDefinition = { ...base, typeParams: [...base.typeParams, { name: "vent_method", label: "Vent method", kind: "text" }], typeValues: { ...base.typeValues, vent_method: "circuit" } };
      for (const [i, x] of [-14, -10, -6].entries()) {
        b.ok({ type: "place_part", partId: `fs-${i + 1}`, typeId: "pt-fs", ...(i === 0 ? { partType: tagged } : {}), levelId: "lvl-1", position: { x: x * FT, y: 3 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: `FS-${i + 1}`, values: {} });
        b.ok({ type: "route_run", idPrefix: `fs${i + 1}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 1 * FT, system: SAN, from: { kind: "part", partId: `fs-${i + 1}`, connectorId: "waste" }, points: [{ x: x * FT, y: 3 * FT, elevationMm: 1 * FT }, { x: x * FT, y: 0, elevationMm: 1 * FT }], to: { kind: "run_branch", segmentId: branch.id } });
      }
      if (circuitVent) {
        // The circuit vent rises from the branch between the two most upstream fixture drains (FS-1 and FS-2).
        // Drawn as the circuit check reads one: a vent pipe whose foot stands on the branch.
        b.ok({ type: "route_run", idPrefix: "cv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 1 * FT, system: VENT, points: [{ x: -12 * FT, y: 0, elevationMm: 1 * FT }, { x: -12 * FT, y: 0, elevationMm: 6 * FT }] });
      }
      // A 4 DFU stack-vent limit: a tag with no vent on the branch leaves its 6 DFU on the stack vent.
      const rules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(b.head.elements));
      const tight = { ...rules, venting: { ...rules.venting, stackVentMaxDfu: 4 } };
      const findings = checkStackVenting(b.head, tight);
      expect(findings.map((f) => f.code)).toEqual(circuitVent ? [] : ["stack_vent_over_dfu"]);
      if (!circuitVent) expect(findings[0]!.message).toContain("carries 6 DFU");
    }
  });

  it("the same stack with an air admittance valve on each fixture: the fixtures are vented and the stack is not judged as stack-vented", () => {
    const b = overloadedTwoInchStack();
    for (const [i, id] of ["ks-1", "ks-2", "lav-1"].entries()) {
      const part = b.head.elements[id];
      if (part?.kind !== "part") throw new Error(id);
      b.ok({ type: "place_part", partId: `aav-${i + 1}`, typeId: "pt-aav", ...(i === 0 ? { partType: AAV } : {}), levelId: "lvl-1", position: { x: part.position.x, y: part.position.y }, offsetMm: part.offsetMm + 400, rotationDeg: 0, mark: `AAV-${i + 1}`, values: {} });
      b.ok({ type: "connect_runs", a: { elementId: id, port: "v" }, b: { elementId: `aav-${i + 1}`, port: "inlet" } });
    }
    expect(stackCodes(b.head)).toEqual([]);
  });

  it("two stories: lavatories on Level 1 and Level 2 draining through one 3\" stack vented full size meet IPC 913 (2 DFU <= 24); a project story limit of 1 flags them", () => {
    const b = new TwoStoreyBuilding();
    stack(b, { stackIn: 3, ventIn: 3, topFt: 10, ventTopFt: 24 });
    joinStack(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { levelId: "lvl-1", x: -4, y: 0, offsetFt: 2.5, joinFt: 1.5, branchIn: 1.5 });
    joinStack(b, "lav-2", "pt-lav", null, { levelId: "lvl-2", x: -4, y: 0, offsetFt: 0, joinFt: 9, branchIn: 1.5 });
    // The IPC sets no story limit on a waste stack vent: no finding by default.
    expect(stackCodes(b.head)).toEqual([]);
    // A firm or jurisdiction story limit is a project rule, and its finding says so.
    const findings = checkStackVenting(b.head, oneStoryRule(b.head));
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_too_many_stories"]);
    expect(findings[0]!.cite).toBe("Project plumbing settings (venting.stackVentMaxStories)");
    expect(findings[0]!.message).not.toMatch(/IPC 910/);
  });

  it("a fixture joining the building drain past the stack's foot does not drain through the stack and does not add a story", () => {
    const b = new TwoStoreyBuilding();
    stack(b, { stackIn: 3, ventIn: 3, topFt: 10, ventTopFt: 24 });
    joinStack(b, "lav-2", "pt-lav", fixtureType("Lavatory", 1, 1.25), { levelId: "lvl-2", x: -4, y: 0, offsetFt: 0, joinFt: 9, branchIn: 1.5 });
    joinStack(b, "lav-3", "pt-lav", null, { levelId: "lvl-2", x: 0, y: -4, offsetFt: 0, joinFt: 8.5, branchIn: 1.5 });
    b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", levelId: "lvl-1", position: { x: 10 * FT, y: 4 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "L-1", values: {} });
    // The building drain leaving the stack's foot, sloping away from it; L-1's branch joins it 10 ft along.
    const drain = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("stk-") && el.end.x - el.start.x > 5 * FT);
    if (drain?.kind !== "run_segment") throw new Error("building drain");
    const z = drain.start.z + ((drain.end.z - drain.start.z) * (10 * FT - drain.start.x)) / (drain.end.x - drain.start.x);
    b.ok({ type: "route_run", idPrefix: "lav-1-br", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: z, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: 10 * FT, y: 4 * FT, elevationMm: z }, { x: 10 * FT, y: 0, elevationMm: z }], to: { kind: "run_branch", segmentId: drain.id } });
    // Even under a project story limit of 1, L-1 adds no second story: its flow never passes through the stack.
    expect(stackCodes(b.head, oneStoryRule(b.head))).toEqual([]);
  });

  it("undersized: a 2\" stack vent carrying on a 3\" stack two unvented fixtures drain into (IPC 913.3); full size passes", () => {
    for (const [ventIn, expected] of [[2, ["stack_vent_undersized"]], [3, []]] as const) {
      const b = new OneStoreyBuilding();
      stack(b, { stackIn: 3, ventIn, topFt: 6 });
      joinStack(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { levelId: "lvl-1", x: -4, y: 0, offsetFt: 2.5, joinFt: 1.5, branchIn: 1.5 });
      joinStack(b, "ks-1", "pt-ks", fixtureType("Kitchen Sink", 2, 1.5), { levelId: "lvl-1", x: 0, y: 4, offsetFt: 2.5, joinFt: 1, branchIn: 2 });
      expect(stackCodes(b.head)).toEqual(expected);
    }
  });

  it("one fixture into a 3\" stack with a 2\" continuation: an explicit \"Stack Vent\" mark is judged (undersized), an unmarked one is that fixture's drain", () => {
    for (const named of [true, false]) {
      const b = new OneStoreyBuilding();
      b.ok({ type: "route_run", idPrefix: "stk", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 6 * FT, flow: "with_points", system: SAN, points: [{ x: 0, y: 0, elevationMm: 6 * FT }, { x: 0, y: 0, elevationMm: -2 * FT }, { x: 20 * FT, y: 0, elevationMm: -2 * FT }] });
      const ventSystem = named ? { id: "sys-stack-vent", kind: "vent" as const, name: "Stack Vent" } : VENT;
      b.ok({ type: "route_run", idPrefix: "sv", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 6 * FT, system: ventSystem, points: [{ x: 0, y: 0, elevationMm: 6 * FT }, { x: 0, y: 0, elevationMm: 16 * FT }] });
      joinStack(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { levelId: "lvl-1", x: -4, y: 0, offsetFt: 2.5, joinFt: 1.5, branchIn: 1.5 });
      expect(stackCodes(b.head)).toEqual(named ? ["stack_vent_undersized"] : []);
    }
  });

  it("water closets on a branch into a stack, wet vented by a dry-vented lavatory on the same branch (IPC 912), do not count toward its DFU", () => {
    for (const lavVent of [false, true]) {
      const b = new OneStoreyBuilding();
      stack(b, { stackIn: 3, ventIn: 3, topFt: 6 });
      // A horizontal branch 1 ft above the floor joining the stack: the dry-vented lavatory is its most upstream
      // fixture and the two water closets are downstream of it (IPC 912.2.1).
      b.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 1 * FT, system: SAN, points: [{ x: -16 * FT, y: 0, elevationMm: 1 * FT }, { x: 0, y: 0, elevationMm: 1 * FT }], to: { kind: "run_branch", segmentId: "stk-s1" } });
      const branch = Object.values(b.head.elements).find((el) => el.kind === "run_segment" && el.id.startsWith("br-") && el.start.x < -10 * FT);
      if (branch?.kind !== "run_segment") throw new Error("branch");
      for (const [i, x] of [-10, -6].entries()) {
        b.ok({ type: "place_part", partId: `wc-${i + 1}`, typeId: "pt-wc", ...(i === 0 ? { partType: fixtureType("Water Closet", 4, 3) } : {}), levelId: "lvl-1", position: { x: x * FT, y: 3 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: `WC-${i + 1}`, values: {} });
        b.ok({ type: "route_run", idPrefix: `wc${i + 1}-d`, levelId: "lvl-1", domain: "pipe", size: PVC(3), elevationMm: 1 * FT, system: SAN, from: { kind: "part", partId: `wc-${i + 1}`, connectorId: "waste" }, points: [{ x: x * FT, y: 3 * FT, elevationMm: 1 * FT }, { x: x * FT, y: 0, elevationMm: 1 * FT }], to: { kind: "run_branch", segmentId: branch.id } });
      }
      b.ok({ type: "place_part", partId: "lav-1", typeId: "pt-lav", partType: fixtureType("Lavatory", 1, 1.25), levelId: "lvl-1", position: { x: -14 * FT, y: 3 * FT }, offsetMm: 2.5 * FT, rotationDeg: 0, mark: "L-1", values: {} });
      b.ok({ type: "route_run", idPrefix: "lav-d", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 1 * FT, system: SAN, from: { kind: "part", partId: "lav-1", connectorId: "waste" }, points: [{ x: -14 * FT, y: 3 * FT, elevationMm: 1 * FT }, { x: -14 * FT, y: 0, elevationMm: 1 * FT }], to: { kind: "run_branch", segmentId: branch.id } });
      if (lavVent) {
        b.ok({ type: "route_run", idPrefix: "lav-v", levelId: "lvl-1", domain: "pipe", size: PVC(1.5), elevationMm: 6 * FT, system: VENT, from: { kind: "part", partId: "lav-1", connectorId: "v" }, points: [{ x: -14 * FT, y: 3 * FT, elevationMm: 6 * FT }, { x: -11 * FT, y: 3 * FT, elevationMm: 6 * FT }] });
      }
      // A 4 DFU stack-vent limit: without the lavatory's vent the branch's 9 DFU rely on the stack vent.
      const rules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(b.head.elements));
      const tight = { ...rules, venting: { ...rules.venting, stackVentMaxDfu: 4 } };
      expect(stackCodes(b.head, tight)).toEqual(lavVent ? [] : ["stack_vent_over_dfu"]);
    }
  });
});
