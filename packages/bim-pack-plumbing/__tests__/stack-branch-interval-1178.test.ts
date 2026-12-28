/**
 * @jest-environment node
 *
 * #1178: `plumbing.size_system` sized a sanitary stack by its total alone. IPC
 * 2021 Table 710.1(2) also limits the DFU entering one branch interval (90 on a
 * 4 in. stack, 200 on a 5 in.; a 4 in. stack's total is 240), and its note b
 * keeps every part of a stack at half its largest required size or more.
 *
 * Worked example: 100 DFU at 24 ft and 20 DFU at 4 ft on a 4 in. stack. The
 * total, 120, fits 4 in. (240), but 100 into one interval doesn't (90): 5 in.
 */
import { DEFAULT_SETTINGS, planCommit, type BimElement, type Command, type ModelState } from "@permitzip/bim-kernel";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import type { PipeSystemSizing } from "../src";
import { branchIntervalLoads, branchIntervals } from "../src/calc/plumbing/drain-capacity";

const registry = builtinCalcRegistry();
const FT = 304.8;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * 25.4, material: "pvc" as const });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };

function commit(head: ModelState, command: Command): ModelState {
  const d = planCommit(head, [], { idempotencyKey: `k-${head.revision}-${command.type}`, baseRevision: head.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-28T12:00:00.000Z", []);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}

function build(commands: readonly Command[]): ModelState {
  let m: ModelState = { modelId: "s1178", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const c of [{ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 } as Command, ...commands]) m = commit(m, c);
  return m;
}

function size(model: ModelState): PipeSystemSizing {
  const r = registry.run({ calc: "plumbing.size_system", inputs: { system_id: "sys-san" }, model, state: "VA" });
  if (!r.ok) throw new Error(r.reason);
  return r.run.detail as PipeSystemSizing;
}
const proposal = (s: PipeSystemSizing, id: string) => s.proposals.find((p) => p.segmentId === id);

interface Branch {
  readonly ft: number;
  readonly dfu: number;
}

/** Horizontal branches with the given load onto `host`, a stack at x = 20 ft. */
function branches(list: readonly Branch[], host = "san-s2", prefix = "b"): Command[] {
  return list.flatMap((b, i): Command[] => [
    { type: "save_connection_type", entry: { designator: `F${b.dfu}`, trade: "plumbing", description: `Fixture group ${b.dfu}`, quantities: { dfu: b.dfu, sizes: { w: '1-1/2"' } } } },
    { type: "route_run", idPrefix: `${prefix}${i}`, levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: b.ft * FT, slopeInPerFt: 0.25, system: SAN, points: [{ x: 26 * FT, y: 0 }, { x: 20 * FT, y: 0 }], to: { kind: "run_branch", segmentId: host } },
    { type: "create_load_point", points: [{ hostId: `${prefix}${i}-s1`, port: "start", connectionType: `F${b.dfu}`, mark: `${prefix}${i}` }] },
  ]);
}

/** A building drain to the outfall at x = 0 and a stack up from its far end. */
function stack(list: readonly Branch[], topFt = 30): ModelState {
  return build([
    { type: "route_run", idPrefix: "san", levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: -1 * FT, system: SAN, flow: "against_points", points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0, elevationMm: topFt * FT }] },
    ...branches(list),
  ]);
}

describe("branch intervals of a stack", () => {
  it("groups connections under 8 ft apart, measured down from the highest", () => {
    const at = (heightFt: number, dfu: number) => ({ heightMm: heightFt * FT, dfu });
    expect(branchIntervalLoads([at(4, 5), at(24, 10), at(17, 20), at(16, 40)])).toEqual([30, 40, 5]);
    expect(branchIntervalLoads([])).toEqual([]);
    expect(branchIntervals([24, 17, 16, 4].map((f) => f * FT))).toBe(2);
    expect(branchIntervals([])).toBe(0);
  });
});

describe("a stack is sized by the most entering one branch interval (Table 710.1(2))", () => {
  it("worked example: 120 DFU fits a 4 in. stack, 100 of it into one interval needs 5 in.", () => {
    const s = size(stack([{ ft: 24, dfu: 100 }, { ft: 4, dfu: 20 }]));
    const p = proposal(s, "san-s2");
    expect(p).toMatchObject({ role: "stack", carries: "120 DFU", proposedIn: 5, change: "up", governs: "Table 710.1(2), stack, 100 DFU into one branch interval" });
    expect(s.findings.find((f) => f.code === "undersized_pipe" && f.elementId === "san-s2")).toMatchObject({ severity: "error" });
  });

  it.each([
    ["90 DFU into one interval, the column's limit", [{ ft: 24, dfu: 90 }, { ft: 4, dfu: 30 }], 4],
    ["three floors of 80", [{ ft: 24, dfu: 80 }, { ft: 14, dfu: 80 }, { ft: 4, dfu: 80 }], 4],
    ["two branches of 50, 3 ft apart", [{ ft: 24, dfu: 50 }, { ft: 21, dfu: 50 }], 5],
    ["two branches of 50, 9 ft apart", [{ ft: 24, dfu: 50 }, { ft: 15, dfu: 50 }], 4],
  ])("%s", (_name, list, inches) => {
    expect(proposal(size(stack(list)), "san-s2")?.proposedIn).toBe(inches);
  });

  it("says so when no stack takes what enters one interval, though the total fits", () => {
    const s = size(stack([{ ft: 24, dfu: 1600 }]));
    expect(s.findings.find((f) => f.code === "no_size_fits" && f.elementId === "san-s2")?.message).toMatch(/^1600 DFU into one branch interval of the .* is beyond Table 710\.1\(2\)$/);
  });

  it("a fixture drop under a storey is not a stack: 3 DFU stays on the size its total needs", () => {
    const drop = size(stack([{ ft: 3, dfu: 3 }], 4));
    expect(proposal(drop, "san-s2")?.governs).not.toMatch(/branch interval/);
    const real = size(stack([{ ft: 24, dfu: 3 }]));
    expect(proposal(real, "san-s2")).toMatchObject({ proposedIn: 2, governs: "Table 710.1(2), stack, 3 DFU into one branch interval" });
  });
});

/** The stack in two pieces, lower and upper, joined end to end at 12 ft or through an offset `offsetFt` long. Returns the upper piece's id too. */
function twoPieces(lower: readonly Branch[], upper: readonly Branch[], offsetFt = 0): { readonly s: PipeSystemSizing; readonly upper: string } {
  const x = (20 + offsetFt) * FT;
  const up = offsetFt === 0 ? "up-s1" : "san-s4";
  const drain = { type: "route_run" as const, idPrefix: "san", levelId: "lvl-1", domain: "pipe" as const, size: pvc(4), elevationMm: -1 * FT, system: SAN, flow: "against_points" as const };
  const base = [{ x: 0, y: 0 }, { x: 20 * FT, y: 0, elevationMm: 12 * FT }];
  const pipe: Command[] = offsetFt === 0
    ? [{ ...drain, points: base }, { ...drain, idPrefix: "up", elevationMm: 40 * FT, from: { kind: "run_end", elementId: "san-s2", port: "end" }, points: [{ x, y: 0 }] }]
    : [{ ...drain, points: [...base, { x, y: 0, elevationMm: 12 * FT }, { x, y: 0, elevationMm: 40 * FT }] }];
  const upperBranches = branches(upper, up, "u").map((c): Command => (c.type === "route_run" ? { ...c, points: [{ x: x + 6 * FT, y: 0 }, { x, y: 0 }] } : c));
  return { s: size(build([...pipe, ...branches(lower), ...upperBranches])), upper: up };
}

describe("the parts of a stack", () => {
  it("count only the intervals at and above them", () => {
    const { s, upper } = twoPieces([{ ft: 4, dfu: 100 }], [{ ft: 34, dfu: 60 }, { ft: 24, dfu: 60 }]);
    expect(proposal(s, upper)).toMatchObject({ carries: "120 DFU", proposedIn: 4 });
    expect(proposal(s, "san-s2")).toMatchObject({ carries: "220 DFU", proposedIn: 5, governs: "Table 710.1(2), stack, 100 DFU into one branch interval" });
  });

  it("are never under half the stack's largest size (note b): 2 DFU above a 5 in. stack needs 2-1/2 in.", () => {
    const { s, upper } = twoPieces([{ ft: 4, dfu: 150 }], [{ ft: 34, dfu: 2 }]);
    expect(proposal(s, "san-s2")?.proposedIn).toBe(5);
    expect(proposal(s, upper)?.proposedIn).toBe(2.5);
    expect(proposal(s, upper)?.governs).toBe("at least half the stack's largest size, 5 in. (Table 710.1(2), note b)");
  });

  it.each([["a short offset, one stack", 6], ["a long offset, another stack above", 16]])("carry the units above through %s without counting them as one interval", (_name, offsetFt) => {
    const { s, upper } = twoPieces([], [{ ft: 34, dfu: 80 }, { ft: 24, dfu: 80 }], offsetFt);
    expect(proposal(s, upper)).toMatchObject({ role: "stack", carries: "160 DFU", proposedIn: 4 });
    expect(proposal(s, "san-s2")).toMatchObject({ role: "stack", carries: "160 DFU", governs: expect.not.stringMatching(/branch interval/) });
  });
});

function repeatedUnit(teeInGroup: boolean, dfu = 50, extra: readonly Branch[] = []): PipeSystemSizing {
  const m = stack([{ ft: 24, dfu }, ...extra]);
  const tee = Object.values(m.elements).find((e) => e.kind === "run_fitting" && e.host?.segmentId === "san-s2");
  if (!tee) throw new Error("no tee on the stack");
  const lp = Object.values(m.elements).find((e) => e.kind === "load_point" && e.mark === "b0");
  if (!lp) throw new Error("no load point");
  const copies = [2, 3, 4].map((n) => ({ id: `g:${n}`, mark: `00${n}`, offset: { x: 0, y: 0 }, rotationDeg: 0 }));
  const group = { id: "g", version: 1, authoredRev: {}, kind: "organization", entry: { type: "group", name: "Unit", color: "#336699", description: "", locked: false, defaultVisibility: "show", order: 1, typical: { label: "Unit", mark: "001", basePoint: { x: 0, y: 0 }, copies } } } as unknown as BimElement;
  const elements: Record<string, BimElement> = { ...m.elements, g: group };
  for (const id of [...(teeInGroup ? [tee.id] : []), "b0-s1", lp.id]) {
    const el = m.elements[id];
    if (el) elements[id] = { ...el, groupId: "g" } as BimElement;
  }
  return size({ ...m, elements });
}

it.each([true, false])("counts one 50 DFU branch and four copies in total (hosted tee in group: %s)", (teeInGroup) => {
  const s = repeatedUnit(teeInGroup);
  expect(s.totalLoad).toBe(200);
  expect(proposal(s, "san-s2")).toMatchObject({ carries: "200 DFU", proposedIn: 4 });
  const notes = s.findings.filter(f => f.severity === "info" && /counts the drawn copy only/.test(f.message));
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({ elementId: "san-s2", message: expect.stringContaining("50 DFU") });
});

it("adds a nearby non-repeated branch to the drawn interval, with no scaling in either direction", () => {
  // Total 4 * 30 + 61 = 181 fits 4 in. At the interval 30 + 61 = 91 exceeds 90.
  const s = repeatedUnit(false, 30, [{ ft: 21, dfu: 61 }]);
  expect(proposal(s, "san-s2")).toMatchObject({
    carries: "181 DFU", proposedIn: 5, governs: "Table 710.1(2), stack, 91 DFU into one branch interval",
  });
  const separate = repeatedUnit(false, 30, [{ ft: 15, dfu: 61 }]);
  expect(proposal(separate, "san-s2")).toMatchObject({ carries: "181 DFU", proposedIn: 4 });
});
