/**
 * @jest-environment node
 *
 * #1182: stack-vent-check enforces IPC 913.2, Table 913.4 per-branch-interval limits,
 * and judges water-closet stacks under IPC 917 / Table 917.2:
 *
 *  1. IPC 913.2 (Waste stack vent installation):
 *     - Prohibits water closets and urinals on a waste stack vent.
 *     - Prohibits horizontal and vertical (45°) offsets between the lowest and highest
 *       fixture drain connections on a waste stack vent (while allowing offsets above
 *       the highest or below the lowest fixture connection).
 *  2. IPC Table 913.4 (per-branch-interval column):
 *     - 1-1/2" = 1 DFU per branch interval (total 2 DFU).
 *     - 2" = 2 DFU per branch interval (total 4 DFU).
 *     - 2-1/2" and larger = no per-branch-interval limit (governed by total stack column).
 *     - Branch intervals follow IPC 202 (8 ft between connections, measured down from highest).
 *  3. IPC 917 / Table 917.2 (Single-stack vent system for stacks carrying water closets):
 *     - Minimum 3" stack diameter; 3" serves at most 2 water closets (IPC 917.2).
 *     - Full-size stack vent (IPC 917.2).
 *     - Height bands (< 75 ft, 75 to < 160 ft, >= 160 ft), NP cells, and total connected DFU
 *       (IPC Table 917.2), plus project override `venting.stackVentMaxDfu`.
 *  4. Lint rule `stack-vent-check` emits version 2 findings with distinct `subject` codes
 *     so multiple violations on one stack do not collide and can be accepted independently.
 */
import {
  DEFAULT_SETTINGS,
  elementsOfKind,
  planCommit,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type ParamDef,
  type PartTypeDefinition,
  type RunSegment,
  type RunSize,
} from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, type Finding } from "@permitzip/bim-lint";
import { checkStackVenting, plumbingRules } from "../src";
import { projectPlumbingSettings } from "../src/routing/pipe/plumbing-catalog";
import { resolvePlumbingCodeRulesFromEntry } from "../src/routing/pipe/plumbing-settings";

const FT = 304.8;
const IN = 25.4;
const PVC = (inches: number): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material: "pvc" });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const WASTE_STACK_SAN = { id: "sys-wsv", kind: "sanitary" as const, name: "Waste Stack Vent" };
const SINGLE_STACK_SAN = { id: "sys-ssv", kind: "sanitary" as const, name: "Single Stack Vent" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };
const numParam = (name: string, label: string): ParamDef => ({ name, label, kind: "number", unit: "none" });
const textParam = (name: string, label: string): ParamDef => ({ name, label, kind: "text" });
const NOW = "2026-12-30T00:00:00.000Z";

function fixtureType(
  familyName: string,
  dfu: number,
  wasteIn: number,
  extra?: { readonly starter?: string; readonly ventMethod?: string },
): PartTypeDefinition {
  const typeParams: ParamDef[] = [numParam("dfu", "DFU")];
  const typeValues: Record<string, string | number | boolean> = { dfu };
  if (extra?.starter) {
    typeParams.push(textParam("default_connection_type", "Starter"));
    typeValues.default_connection_type = extra.starter;
  }
  if (extra?.ventMethod) {
    typeParams.push(textParam("vent_method", "Vent method"));
    typeValues.vent_method = extra.ventMethod;
  }
  return {
    familyName,
    typeName: "Standard",
    category: "plumbing_fixture",
    typeParams,
    typeValues,
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [
      { id: "waste", label: "Waste", domain: "pipe", systemKind: "sanitary", position: [0, 0, 0], direction: [0, 0, -1], shape: "round", diameter: wasteIn * IN, flowDirection: "out" },
      { id: "v", label: "Vent", domain: "pipe", systemKind: "vent", position: [0, 0, 400], direction: [0, 0, 1], shape: "round", diameter: 1.5 * IN, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 200], size: [400, 400, 400] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }],
    source: { kind: "builtin", libraryVersion: "test" },
  };
}

let seq = 0;

class StackTestBuilding {
  head: ModelState = { modelId: "issue-1182", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  constructor(levels: readonly { readonly id: string; readonly name: string; readonly elevFt: number }[] = [{ id: "lvl-1", name: "Level 1", elevFt: 0 }]) {
    for (const l of levels) {
      this.ok({ type: "create_level", levelId: l.id, name: l.name, elevationMm: l.elevFt * FT });
    }
  }
  ok(command: Command): ModelState {
    seq += 1;
    const d = withUpgradePolicy(() => true, () =>
      planCommit(
        this.head,
        [],
        { idempotencyKey: `issue-1182-${seq}`, baseRevision: this.head.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command },
        () => NOW,
      ),
    );
    if (!d.ok) throw new Error(`expected ${command.type} to commit: ${d.error.message}`);
    this.head = d.model;
    return this.head;
  }
}

function addStraightStack(
  b: StackTestBuilding,
  opts: {
    readonly stackIn: number;
    readonly ventIn: number;
    readonly baseFt?: number;
    readonly topFt: number;
    readonly ventTopFt?: number;
    readonly system?: typeof SAN;
  },
): string {
  const baseFt = opts.baseFt ?? -2;
  const ventTopFt = opts.ventTopFt ?? opts.topFt + 8;
  const system = opts.system ?? SAN;
  b.ok({
    type: "route_run",
    idPrefix: "stk",
    levelId: "lvl-1",
    domain: "pipe",
    size: PVC(opts.stackIn),
    elevationMm: opts.topFt * FT,
    flow: "with_points",
    system,
    points: [
      { x: 0, y: 0, elevationMm: opts.topFt * FT },
      { x: 0, y: 0, elevationMm: baseFt * FT },
      { x: 20 * FT, y: 0, elevationMm: baseFt * FT },
    ],
  });
  b.ok({
    type: "route_run",
    idPrefix: "sv",
    levelId: "lvl-1",
    domain: "pipe",
    size: PVC(opts.ventIn),
    elevationMm: opts.topFt * FT,
    system: VENT,
    points: [
      { x: 0, y: 0, elevationMm: opts.topFt * FT },
      { x: 0, y: 0, elevationMm: ventTopFt * FT },
    ],
  });
  return "stk-s1";
}

function joinSegment(
  b: StackTestBuilding,
  id: string,
  typeId: string,
  def: PartTypeDefinition | null,
  at: {
    readonly levelId?: string;
    readonly x: number;
    readonly y: number;
    readonly offsetFt: number;
    readonly joinX?: number;
    readonly joinY?: number;
    readonly joinFt: number;
    readonly branchIn: number;
    readonly segmentId: string;
    readonly system?: typeof SAN;
  },
): void {
  b.ok({
    type: "place_part",
    partId: id,
    typeId,
    ...(def ? { partType: def } : {}),
    levelId: at.levelId ?? "lvl-1",
    position: { x: at.x * FT, y: at.y * FT },
    offsetMm: at.offsetFt * FT,
    rotationDeg: 0,
    mark: id.toUpperCase(),
    values: {},
  });
  b.ok({
    type: "route_run",
    idPrefix: `${id}-br`,
    levelId: "lvl-1",
    domain: "pipe",
    size: PVC(at.branchIn),
    elevationMm: at.joinFt * FT,
    system: at.system ?? SAN,
    from: { kind: "part", partId: id, connectorId: "waste" },
    points: [
      { x: at.x * FT, y: at.y * FT, elevationMm: at.joinFt * FT },
      { x: (at.joinX ?? 0) * FT, y: (at.joinY ?? 0) * FT, elevationMm: at.joinFt * FT },
    ],
    to: { kind: "run_branch", segmentId: at.segmentId },
  });
}

function runStackLint(model: ModelState): Finding[] {
  const e = new LintEngine(plumbingRules);
  e.build(model);
  return e.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule === "stack-vent-check");
}

// ------------------------------------------------------------------ 1. IPC 913.2: Waste stack vent eligibility & offsets

describe("#1182 IPC 913.2: waste stack vent prohibited fixtures and offsets", () => {
  it("flags a urinal discharging into a waste stack vent (IPC 913.2)", () => {
    const b = new StackTestBuilding();
    const stk = addStraightStack(b, { stackIn: 3, ventIn: 3, topFt: 14 });
    joinSegment(b, "ur-1", "pt-ur", fixtureType("Urinal", 2, 2, { starter: "UR" }), { x: 0, y: 4, offsetFt: 3, joinFt: 1.5, branchIn: 2, segmentId: stk });
    joinSegment(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: 0, y: -4, offsetFt: 11, joinFt: 9.5, branchIn: 1.5, segmentId: stk });

    const findings = checkStackVenting(b.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_prohibited_fixture"]);
    expect(findings[0]!.cite).toContain("IPC 913.2");
    expect(findings[0]!.message).toMatch(/urinal.*UR-1/i);
    expect([...findings[0]!.elementIds].sort()).toEqual(["stk-s1", "ur-1"]);
  });

  it("flags a water closet on a stack explicitly declared as a waste stack vent (IPC 913.2)", () => {
    const b = new StackTestBuilding();
    const stk = addStraightStack(b, { stackIn: 3, ventIn: 3, topFt: 14, system: WASTE_STACK_SAN });
    joinSegment(b, "wc-1", "pt-wc", fixtureType("Water Closet", 3, 3, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3, joinFt: 1.5, branchIn: 3, segmentId: stk, system: WASTE_STACK_SAN });
    joinSegment(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: 0, y: -4, offsetFt: 11, joinFt: 9.5, branchIn: 1.5, segmentId: stk, system: WASTE_STACK_SAN });

    const findings = checkStackVenting(b.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_prohibited_fixture"]);
    expect(findings[0]!.cite).toContain("IPC 913.2");
    expect(findings[0]!.message).toMatch(/water closet.*WC-1/i);
  });

  it("flags a horizontal offset between the lowest and highest fixture drain connections (IPC 913.2)", () => {
    const b = new StackTestBuilding();
    // Upper vertical (14 -> 6 ft) at x=0, horizontal offset (0 -> 3 ft) at z=6 ft, lower vertical (6 -> -2 ft) at x=3 ft, building drain at -2 ft.
    b.ok({
      type: "route_run",
      idPrefix: "stk",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(3),
      elevationMm: 14 * FT,
      flow: "with_points",
      system: SAN,
      points: [
        { x: 0, y: 0, elevationMm: 14 * FT },
        { x: 0, y: 0, elevationMm: 6 * FT },
        { x: 3 * FT, y: 0, elevationMm: 6 * FT },
        { x: 3 * FT, y: 0, elevationMm: -2 * FT },
        { x: 20 * FT, y: 0, elevationMm: -2 * FT },
      ],
    });
    b.ok({
      type: "route_run",
      idPrefix: "sv",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(3),
      elevationMm: 14 * FT,
      system: VENT,
      points: [
        { x: 0, y: 0, elevationMm: 14 * FT },
        { x: 0, y: 0, elevationMm: 22 * FT },
      ],
    });
    const segs = elementsOfKind(b.head.elements, "run_segment").filter((s) => s.id.startsWith("stk-"));
    const upper = segs.find((s) => Math.min(s.start.z, s.end.z) >= 5.5 * FT && Math.abs(s.end.z - s.start.z) > 4 * FT) as RunSegment;
    const offset = segs.find((s) => Math.abs(s.end.x - s.start.x) > 2 * FT && Math.min(s.start.z, s.end.z) > 5 * FT) as RunSegment;
    const lower = segs.find((s) => Math.max(s.start.z, s.end.z) <= 6.5 * FT && Math.abs(s.end.z - s.start.z) > 4 * FT) as RunSegment;
    expect(upper && offset && lower).toBeTruthy();

    joinSegment(b, "ks-2", "pt-ks", fixtureType("Kitchen Sink", 2, 1.5), { x: 0, y: 4, offsetFt: 11, joinX: 0, joinFt: 10, branchIn: 1.5, segmentId: upper.id });
    joinSegment(b, "ks-1", "pt-ks", null, { x: 3, y: 4, offsetFt: 3, joinX: 3, joinFt: 2, branchIn: 1.5, segmentId: lower.id });

    const findings = checkStackVenting(b.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_offset_between_fixtures"]);
    expect(findings[0]!.cite).toContain("IPC 913.2");
    expect(findings[0]!.anchorId).toBe(offset.id);
    expect(findings[0]!.elementIds).toContain(offset.id);

    // A large upper section cannot grant its capacity to the smaller lower one.
    const connected = b.head.elements[lower.id];
    if (connected?.kind !== "run_segment") throw new Error("missing connected lower stack");
    const reduced = { elements: { ...b.head.elements, [lower.id]: { ...connected, size: PVC(1.5) } } };
    const mixed = checkStackVenting(reduced);
    expect(mixed.map((f) => f.code)).toEqual(expect.arrayContaining(["stack_vent_nonuniform", "stack_vent_over_dfu"]));
    expect(mixed.find((f) => f.code === "stack_vent_nonuniform")?.cite).toContain("IPC 913.4");
  });

  it("flags a 45-degree vertical offset between the lowest and highest fixture drain connections (IPC 913.2)", () => {
    const b = new StackTestBuilding();
    // Route an offset stack, then tilt the middle offset segment to a true 45° vertical offset (7 ft -> 5 ft over 2 ft horizontally).
    b.ok({
      type: "route_run",
      idPrefix: "stk",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(3),
      elevationMm: 14 * FT,
      flow: "with_points",
      system: SAN,
      points: [
        { x: 0, y: 0, elevationMm: 14 * FT },
        { x: 0, y: 0, elevationMm: 7 * FT },
        { x: 2 * FT, y: 0, elevationMm: 7 * FT },
        { x: 2 * FT, y: 0, elevationMm: -2 * FT },
        { x: 20 * FT, y: 0, elevationMm: -2 * FT },
      ],
    });
    b.ok({
      type: "route_run",
      idPrefix: "sv",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(3),
      elevationMm: 14 * FT,
      system: VENT,
      points: [
        { x: 0, y: 0, elevationMm: 14 * FT },
        { x: 0, y: 0, elevationMm: 22 * FT },
      ],
    });
    const segs = elementsOfKind(b.head.elements, "run_segment").filter((s) => s.id.startsWith("stk-"));
    const upper = segs.find((s) => Math.max(s.start.z, s.end.z) > 12 * FT) as RunSegment;
    const mid = segs.find((s) => Math.abs(s.end.x - s.start.x) > FT && Math.min(s.start.z, s.end.z) > 5 * FT) as RunSegment;
    const lower = segs.find((s) => Math.abs(s.end.x - s.start.x) < 1 && Math.min(s.start.z, s.end.z) < 0) as RunSegment;
    expect(upper && mid && lower).toBeTruthy();

    joinSegment(b, "ks-2", "pt-ks", fixtureType("Kitchen Sink", 2, 1.5), { x: 0, y: 4, offsetFt: 12, joinX: 0, joinFt: 10, branchIn: 1.5, segmentId: upper.id });
    joinSegment(b, "ks-1", "pt-ks", null, { x: 2, y: 4, offsetFt: 3.5, joinX: 2, joinFt: 2, branchIn: 1.5, segmentId: lower.id });

    // Convert `mid` to a true 45-degree vertical offset (0,0,7 ft -> 2 ft,0,5 ft) so `isVerticalLeg` is true while `!isPlumbVertical`.
    const curMid = b.head.elements[mid.id] as RunSegment;
    const curLower = b.head.elements[lower.id] as RunSegment;
    const tiltedModel: ModelState = {
      ...b.head,
      elements: {
        ...b.head.elements,
        [mid.id]: { ...curMid, start: { x: 0, y: 0, z: 7 * FT }, end: { x: 2 * FT, y: 0, z: 5 * FT } },
        [lower.id]: {
          ...curLower,
          start: curLower.start.z > curLower.end.z ? { ...curLower.start, z: 5 * FT } : curLower.start,
          end: curLower.end.z > curLower.start.z ? { ...curLower.end, z: 5 * FT } : curLower.end,
        },
      },
    };

    const findings = checkStackVenting(tiltedModel);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_offset_between_fixtures"]);
    expect(findings[0]!.cite).toContain("IPC 913.2");
    expect(findings[0]!.anchorId).toBe(mid.id);
  });

  it("permits an offset located below the lowest fixture connection or above the highest fixture connection", () => {
    // Both fixtures connect on the upper plumb segment (10 ft and 14 ft); the horizontal offset is at 3 ft, below both.
    const b = new StackTestBuilding();
    b.ok({
      type: "route_run",
      idPrefix: "stk",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(3),
      elevationMm: 18 * FT,
      flow: "with_points",
      system: SAN,
      points: [
        { x: 0, y: 0, elevationMm: 18 * FT },
        { x: 0, y: 0, elevationMm: 3 * FT },
        { x: 3 * FT, y: 0, elevationMm: 3 * FT },
        { x: 3 * FT, y: 0, elevationMm: -2 * FT },
        { x: 20 * FT, y: 0, elevationMm: -2 * FT },
      ],
    });
    b.ok({
      type: "route_run",
      idPrefix: "sv",
      levelId: "lvl-1",
      domain: "pipe",
      size: PVC(3),
      elevationMm: 18 * FT,
      system: VENT,
      points: [
        { x: 0, y: 0, elevationMm: 18 * FT },
        { x: 0, y: 0, elevationMm: 26 * FT },
      ],
    });
    const upper = elementsOfKind(b.head.elements, "run_segment").find((s) => s.id.startsWith("stk-") && Math.max(s.start.z, s.end.z) > 15 * FT) as RunSegment;
    joinSegment(b, "ks-2", "pt-ks", fixtureType("Kitchen Sink", 2, 1.5), { x: 0, y: 4, offsetFt: 15, joinX: 0, joinFt: 14, branchIn: 1.5, segmentId: upper.id });
    joinSegment(b, "ks-1", "pt-ks", null, { x: 0, y: -4, offsetFt: 7, joinX: 0, joinFt: 6, branchIn: 1.5, segmentId: upper.id });

    expect(checkStackVenting(b.head)).toEqual([]);
  });
});

// ------------------------------------------------------------------ 2. IPC Table 913.4: Per-branch-interval DFU limits

describe("#1182 IPC Table 913.4: per-branch-interval DFU limits", () => {
  it("1-1/2\" waste stack: 2 DFU split across two branch intervals (>= 8 ft) passes; 2 DFU in one branch interval (< 8 ft) fails", () => {
    // Compliant: 1 DFU at 2 ft and 1 DFU at 10.5 ft (8.5 ft apart -> 2 branch intervals, 1 DFU each, 2 DFU total)
    const pass = new StackTestBuilding();
    const stkPass = addStraightStack(pass, { stackIn: 1.5, ventIn: 1.5, topFt: 14 });
    joinSegment(pass, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: 0, y: 4, offsetFt: 3, joinFt: 2, branchIn: 1.25, segmentId: stkPass });
    joinSegment(pass, "lav-2", "pt-lav", null, { x: 0, y: -4, offsetFt: 11.5, joinFt: 10.5, branchIn: 1.25, segmentId: stkPass });
    expect(checkStackVenting(pass.head)).toEqual([]);

    // Non-compliant: 1 DFU at 2 ft and 1 DFU at 9 ft (7 ft apart < 8 ft -> same branch interval = 2 DFU > 1 DFU; total 2 <= 2)
    const fail = new StackTestBuilding();
    const stkFail = addStraightStack(fail, { stackIn: 1.5, ventIn: 1.5, topFt: 14 });
    joinSegment(fail, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: 0, y: 4, offsetFt: 3, joinFt: 2, branchIn: 1.25, segmentId: stkFail });
    joinSegment(fail, "lav-2", "pt-lav", null, { x: 0, y: -4, offsetFt: 10, joinFt: 9, branchIn: 1.25, segmentId: stkFail });
    const findings = checkStackVenting(fail.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_branch_interval_over_dfu"]);
    expect(findings[0]!.cite).toContain("IPC Table 913.4");
    expect(findings[0]!.message).toMatch(/receives 2 DFU in one branch interval, exceeding the 1 DFU/);
  });

  it("2\" waste stack: 4 DFU split as 2 + 2 across two branch intervals passes; 3 DFU in one branch interval fails even though total <= 4", () => {
    // Compliant: 2 DFU at 2 ft + 2 DFU at 11 ft (9 ft apart -> 2 DFU/interval <= 2, 4 DFU total <= 4)
    const pass = new StackTestBuilding();
    const stkPass = addStraightStack(pass, { stackIn: 2, ventIn: 2, topFt: 14 });
    joinSegment(pass, "ks-1", "pt-ks", fixtureType("Kitchen Sink", 2, 1.5), { x: 0, y: 4, offsetFt: 3, joinFt: 2, branchIn: 1.5, segmentId: stkPass });
    joinSegment(pass, "ks-2", "pt-ks", null, { x: 0, y: -4, offsetFt: 12, joinFt: 11, branchIn: 1.5, segmentId: stkPass });
    expect(checkStackVenting(pass.head)).toEqual([]);

    // Non-compliant: 2 DFU at 2 ft + 1 DFU at 1.5 ft -> 3 DFU in one branch interval (> 2 DFU limit), total 3 <= 4
    const fail = new StackTestBuilding();
    const stkFail = addStraightStack(fail, { stackIn: 2, ventIn: 2, topFt: 10 });
    joinSegment(fail, "ks-1", "pt-ks", fixtureType("Kitchen Sink", 2, 1.5), { x: 0, y: 4, offsetFt: 3, joinFt: 2, branchIn: 1.5, segmentId: stkFail });
    joinSegment(fail, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: 0, y: -4, offsetFt: 2.5, joinFt: 1.5, branchIn: 1.5, segmentId: stkFail });
    const findings = checkStackVenting(fail.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_branch_interval_over_dfu"]);
    expect(findings[0]!.cite).toContain("IPC Table 913.4");
    expect(findings[0]!.message).toMatch(/receives 3 DFU in one branch interval, exceeding the 2 DFU/);
  });

  it("2-1/2\" and larger waste stacks have no per-branch-interval cap (8 DFU in one interval on 2-1/2\" passes)", () => {
    const b = new StackTestBuilding();
    const stk = addStraightStack(b, { stackIn: 2.5, ventIn: 2.5, topFt: 8 });
    joinSegment(b, "fs-1", "pt-fs", fixtureType("Floor Sink", 4, 2), { x: 0, y: 4, offsetFt: 3, joinFt: 2, branchIn: 2, segmentId: stk });
    joinSegment(b, "fs-2", "pt-fs", null, { x: 0, y: -4, offsetFt: 3, joinFt: 1.5, branchIn: 2, segmentId: stk });
    expect(checkStackVenting(b.head)).toEqual([]);
  });
});

// ------------------------------------------------------------------ 3. IPC 917 / Table 917.2: Single-stack vent systems (WC stacks)

describe("#1182 IPC 917 / Table 917.2: single-stack vent systems for water-closet stacks", () => {
  it("3\" single stack (< 75 ft) with 2 water closets and <= 24 DFU passes under IPC 917", () => {
    const b = new StackTestBuilding();
    const stk = addStraightStack(b, { stackIn: 3, ventIn: 3, topFt: 14 });
    joinSegment(b, "wc-1", "pt-wc", fixtureType("Water Closet", 3, 2, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3, joinFt: 1.5, branchIn: 2, segmentId: stk });
    joinSegment(b, "wc-2", "pt-wc", null, { x: 0, y: -4, offsetFt: 12, joinFt: 10.5, branchIn: 3, segmentId: stk });
    joinSegment(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: -4, y: 0, offsetFt: 4.5, joinFt: 3, branchIn: 1.5, segmentId: stk });
    // Total = 7 DFU <= 24, 2 WCs <= 2, stack vent = 3" == 3", height = 12.5 ft < 75 ft
    expect(checkStackVenting(b.head)).toEqual([]);
  });

  it("3\" single stack serving 3 water closets fails IPC 917.2 (max 2 WCs on a 3\" stack); upsizing to 4\" passes", () => {
    for (const [sizeIn, expected] of [[3, ["stack_vent_too_many_water_closets"]], [4, []]] as const) {
      const b = new StackTestBuilding();
      const stk = addStraightStack(b, { stackIn: sizeIn, ventIn: sizeIn, topFt: 24 });
      joinSegment(b, "wc-1", "pt-wc", fixtureType("Water Closet", 3, 2, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3, joinFt: 1.5, branchIn: 2, segmentId: stk });
      joinSegment(b, "wc-2", "pt-wc", null, { x: 0, y: -4, offsetFt: 12, joinFt: 10.5, branchIn: 3, segmentId: stk });
      joinSegment(b, "wc-3", "pt-wc", null, { x: -4, y: 0, offsetFt: 22, joinFt: 20.5, branchIn: 3, segmentId: stk });
      const findings = checkStackVenting(b.head);
      expect(findings.map((f) => f.code)).toEqual(expected);
      if (expected.length > 0) {
        expect(findings[0]!.cite).toContain("IPC 917.2");
        expect(findings[0]!.message).toMatch(/serves 3 water closets.*at most 2/);
      }
    }
  });

  it("2\" stack carrying water closets fails IPC Table 917.2 minimum 3\" diameter", () => {
    const b = new StackTestBuilding();
    const stk = addStraightStack(b, { stackIn: 2, ventIn: 2, topFt: 14 });
    joinSegment(b, "wc-1", "pt-wc", fixtureType("Water Closet", 3, 2, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3, joinFt: 1.5, branchIn: 2, segmentId: stk });
    joinSegment(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: 0, y: -4, offsetFt: 12, joinFt: 10.5, branchIn: 1.5, segmentId: stk });

    const findings = checkStackVenting(b.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_single_stack_not_permitted"]);
    expect(findings[0]!.cite).toContain("IPC Table 917.2");
    expect(findings[0]!.message).toMatch(/smaller than the 3" minimum/);
  });

  it("IPC 917.2 stack vent size: reduced stack vent on a 4\" single-stack WC stack cites IPC 917.2", () => {
    const b = new StackTestBuilding();
    const stk = addStraightStack(b, { stackIn: 4, ventIn: 3, topFt: 14 });
    joinSegment(b, "wc-1", "pt-wc", fixtureType("Water Closet", 3, 2, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3, joinFt: 1.5, branchIn: 2, segmentId: stk });
    joinSegment(b, "wc-2", "pt-wc", null, { x: 0, y: -4, offsetFt: 12, joinFt: 10.5, branchIn: 3, segmentId: stk });

    const findings = checkStackVenting(b.head);
    expect(findings.map((f) => f.code)).toEqual(["stack_vent_undersized"]);
    expect(findings[0]!.cite).toContain("IPC 917.2");
  });

  it("distinguishes a full-size waste stack vent from a matching single-stack vent", () => {
    for (const system of [WASTE_STACK_SAN, SINGLE_STACK_SAN]) {
      const b = new StackTestBuilding();
      const stk = addStraightStack(b, { stackIn: 3, ventIn: 4, topFt: 14, system });
      joinSegment(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: 0, y: 4, offsetFt: 3, joinFt: 1.5, branchIn: 1.5, segmentId: stk, system });
      const findings = checkStackVenting(b.head);
      expect(findings.map((f) => f.code)).toEqual(system === WASTE_STACK_SAN ? [] : ["stack_vent_oversized"]);
      const withoutVent = { elements: Object.fromEntries(Object.entries(b.head.elements).filter(([id]) => id !== "sv-s1")) };
      expect(checkStackVenting(withoutVent).map((f) => f.code)).toEqual(["stack_vent_missing"]);
    }
  });

  it("IPC Table 917.2 height bands: 3\" at 80 ft is NP; 4\" at 80 ft allows 24 DFU (25 DFU fails); 4\" at 165 ft is NP; 5\" at 165 ft allows 24 DFU", () => {
    // 3" at 80 ft height (base at 0 ft, highest connection at 80 ft -> 75 to < 160 ft band -> NP)
    const s3Tall = new StackTestBuilding();
    const stk3 = addStraightStack(s3Tall, { stackIn: 3, ventIn: 3, baseFt: 0, topFt: 84 });
    joinSegment(s3Tall, "wc-1", "pt-wc", fixtureType("Water Closet", 3, 3, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3.5, joinFt: 2, branchIn: 3, segmentId: stk3 });
    joinSegment(s3Tall, "wc-2", "pt-wc", null, { x: 0, y: -4, offsetFt: 81.5, joinFt: 80, branchIn: 3, segmentId: stk3 });
    const f3Tall = checkStackVenting(s3Tall.head);
    expect(f3Tall.map((f) => f.code)).toEqual(["stack_vent_single_stack_not_permitted"]);
    expect(f3Tall[0]!.cite).toContain("IPC Table 917.2");
    expect(f3Tall[0]!.message).toContain("75 to < 160 ft");
    // A custom DFU limit cannot turn a not-permitted height into an eligible size.
    const rules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(s3Tall.head.elements));
    const relaxed = { ...rules, venting: { ...rules.venting, stackVentMaxDfu: 75 } };
    expect(checkStackVenting(s3Tall.head, relaxed).map((f) => f.code)).toEqual(["stack_vent_single_stack_not_permitted"]);

    // 4" at 80 ft height: 24 DFU passes, 25 DFU fails Table 917.2
    for (const [dfu2, expected] of [[21, []], [22, ["stack_vent_over_dfu"]]] as const) {
      const s4Mid = new StackTestBuilding();
      const stk4 = addStraightStack(s4Mid, { stackIn: 4, ventIn: 4, baseFt: 0, topFt: 84 });
      joinSegment(s4Mid, "wc-1", "pt-wc", fixtureType("Water Closet", 3, 3, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3.5, joinFt: 2, branchIn: 3, segmentId: stk4 });
      joinSegment(s4Mid, "sh-1", "pt-sh", fixtureType("Shower Group", dfu2, 2), { x: 0, y: -4, offsetFt: 81.5, joinFt: 80, branchIn: 2, segmentId: stk4 });
      const findings = checkStackVenting(s4Mid.head);
      expect(findings.map((f) => f.code)).toEqual(expected);
      if (expected.length > 0) {
        expect(findings[0]!.cite).toContain("IPC Table 917.2");
        expect(findings[0]!.message).toMatch(/carries 25 DFU, exceeding the 24 DFU limit/);
      }
    }

    // 4" at 165 ft height (>= 160 ft band -> NP), 5" at 165 ft height with 24 DFU passes
    for (const [sizeIn, expected] of [[4, ["stack_vent_single_stack_not_permitted"]], [5, []]] as const) {
      const sTall = new StackTestBuilding([
        { id: "lvl-1", name: "Level 1", elevFt: 0 },
        { id: "lvl-16", name: "Level 16", elevFt: 160 },
      ]);
      const stk = addStraightStack(sTall, { stackIn: sizeIn, ventIn: sizeIn, baseFt: 0, topFt: 170 });
      const stkSegs = elementsOfKind(sTall.head.elements, "run_segment").filter((s) => s.id.startsWith("stk-") && Math.abs(s.end.z - s.start.z) > 2 * FT);
      const lowSeg = stkSegs.find((s) => Math.min(s.start.z, s.end.z) < 5 * FT) as RunSegment;
      const highSeg = stkSegs.find((s) => Math.max(s.start.z, s.end.z) > 165 * FT) ?? lowSeg;
      expect(stk && lowSeg && highSeg).toBeTruthy();
      joinSegment(sTall, "wc-1", "pt-wc", fixtureType("Water Closet", 4, 3, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3.5, joinFt: 2, branchIn: 3, segmentId: lowSeg.id });
      joinSegment(sTall, "sh-1", "pt-sh", fixtureType("Bath Group", 20, 2), { x: 0, y: -4, offsetFt: 166.5, joinFt: 165, branchIn: 2, segmentId: highSeg.id });
      const findings = checkStackVenting(sTall.head);
      expect(findings.map((f) => f.code)).toEqual(expected);
      if (expected.length > 0) {
        expect(findings[0]!.cite).toContain("IPC Table 917.2");
        expect(findings[0]!.message).toContain(">= 160 ft");
      }
    }
  });

  it("4\" single stack (< 75 ft) allows up to 225 DFU (higher than Table 913.4's 50 DFU waste stack limit)", () => {
    const b = new StackTestBuilding();
    const stk = addStraightStack(b, { stackIn: 4, ventIn: 4, baseFt: 0, topFt: 40, system: SINGLE_STACK_SAN });
    joinSegment(b, "wc-1", "pt-wc", fixtureType("Water Closet", 4, 3, { starter: "WC-FT" }), { x: 0, y: 4, offsetFt: 3.5, joinFt: 2, branchIn: 3, segmentId: stk, system: SINGLE_STACK_SAN });
    joinSegment(b, "grp-1", "pt-grp", fixtureType("Fixture Group", 100, 3), { x: 0, y: -4, offsetFt: 31.5, joinFt: 30, branchIn: 3, segmentId: stk, system: SINGLE_STACK_SAN });
    // 104 DFU <= 225 DFU under Table 917.2 (would have failed Table 913.4's 50 DFU limit!)
    expect(checkStackVenting(b.head)).toEqual([]);

    // Project override `venting.stackVentMaxDfu` still takes precedence when explicitly configured
    const rules = resolvePlumbingCodeRulesFromEntry(projectPlumbingSettings(b.head.elements));
    const capped = checkStackVenting(b.head, { ...rules, venting: { ...rules.venting, stackVentMaxDfu: 80 } });
    expect(capped.map((f) => f.code)).toEqual(["stack_vent_over_dfu"]);
    expect(capped[0]!.cite).toBe("Project plumbing settings (venting.stackVentMaxDfu)");
  });
});

// ------------------------------------------------------------------ 4. Lint rule integration: version 2 & distinct `subject`

describe("#1182 stack-vent-check lint rule emits version 2 findings with distinct subjects", () => {
  it("reports both total DFU and per-branch-interval DFU violations on the same 2\" stack without colliding", () => {
    const b = new StackTestBuilding();
    const stk = addStraightStack(b, { stackIn: 2, ventIn: 2, topFt: 8 });
    joinSegment(b, "ks-1", "pt-ks", fixtureType("Kitchen Sink", 2, 1.5), { x: 0, y: 4, offsetFt: 3, joinFt: 2, branchIn: 1.5, segmentId: stk });
    joinSegment(b, "ks-2", "pt-ks", null, { x: 0, y: -4, offsetFt: 3, joinFt: 1.5, branchIn: 1.5, segmentId: stk });
    joinSegment(b, "lav-1", "pt-lav", fixtureType("Lavatory", 1, 1.25), { x: -4, y: 0, offsetFt: 2.5, joinFt: 1, branchIn: 1.5, segmentId: stk });

    const lintFindings = runStackLint(b.head);
    expect(lintFindings.map((f) => f.subject).sort()).toEqual([
      "stack_vent_branch_interval_over_dfu",
      "stack_vent_over_dfu",
    ]);
    expect(lintFindings.every((f) => f.ruleVersion === "2")).toBe(true);
  });
});
