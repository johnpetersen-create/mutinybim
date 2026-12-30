/**
 * @jest-environment node
 *
 * #1293: Vent stacks, VPC 904.5 vent headers, and VTRs:
 * - `stack.vented_dfu`: the DFU a stack vent, vent stack, 904.5 vent header, or VTR carries
 *   (the served drainage stack's base DFU for a stack vent or vent stack; the deduplicated sum
 *   over all connected drainage stacks for a 904.5 vent header / VTR).
 * - Typed `vents_stacks` / `vented_by` relationship (plus generic `serves` / `served_by`) from
 *   a vent stack / vent header / VTR to the drainage stack(s) it serves, for v2 schedules and tags.
 */
import {
  BUILTIN_LIBRARY_VERSION,
  DEFAULT_SETTINGS,
  asElementId,
  evaluateScheduleV2,
  fieldProviderRegistry,
  formatFieldTemplate,
  planCommit,
  servesOf,
  unresolvableTagStyleFields,
  type BimElement,
  type Command,
  type ModelState,
  type RiserSegment,
  type ScheduleDefinitionV2,
} from "@permitzip/bim-kernel";
import { openScheduleWithFallback, ScheduleDefinitionError } from "@permitzip/bim-kernel/schedules";
import {
  plumbingStarterTypes,
  resolveStackField,
  stackVentedByOf,
  stacksOf,
  ventServedStacksOf,
  ventStackIndex,
  ventedDfuOf,
} from "../src";

const FT = 304.8;
const IN = 25.4;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-v", kind: "vent" as const, name: "Vent" };

const STARTERS = plumbingStarterTypes(BUILTIN_LIBRARY_VERSION);
const VTR_TYPE = STARTERS.find((t) => t.definition.familyName === "Vent through roof")!.definition;
const CLEANOUT_TYPE = STARTERS.find((t) => t.definition.familyName.toLowerCase().includes("cleanout"))!.definition;

function commit(head: ModelState, command: Command): ModelState {
  const d = planCommit(
    head,
    [],
    {
      idempotencyKey: `k-${head.revision}-${command.type}`,
      baseRevision: head.revision,
      actor: { id: "avery", name: "Avery", kind: "human" },
      command,
    },
    () => "2026-12-30T15:00:00.000Z",
    [],
  );
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}

function build(commands: readonly Command[]): ModelState {
  let m: ModelState = { modelId: "vent-1293", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const levels: Command[] = [
    { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 10 * FT },
    { type: "create_level", levelId: "lvl-3", name: "Level 3", elevationMm: 20 * FT },
  ];
  for (const c of [...levels, ...commands]) m = commit(m, c);
  return m;
}

function pieceAt(model: ModelState, prefix: string, zFt: number): string {
  for (const el of Object.values(model.elements)) {
    if (el.kind !== "run_segment" || !el.id.startsWith(`${prefix}-s`)) continue;
    if (Math.abs(el.start.x - el.end.x) > 1 || Math.abs(el.start.y - el.end.y) > 1) continue;
    const lo = Math.min(el.start.z, el.end.z);
    const hi = Math.max(el.start.z, el.end.z);
    if (lo < zFt * FT && zFt * FT < hi) return el.id;
  }
  throw new Error(`no ${prefix} piece at ${zFt} ft`);
}

function topPiece(model: ModelState, prefix: string): string {
  const pieces = Object.values(model.elements).filter(
    (el) => el.kind === "run_segment" && el.id.startsWith(`${prefix}-s`) && Math.abs(el.start.x - el.end.x) < 1 && Math.abs(el.start.y - el.end.y) < 1,
  );
  const top = pieces.sort((a, b) =>
    a.kind === "run_segment" && b.kind === "run_segment" ? Math.max(b.start.z, b.end.z) - Math.max(a.start.z, a.end.z) : 0,
  )[0];
  if (!top) throw new Error(`no ${prefix} riser`);
  return top.id;
}

/**
 * Two 3-storey soil stacks (S-1 = 12 DFU, S-2 = 16 DFU) whose stack vents join a
 * VPC 904.5 vent header rising to VTR-1 (total 28 DFU), plus:
 * - an extra side-branch fixture vent from S-1 into S-1's stack vent (must NOT double-count S-1!)
 * - a disconnected vertical vent stack (`v-disc`)
 * - a disconnected VTR (`vtr-disc`)
 * - a non-VTR cleanout accessory (`fco-1`)
 */
function headerWithVtr(): ModelState {
  let m = build([
    { type: "save_connection_type", entry: { designator: "WC", trade: "plumbing", description: "Water closet", quantities: { dfu: 4 } } },
    { type: "route_run", idPrefix: "sa", levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: -1 * FT, system: SAN, flow: "against_points", points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0, elevationMm: 30 * FT }] },
  ]);
  m = commit(m, {
    type: "route_run", idPrefix: "sb", levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: 30 * FT, system: SAN,
    points: [{ x: 10 * FT, y: 15 * FT }, { x: 10 * FT, y: 15 * FT, elevationMm: -1 * FT }, { x: 10 * FT, y: 0 }],
    to: { kind: "run_branch", segmentId: "sa-s1" },
  } as Command);

  const points: Array<{ hostId: string; port: string; connectionType: string; mark: string; values?: { dfu: number } }> = [];
  // Stack A: 3 floors × 4 DFU = 12 DFU.
  for (const k of [1, 2, 3]) {
    const z = (4 + (k - 1) * 10) * FT;
    const id = `sa-wc${k}`;
    m = commit(m, {
      type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", size: pvc(3), elevationMm: z, system: SAN,
      points: [{ x: 26 * FT, y: 0 }, { x: 20 * FT, y: 0 }],
      to: { kind: "run_branch", segmentId: pieceAt(m, "sa", z / FT) },
    });
    points.push({ hostId: `${id}-s1`, port: "start", connectionType: "WC", mark: `SA-WC-${k}` });
  }
  // Stack B: 3 floors × 4 DFU + 1 floor × 4 DFU extra = 16 DFU.
  for (const k of [1, 2, 3]) {
    const z = (4 + (k - 1) * 10) * FT;
    const id = `sb-wc${k}`;
    m = commit(m, {
      type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", size: pvc(3), elevationMm: z, system: SAN,
      points: [{ x: 16 * FT, y: 15 * FT }, { x: 10 * FT, y: 15 * FT }],
      to: { kind: "run_branch", segmentId: pieceAt(m, "sb", z / FT) },
    });
    points.push({ hostId: `${id}-s1`, port: "start", connectionType: "WC", mark: `SB-WC-${k}` });
  }
  m = commit(m, {
    type: "route_run", idPrefix: "sb-extra", levelId: "lvl-1", domain: "pipe", size: pvc(3), elevationMm: 16 * FT, system: SAN,
    points: [{ x: 4 * FT, y: 15 * FT }, { x: 10 * FT, y: 15 * FT }],
    to: { kind: "run_branch", segmentId: pieceAt(m, "sb", 16) },
  });
  points.push({ hostId: "sb-extra-s1", port: "start", connectionType: "WC", mark: "SB-WC-4" });
  m = commit(m, { type: "create_load_point", points } as Command);

  // Name the two sanitary stacks S-1 (12 DFU) and S-2 (16 DFU).
  const sanStacks = stacksOf(m.elements).stacks.filter((s) => s.systemId === SAN.id);
  const stackA = sanStacks.find((s) => s.key.startsWith("sa-"))!;
  const stackB = sanStacks.find((s) => s.key.startsWith("sb-"))!;
  m = commit(m, {
    type: "name_stacks",
    stacks: [
      { stackId: "stk-1", pipeId: stackA.key, number: "S-1", name: "West Bath Stack" },
      { stackId: "stk-2", pipeId: stackB.key, number: "S-2", name: "East Bath Stack" },
    ],
  } as Command);

  // Place VTR-1 above stack B, disconnected VTR-2, and non-VTR cleanout FCO-1.
  m = commit(m, { type: "place_part", partId: "vtr-1", typeId: "t-vtr", partType: VTR_TYPE, levelId: "lvl-1", position: { x: 10 * FT, y: 15 * FT }, offsetMm: 44 * FT, mark: "VTR-1" });
  m = commit(m, { type: "place_part", partId: "vtr-disc", typeId: "t-vtr", levelId: "lvl-1", position: { x: 50 * FT, y: 50 * FT }, offsetMm: 44 * FT, mark: "VTR-DISC" });
  m = commit(m, { type: "place_part", partId: "fco-1", typeId: "t-fco", partType: CLEANOUT_TYPE, levelId: "lvl-1", position: { x: 2 * FT, y: 0 }, offsetMm: 0, mark: "FCO-1" });

  // Stack vents: A rises to 39 ft, B rises straight into VTR-1 at 44 ft.
  m = commit(m, {
    type: "route_run", idPrefix: "va", levelId: "lvl-1", domain: "pipe", size: pvc(3), system: VENT, elevationMm: 39 * FT,
    from: { kind: "run_end", elementId: topPiece(m, "sa"), port: "end" },
    points: [{ x: 20 * FT, y: 0 }],
  } as Command);
  m = commit(m, {
    type: "route_run", idPrefix: "vb", levelId: "lvl-1", domain: "pipe", size: pvc(3), system: VENT,
    from: { kind: "run_end", elementId: topPiece(m, "sb"), port: "start" },
    to: { kind: "part", partId: "vtr-1", connectorId: "v" },
    points: [{ x: 10 * FT, y: 15 * FT }],
  } as Command);
  // VPC 904.5 vent header joining A's stack vent into B's stack vent at 40 ft.
  m = commit(m, {
    type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: pvc(3), system: VENT, elevationMm: 40 * FT,
    from: { kind: "run_end", elementId: "va-s1", port: "end" },
    points: [{ x: 20 * FT, y: 15 * FT }, { x: 10 * FT, y: 15 * FT }],
    to: { kind: "run_branch", segmentId: "vb-s1" },
  } as Command);
  // Extra individual fixture vent for SA-WC-3 tying into va-s1 (must NOT double-count S-1's 12 DFU!).
  m = commit(m, {
    type: "route_run", idPrefix: "vl-extra", levelId: "lvl-1", domain: "pipe", size: pvc(1.5), elevationMm: 33 * FT, system: VENT,
    points: [{ x: 26 * FT, y: 0 }, { x: 20 * FT, y: 0 }],
    to: { kind: "run_branch", segmentId: "va-s1" },
  });
  m = commit(m, {
    type: "create_load_point",
    points: [{ hostId: "vl-extra-s1", port: "start", connectionType: "WC", mark: "SA-WC-3" }],
  } as Command);
  // Disconnected vertical vent stack (not tied to any drain or fixture).
  m = commit(m, {
    type: "route_run", idPrefix: "v-disc", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: VENT, elevationMm: 0,
    points: [{ x: 60 * FT, y: 0 }, { x: 60 * FT, y: 0, elevationMm: 20 * FT }],
  });
  return m;
}

/** A dedicated vent stack (parallel to a soil stack, joined to its side below the top). */
function parallelVentStack(): ModelState {
  let m = build([
    { type: "save_connection_type", entry: { designator: "WC", trade: "plumbing", description: "Water closet", quantities: { dfu: 4 } } },
    { type: "route_run", idPrefix: "sa", levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: -2 * FT, system: SAN, flow: "against_points", points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0, elevationMm: 26 * FT }] },
  ]);
  const points: Array<{ hostId: string; port: string; connectionType: string; mark: string }> = [];
  for (const k of [1, 2, 3]) {
    const z = (4 + (k - 1) * 10) * FT;
    const id = `sa-wc${k}`;
    m = commit(m, {
      type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", size: pvc(3), elevationMm: z, system: SAN,
      points: [{ x: 16 * FT, y: 0 }, { x: 10 * FT, y: 0 }],
      to: { kind: "run_branch", segmentId: pieceAt(m, "sa", z / FT) },
    });
    points.push({ hostId: `${id}-s1`, port: "start", connectionType: "WC", mark: `WC-${k}` });
  }
  m = commit(m, { type: "create_load_point", points } as Command);
  const stackA = stacksOf(m.elements).stacks.find((s) => s.systemId === SAN.id)!;
  m = commit(m, { type: "name_stacks", stacks: [{ stackId: "stk-a", pipeId: stackA.key, number: "10", name: "Core Soil Stack" }] } as Command);
  // Parallel vent stack rising from 2 ft to 36 ft, tied into the side of stack A at 6 ft (below top).
  m = commit(m, {
    type: "route_run", idPrefix: "vs", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: VENT, elevationMm: 2 * FT,
    points: [{ x: 8 * FT, y: 0 }, { x: 8 * FT, y: 0, elevationMm: 36 * FT }],
  });
  m = commit(m, {
    type: "route_run", idPrefix: "vs-tie", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: VENT, elevationMm: 6 * FT,
    from: { kind: "run_branch", segmentId: pieceAt(m, "sa", 6) },
    points: [{ x: 10 * FT, y: 0 }, { x: 8 * FT, y: 0 }],
    to: { kind: "run_branch", segmentId: "vs-s1" },
  } as Command);
  return m;
}

describe("#1293 stack.vented_dfu and vents_stacks / vented_by relationships", () => {
  const model = headerWithVtr();
  const sanStacks = stacksOf(model.elements).stacks.filter((s) => s.systemId === SAN.id);
  const stack1 = sanStacks.find((s) => s.number === "S-1")!;
  const stack2 = sanStacks.find((s) => s.number === "S-2")!;

  it("registers stack.vented_dfu and the typed vents_stacks / vented_by relationships on the plumbing provider", () => {
    const reg = fieldProviderRegistry();
    for (const cls of ["mep.pipe", "mep.run_fitting", "mep.riser", "mep.pipe_accessory"] as const) {
      const f = reg.field(cls, "stack.vented_dfu");
      expect(f).toMatchObject({
        valueType: "quantity",
        kind: "fixture_units_drainage",
        unit: "DFU",
        aggregation: "none",
      });
      expect(reg.relationshipsFor(cls).map((r) => r.id)).toContain("vents_stacks");
      expect(reg.describePath(cls, "vents_stacks.stack.number")).toMatchObject({ ok: true, many: true, field: { path: "stack.number" } });
      expect(reg.describePath(cls, "vents_stacks.stack.dfu")).toMatchObject({ ok: true, many: true, field: { path: "stack.dfu", unit: "DFU" } });
    }
    expect(reg.relationship("vents_stacks")).toMatchObject({ inverse: "vented_by", cardinality: "many", to: ["mep.pipe"] });
    expect(reg.relationship("vented_by")).toMatchObject({ inverse: "vents_stacks", cardinality: "many" });
  });

  it("resolves stack.vented_dfu and served stacks on a stack vent, 904.5 vent header, and VTR without double-counting", () => {
    // Single stack vent on S-1 (12 DFU) — even with an extra WC vent branch tying into va-s1, S-1 is counted once!
    expect(ventedDfuOf(model.elements, "va-s1")).toBe(12);
    expect(resolveStackField(model.elements, "va-s1", "stack.vented_dfu")).toEqual({ value: 12, text: "12" });
    expect(resolveStackField(model.elements, "va-s1", "stack.dfu")).toEqual({ value: null, text: "" });
    expect(ventServedStacksOf(model.elements, "va-s1")).toEqual([stack1.key]);

    // VPC 904.5 vent header & VTR riser (vb-s1) + VTR-1 part: sum of S-1 (12) + S-2 (16) = 28 DFU.
    expect(ventedDfuOf(model.elements, "vb-s1")).toBe(28);
    expect(resolveStackField(model.elements, "vb-s1", "stack.vented_dfu")).toEqual({ value: 28, text: "28" });
    expect(ventServedStacksOf(model.elements, "vb-s1")).toEqual([stack1.key, stack2.key]);

    expect(ventedDfuOf(model.elements, "vtr-1")).toBe(28);
    expect(resolveStackField(model.elements, "vtr-1", "stack.vented_dfu")).toEqual({ value: 28, text: "28" });
    expect(ventServedStacksOf(model.elements, "vtr-1")).toEqual([stack1.key, stack2.key]);
    expect(servesOf(model.elements, model.elements["vtr-1"]!)).toEqual([stack1.key, stack2.key]);

    // Inverse vented_by on drainage stacks S-1 and S-2.
    expect(stackVentedByOf(model.elements, stack1.key)).toEqual(expect.arrayContaining(["va-s1", "vb-s1", "vtr-1"]));
    expect(stackVentedByOf(model.elements, stack2.key)).toEqual(expect.arrayContaining(["vb-s1", "vtr-1"]));
    expect(stackVentedByOf(model.elements, stack2.key)).not.toContain("va-s1");
  });

  it("resolves stack.vented_dfu and served stacks on a parallel vent stack tied below a drainage stack's top", () => {
    const m = parallelVentStack();
    const san = stacksOf(m.elements).stacks.find((s) => s.systemId === SAN.id)!;
    expect(san.dfuAtBase).toBe(12);
    expect(ventedDfuOf(m.elements, "vs-s1")).toBe(12);
    expect(ventServedStacksOf(m.elements, "vs-s1")).toEqual([san.key]);
    expect(stackVentedByOf(m.elements, san.key)).toEqual(["vs-s1"]);
  });

  it("returns null / empty honestly on disconnected vents, non-vent stacks, individual vents, and non-VTR accessories", () => {
    // Disconnected vertical vent stack and disconnected VTR: null, never 0.
    expect(ventedDfuOf(model.elements, "v-disc-s1")).toBeNull();
    expect(resolveStackField(model.elements, "v-disc-s1", "stack.vented_dfu")).toEqual({ value: null, text: "" });
    expect(ventServedStacksOf(model.elements, "v-disc-s1")).toEqual([]);

    expect(ventedDfuOf(model.elements, "vtr-disc")).toBeNull();
    expect(resolveStackField(model.elements, "vtr-disc", "stack.vented_dfu")).toEqual({ value: null, text: "" });
    expect(ventServedStacksOf(model.elements, "vtr-disc")).toEqual([]);

    // Non-vent sanitary stack: stack.vented_dfu is null, vents_stacks is empty (while stack.dfu stays 12).
    expect(resolveStackField(model.elements, stack1.key, "stack.dfu")).toEqual({ value: 12, text: "12" });
    expect(resolveStackField(model.elements, stack1.key, "stack.vented_dfu")).toEqual({ value: null, text: "" });
    expect(ventServedStacksOf(model.elements, stack1.key)).toEqual([]);

    // Individual branch vent (906.2, not a stack vent / vent stack / header).
    expect(ventedDfuOf(model.elements, "vl-extra-s1")).toBeNull();
    expect(ventServedStacksOf(model.elements, "vl-extra-s1")).toEqual([]);

    // Non-VTR pipe accessory (cleanout).
    expect(ventedDfuOf(model.elements, "fco-1")).toBeNull();
    expect(ventServedStacksOf(model.elements, "fco-1")).toEqual([]);
  });

  it("evaluates v2 schedules on mep.pipe and mep.pipe_accessory (VTR) with stack.vented_dfu, list/sum/count, and expand", () => {
    // 1. Pipe schedule listing vent stacks & 904.5 vent header with list(), sum(), count(), and expand on vents_stacks.
    const pipeDef: ScheduleDefinitionV2 = {
      name: "VENT STACK SCHEDULE",
      source: { kind: "classes", classes: ["mep.pipe"], includeSubclasses: true },
      columns: [
        { id: "served_nums", kind: "aggregate", fn: "list", relationship: "vents_stacks", path: "stack.number", heading: "STACKS SERVED" },
        { id: "served_names", kind: "aggregate", fn: "list", relationship: "vents_stacks", path: "stack.name", heading: "STACK NAMES" },
        { id: "served_count", kind: "aggregate", fn: "count", relationship: "vents_stacks", heading: "COUNT" },
        { id: "served_sum", kind: "aggregate", fn: "sum", relationship: "vents_stacks", path: "stack.dfu", heading: "SUM DFU" },
        { id: "vented_dfu", kind: "field", path: "stack.vented_dfu", heading: "VENTED DFU" },
        { id: "served_expand", kind: "expand", relationship: "vents_stacks", columns: ["stack.number", "stack.dfu"], paper: "nested", heading: "SERVED" },
      ],
      filters: [{ path: "stack.vented_dfu", op: "present" }],
      sort: [{ path: "stack.vented_dfu", direction: "desc" }],
      groups: [],
      grandTotals: false,
      showAutoCount: false,
      itemize: false,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.5, emptyText: "NONE" },
    };
    const pipeSet = openScheduleWithFallback(model, pipeDef, { viewId: "sched-vent-pipes", revision: model.revision }).rows();
    const pipePrinted = evaluateScheduleV2(pipeSet, pipeDef, "imperial");
    // Row 0: 904.5 header / VTR riser (S-1, S-2 -> 28 DFU) with 2 nested child columns; child rows print S-1 & S-2.
    expect(pipePrinted.rows[0]).toEqual(["S-1, S-2", "West Bath Stack, East Bath Stack", "2 ea", "28.0 DFU", "28.0 DFU", "", ""]);
    expect(pipePrinted.rows[1]).toEqual(["", "", "", "", "", "› S-1", "12.0 DFU"]);
    expect(pipePrinted.rows[2]).toEqual(["", "", "", "", "", "› S-2", "16.0 DFU"]);
    const headerKey = pipeSet.rowKeys[0]!;
    const childRows = pipeSet.children.get("served_expand")?.get(headerKey);
    expect(childRows?.rowCount).toBe(2);
    expect(childRows?.elementIds).toEqual([stack1.key, stack2.key]);
    // Disconnected vent stack must not appear in filtered rows.
    expect(pipeSet.elementIds.flat()).not.toContain("v-disc-s1");

    // 2. VTR schedule on mep.pipe_accessory.
    const vtrDef: ScheduleDefinitionV2 = {
      name: "VTR SCHEDULE",
      source: { kind: "classes", classes: ["mep.pipe_accessory"], includeSubclasses: true },
      columns: [
        { id: "mark", kind: "field", path: "mark", heading: "MARK" },
        { id: "served", kind: "aggregate", fn: "list", relationship: "vents_stacks", path: "stack.number", heading: "SERVES STACKS" },
        { id: "vented_dfu", kind: "field", path: "stack.vented_dfu", heading: "VENTED DFU" },
      ],
      filters: [{ path: "mark", op: "contains", value: "VTR" }],
      sort: [{ path: "mark", direction: "asc" }],
      groups: [],
      grandTotals: false,
      itemize: true,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.5, emptyText: "NONE" },
    };
    const vtrSet = openScheduleWithFallback(model, vtrDef, { viewId: "sched-vtrs", revision: model.revision }).rows();
    const vtrPrinted = evaluateScheduleV2(vtrSet, vtrDef, "imperial");
    expect(vtrPrinted.rows).toEqual([
      ["VTR-1", "S-1, S-2", "28.0 DFU"],
      ["VTR-DISC", "", ""],
    ]);

    // 3. Inverse relationship: drainage stack schedule listing its VTR / vents via vented_by.
    const drainDef: ScheduleDefinitionV2 = {
      name: "DRAINAGE STACK VENTS",
      source: { kind: "classes", classes: ["mep.pipe"], includeSubclasses: true },
      columns: [
        { id: "num", kind: "field", path: "stack.number", heading: "STACK" },
        { id: "dfu", kind: "field", path: "stack.dfu", heading: "DFU" },
        { id: "vtr", kind: "aggregate", fn: "list", relationship: "vented_by", path: "mark", heading: "VTR" },
      ],
      filters: [{ path: "stack.number", op: "present" }],
      sort: [{ path: "stack.number", direction: "asc" }],
      groups: [],
      grandTotals: false,
      showAutoCount: false,
      itemize: false,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.5, emptyText: "NONE" },
    };
    const drainSet = openScheduleWithFallback(model, drainDef, { viewId: "sched-drain-vents", revision: model.revision }).rows();
    const drainPrinted = evaluateScheduleV2(drainSet, drainDef, "imperial");
    expect(drainPrinted.rows).toEqual([
      ["S-1", "12.0 DFU", "VTR-1"],
      ["S-2", "16.0 DFU", "VTR-1"],
    ]);
  });

  it("refuses a grand total on stack.vented_dfu because headers already sum the stacks feeding them", () => {
    const badDef: ScheduleDefinitionV2 = {
      name: "BAD TOTAL",
      source: { kind: "classes", classes: ["mep.pipe"], includeSubclasses: true },
      columns: [{ id: "vented_dfu", kind: "field", path: "stack.vented_dfu", heading: "VENTED DFU", total: true }],
      filters: [{ path: "stack.vented_dfu", op: "present" }],
      sort: [],
      groups: [],
      grandTotals: true,
      itemize: false,
      presentation: { kind: "list" },
      display: { textSizeMm: 2.5, emptyText: "NONE" },
    };
    expect(() => openScheduleWithFallback(model, badDef, { viewId: "sched-bad", revision: model.revision })).toThrow(ScheduleDefinitionError);
  });

  it("prints stack.vented_dfu and vents_stacks hops in tags and passes tag-style field validation", () => {
    expect(unresolvableTagStyleFields(["{mark}", "{stack.vented_dfu} DFU", "SERVES {vents_stacks.stack.number}"])).toEqual([]);
    expect(formatFieldTemplate(model.elements, "vtr-1", "{mark} · {stack.vented_dfu} DFU · STACKS {vents_stacks.stack.number}").text).toBe(
      "VTR-1 · 28 DFU · STACKS S-1, S-2",
    );
    expect(formatFieldTemplate(model.elements, "va-s1", "{stack.vented_dfu} DFU ({vents_stacks.stack.number})").text).toBe("12 DFU (S-1)");
    expect(formatFieldTemplate(model.elements, "v-disc-s1", "[{stack.vented_dfu} DFU]").text).toBe("");
    expect(formatFieldTemplate(model.elements, stack1.key, "[VENTED BY {vented_by.mark}]").text).toBe("VENTED BY VTR-1");
  });

  it("resolves stack.vented_dfu and vents_stacks on co-located vent riser segments without cross-service bleed", () => {
    const riser = (id: string, riserId: string, service: RiserSegment["service"], x: number, y: number): RiserSegment => ({
      id: asElementId(id),
      version: 1,
      authoredRev: {},
      kind: "riser_segment",
      partition: { level: "Level 1", zone: "main", discipline: service === "air" ? "mechanical" : "plumbing" },
      riserId,
      service,
      position: { x, y },
      profile: { shape: "round", diameter: 3 * IN },
    });
    const elements: Record<string, BimElement> = {
      ...model.elements,
      "rs-v-b": riser("rs-v-b", "VTR-1", "vent", 10 * FT, 15 * FT),
      "rs-v-disc": riser("rs-v-disc", "V-DISC", "vent", 60 * FT, 0),
      "rs-air": riser("rs-air", "SA-1", "air", 10 * FT, 15 * FT),
    };
    expect(resolveStackField(elements, "rs-v-b", "stack.vented_dfu")).toEqual({ value: 28, text: "28" });
    expect(ventServedStacksOf(elements, "rs-v-b")).toEqual([stack1.key, stack2.key]);
    expect(resolveStackField(elements, "rs-v-disc", "stack.vented_dfu")).toEqual({ value: null, text: "" });
    expect(ventServedStacksOf(elements, "rs-v-disc")).toEqual([]);
    expect(resolveStackField(elements, "rs-air", "stack.vented_dfu")).toBeNull();
    expect(ventServedStacksOf(elements, "rs-air")).toEqual([]);
  });

  it("caches ventStackIndex per immutable Elements snapshot and recomputes when elements change", () => {
    const a = ventStackIndex(model.elements);
    const b = ventStackIndex(model.elements);
    expect(a).toBe(b);
    const next = { ...model.elements };
    const c = ventStackIndex(next);
    expect(c).not.toBe(a);
    expect(c.byElement.get(asElementId("vtr-1"))?.ventedDfu).toBe(28);
  });
});
