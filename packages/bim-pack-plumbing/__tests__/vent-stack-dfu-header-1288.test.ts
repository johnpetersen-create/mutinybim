/**
 * @jest-environment node
 *
 * #1288: stack vents count the whole stack, and vent headers sum the stacks.
 *
 * Found on a hosted model: a bath stack carried 32 DFU at its base in the
 * stack catalog, but `plumbing.size_system` sized its stack vent for 10 DFU
 * and proposed downsizing it. The vent walk counted what each vent connection
 * brings as the sanitary load at the connection: for a stack vent that is the
 * top of the soil stack, so only the fixtures above the connection were
 * counted. Vent headers (VPC 2021 904.5) were not recognised at all.
 *
 * Model: two soil stacks, A at x = 20 ft and B at x = 10 ft, each with a
 * water closet (4 DFU) on three floors (12 DFU at the base), drawn as three
 * pieces cut at the floors. Each stack carries on above its top branch as a
 * stack vent. A's stack vent turns into a header at 40 ft that joins B's stack
 * vent, which carries on to the open air at 44 ft.
 */
import { DEFAULT_SETTINGS, planCommit, type Command, type ModelState } from "@permitzip/bim-kernel";
import { builtinCalcRegistry } from "@permitzip/bim-calc";
import { analyzeVentLayout, type PipeSystemSizing } from "../src";
import { stacksOf } from "../src/plumbing/stacks";

const registry = builtinCalcRegistry();
const FT = 304.8;
const IN = 25.4;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * IN, material: "pvc" as const });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-v", kind: "vent" as const, name: "Vent" };

function commit(head: ModelState, command: Command): ModelState {
  const d = planCommit(head, [], { idempotencyKey: `k-${head.revision}-${command.type}`, baseRevision: head.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-17T06:00:00.000Z", []);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}

function build(commands: readonly Command[]): ModelState {
  let m: ModelState = { modelId: "vh", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const levels: Command[] = [
    { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 },
    { type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 10 * FT },
    { type: "create_level", levelId: "lvl-3", name: "Level 3", elevationMm: 20 * FT },
  ];
  for (const c of [...levels, ...commands]) m = commit(m, c);
  return m;
}

function size(model: ModelState, systemId: string): PipeSystemSizing {
  const r = registry.run({ calc: "plumbing.size_system", inputs: { system_id: systemId }, model, state: "VA" });
  if (!r.ok) throw new Error(r.reason);
  if (!r.run.detail) throw new Error(r.run.issues.map((i) => i.message).join(" "));
  return r.run.detail as PipeSystemSizing;
}

/** The piece of a stack that spans height `zFt`. */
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

/** The vertical piece of a run whose top is highest. */
function topPiece(model: ModelState, prefix: string): string {
  const pieces = Object.values(model.elements).filter((el) => el.kind === "run_segment" && el.id.startsWith(`${prefix}-s`) && Math.abs(el.start.x - el.end.x) < 1 && Math.abs(el.start.y - el.end.y) < 1);
  const top = pieces.sort((a, b) => (a.kind === "run_segment" && b.kind === "run_segment" ? Math.max(b.start.z, b.end.z) - Math.max(a.start.z, a.end.z) : 0))[0];
  if (!top) throw new Error(`no ${prefix} riser`);
  return top.id;
}

function twoStacks(ventIn = 1.5): ModelState {
  const commands: Command[] = [
    { type: "save_connection_type", entry: { designator: "WC", trade: "plumbing", description: "Water closet", quantities: { dfu: 4 } } },
    // Building drain under Level 1 from the street (x = 0) to stack A's foot, then stack A up to 30 ft.
    { type: "route_run", idPrefix: "sa", levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: -1 * FT, system: SAN, flow: "against_points", points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0, elevationMm: 30 * FT }] },
  ];
  let m = build(commands);
  // Stack B: from 30 ft down to the building drain at x = 10 ft.
  m = commit(m, { type: "route_run", idPrefix: "sb", levelId: "lvl-1", domain: "pipe", size: pvc(4), elevationMm: 30 * FT, system: SAN, points: [{ x: 10 * FT, y: 15 * FT }, { x: 10 * FT, y: 15 * FT, elevationMm: -1 * FT }, { x: 10 * FT, y: 0 }], to: { kind: "run_branch", segmentId: "sa-s1" } } as Command);
  const points: Array<{ hostId: string; port: string; connectionType: string; mark: string }> = [];
  for (const [stack, x, y] of [["sa", 20, 0], ["sb", 10, 15]] as const) {
    for (const k of [1, 2, 3]) {
      const z = (4 + (k - 1) * 10) * FT;
      const id = `${stack}-wc${k}`;
      m = commit(m, { type: "route_run", idPrefix: id, levelId: "lvl-1", domain: "pipe", size: pvc(3), elevationMm: z, system: SAN, points: [{ x: (x + 6) * FT, y: y * FT }, { x: x * FT, y: y * FT }], to: { kind: "run_branch", segmentId: pieceAt(m, stack, z / FT) } });
      points.push({ hostId: `${id}-s1`, port: "start", connectionType: "WC", mark: `${stack.toUpperCase()}-WC-${k}` });
    }
  }
  m = commit(m, { type: "create_load_point", points });
  // Stack vents: each stack carries on from its top as vent. B's goes through the roof at 44 ft.
  m = commit(m, { type: "route_run", idPrefix: "va", levelId: "lvl-1", domain: "pipe", size: pvc(ventIn), system: VENT, elevationMm: 39 * FT, from: { kind: "run_end", elementId: topPiece(m, "sa"), port: "end" }, points: [{ x: 20 * FT, y: 0 }] } as Command);
  m = commit(m, { type: "route_run", idPrefix: "vb", levelId: "lvl-1", domain: "pipe", size: pvc(ventIn), system: VENT, elevationMm: 44 * FT, from: { kind: "run_end", elementId: topPiece(m, "sb"), port: "start" }, points: [{ x: 10 * FT, y: 15 * FT }] } as Command);
  // The header: from the top of A's stack vent across to B's, joining it at 40 ft.
  m = commit(m, { type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: pvc(ventIn), system: VENT, elevationMm: 40 * FT, from: { kind: "run_end", elementId: "va-s1", port: "end" }, points: [{ x: 20 * FT, y: 15 * FT }, { x: 10 * FT, y: 15 * FT }], to: { kind: "run_branch", segmentId: "vb-s1" } } as Command);
  return m;
}

const proposal = (s: PipeSystemSizing, id: string) => s.proposals.find((p) => p.segmentId === id);

describe("#1288 stack vents and vent headers (VPC 906.1, 904.5)", () => {
  const model = twoStacks();
  const vent = size(model, "sys-v");
  const catalog = stacksOf(model.elements).stacks.filter((s) => s.systemId === "sys-san");

  it("the stack catalog carries 12 DFU at each stack's base", () => {
    expect(catalog.map((s) => s.dfuAtBase)).toEqual([12, 12]);
  });

  it("sizes a stack vent on the whole stack's DFU at its base, not the fixtures above its connection", () => {
    // Before #1288 this read 4 DFU: only the top floor's closet drains through the stack's top piece.
    for (const id of ["va-s1", "vh-s1", "vh-s2", "vh-s3"]) {
      const p = proposal(vent, id);
      expect(p?.ventKind).toBe("stack_vent");
      expect(p?.role).toBe("vent_stack");
      expect(p?.dfu).toBe(catalog[0]?.dfuAtBase);
      expect(p?.stacks).toHaveLength(1);
      // 906.1 note a: from the top of the stack to the open air, through the header: 9 + 1 + 15 + 10 + 4 ft.
      expect(p?.developedLengthFt).toBeGreaterThan(38);
      expect(p?.developedLengthFt).toBeLessThan(40);
      // Table 906.1, 4" stack, 43 DFU row: 2" reaches 35 ft, 2-1/2" 85 ft.
      expect(p?.proposed).toBe("2-1/2");
      expect(p?.governs).toBe('Table 906.1 (4" stack, 43 DFU row)');
    }
  });

  it("sizes the header (904.5) on the sum of the stacks' DFU and the length from the base of the most distant stack", () => {
    const header = proposal(vent, "vb-s1");
    expect(header?.ventKind).toBe("vent_header");
    expect(header?.dfu).toBe(24);
    expect(header?.stacks).toHaveLength(2);
    // Stack A's base (-1 ft) up to its top (30 ft), then 39 ft to the terminal.
    expect(header?.developedLengthFt).toBeGreaterThan(69);
    expect(header?.developedLengthFt).toBeLessThan(71);
    expect(header?.governs).toBe('904.5 header, Table 906.1 (4" stack, 43 DFU row)');
    expect(header?.proposed).toBe("2-1/2");
    expect(vent.totalLoad).toBe(24);
    expect(vent.findings.some((f) => f.code === "undersized_pipe" && f.elementId === "vb-s1")).toBe(true);
  });

  it("agrees with the venting layout rule (904.5): it flags the drawn header, and nothing once the proposals are applied", () => {
    const header = (m: ModelState) => analyzeVentLayout(m).findings.filter((f) => f.code === "vent_header_undersized");
    expect(header(model).length).toBe(1);
    const sized = commit(model, { type: "set_pipe_sizes", idPrefix: "fix", systemId: "sys-v", sizes: vent.proposals.map((p) => ({ segmentId: p.segmentId, nominalIn: p.proposedIn })) } as Command);
    expect(header(sized)).toEqual([]);
    expect(size(sized, "sys-v").proposals.every((p) => p.change === "same")).toBe(true);
  });

  it("reads the drain an individual vent serves at its drawn size: a 3\" branch that needs only 1-1/2\" is still a 3\" drain", () => {
    let m = commit(twoStacks(), { type: "route_run", idPrefix: "lav", levelId: "lvl-1", domain: "pipe", size: pvc(3), elevationMm: 26 * FT, system: SAN, points: [{ x: 26 * FT, y: 3 * FT }, { x: 20 * FT, y: 3 * FT }, { x: 20 * FT, y: 0 }], to: { kind: "run_branch", segmentId: pieceAt(twoStacks(), "sa", 26) } });
    // Its vent joins A's stack vent through a hosted tee.
    m = commit(m, { type: "route_run", idPrefix: "vl", levelId: "lvl-1", domain: "pipe", size: pvc(1.5), elevationMm: 33 * FT, system: VENT, points: [{ x: 26 * FT, y: 3 * FT }, { x: 20 * FT, y: 3 * FT }, { x: 20 * FT, y: 0 }], to: { kind: "run_branch", segmentId: "va-s1" } });
    m = commit(m, { type: "create_load_point", points: [
      { hostId: "lav-s1", port: "start", connectionType: "", values: { dfu: 1 }, mark: "LAV-1" },
      { hostId: "vl-s1", port: "start", connectionType: "", values: { dfu: 1 }, mark: "LAV-1" },
    ] } as Command);
    const s = size(m, "sys-v");
    const p = proposal(s, "vl-s1");
    expect(p?.ventKind).toBe("individual_vent");
    expect(p?.dfu).toBe(1);
    expect(p?.carries).toMatch(/serving the 3" drain$/);
    expect(p?.proposed).toBe("1-1/4");
    // The stack vent it joins now carries A's 13 DFU at the base.
    expect(proposal(s, "va-s1")?.dfu).toBe(13);
  });

  it("never proposes a vent below 906.1: no downsizing on an undersized vent, and a 4\" vent comes down no further than 2-1/2\"", () => {
    expect(vent.proposals.filter((p) => p.change === "down")).toEqual([]);
    const big = size(twoStacks(4), "sys-v");
    for (const p of big.proposals) {
      expect(p.proposedIn).toBeGreaterThanOrEqual(2.5);
      expect(p.change).toBe("down");
    }
  });
});

// Two independent 1 DFU lavatories on 2" drops. Only the horizontal
// building drain varies. It is never one of the stacks the header vents.
function twoDrops(mainIn: number, topMm: number): ModelState {
  let m = build([
    { type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: pvc(mainIn), system: SAN, elevationMm: -950, flow: "against_points", slopeInPerFt: 0.25, points: [{ x: 0, y: 0 }, { x: 9000, y: 0 }] },
  ]);
  for (const [prefix, x] of [["a", 3000], ["b", 6000]] as const) {
    m = commit(m, { type: "route_run", idPrefix: prefix, levelId: "lvl-1", domain: "pipe", size: pvc(2), system: SAN, elevationMm: -900, from: { kind: "run_branch", segmentId: "main-s1" }, flow: "against_points", points: [{ x, y: 0 }, { x, y: 3000, elevationMm: topMm }] });
    m = commit(m, { type: "route_run", idPrefix: prefix + "-arm", levelId: "lvl-1", domain: "pipe", size: pvc(1.5), system: SAN, elevationMm: 420, to: { kind: "run_branch", segmentId: prefix + "-s2" }, points: [{ x, y: 3750 }, { x, y: 3000 }] });
    m = commit(m, { type: "create_load_point", points: [{ hostId: prefix + "-arm-s1", port: "start", connectionType: "", values: { dfu: 1 }, mark: "L-" + prefix }] });
    m = commit(m, { type: "route_run", idPrefix: "v" + prefix, levelId: "lvl-1", domain: "pipe", size: pvc(2), system: VENT, elevationMm: prefix === "a" ? 5700 : 2300, from: { kind: "run_end", elementId: prefix + "-s2", port: "end" }, points: [{ x, y: 3000 }] });
  }
  return commit(m, { type: "route_run", idPrefix: "vh", levelId: "lvl-1", domain: "pipe", size: pvc(2), system: VENT, elevationMm: 2650, from: { kind: "run_branch", segmentId: "va-s1" }, to: { kind: "run_end", elementId: "vb-s1", port: "end" }, flow: "with_points", slopeInPerFt: 0.25, points: [{ x: 3000, y: 3000 }, { x: 6000, y: 3000 }] });
}

describe("vents above a larger horizontal building drain", () => {
  it.each([3, 6])('counts both short drops once and uses 906.2 on a %i" main', (main) => {
    const model = twoDrops(main, 650);
    expect(stacksOf(model.elements).stacks.filter(s => s.systemId === SAN.id)).toHaveLength(0);
    expect(proposal(size(model, SAN.id), "main-s1")?.role).toBe("building_drain");
    const vent = size(model, VENT.id);
    expect(proposal(vent, "vb-s1")).toMatchObject({ ventKind: "individual_vent", carries: expect.stringMatching(/serving the 2" drain$/) });
    expect(proposal(vent, "va-s1")).toMatchObject({ ventKind: "branch_vent", dfu: 2, proposedIn: 1.25 });
    expect(vent.totalLoad).toBe(2);
  });
  it('uses both 2" stacks for 904.5 even on a 6" main', () => {
    const model = twoDrops(6, 2000);
    expect(stacksOf(model.elements).stacks.filter(s => s.systemId === SAN.id).map(s => s.sizeIn)).toEqual([2, 2]);
    const header = proposal(size(model, VENT.id), "va-s1");
    expect(header?.ventKind).toBe("vent_header");
    expect(header?.dfu).toBe(2);
    expect(header?.governs).toBe('904.5 header, Table 906.1 (2" stack, 12 DFU row)');
    expect(header?.carries).toContain('serving the 2" stack');
  });
});
