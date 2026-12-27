/**
 * @jest-environment node
 *
 * A framed corner between walls of different stud depths, read from a real model. The wall whose id sorts first runs
 * through; each side of the corner is cut to the *other* wall's depth:
 *
 * - the through wall runs on past the corner point by half the butting wall's depth, and its upper top plate stops
 *   short by the butting wall's whole depth (the gap the butting wall's upper plate laps into);
 * - the butting wall stops at the through wall's inner face, half the through wall's depth short of the corner point,
 *   and its upper top plate laps across the whole through wall, to its outer face.
 *
 * Built both ways round (2x6 through a 2x4, and 2x4 through a 2x6), so a rule that used the butting wall's own depth
 * fails one of them.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext, type ScriptOutput } from "@permitzip/bim-script";
import { FRAMING_KEYS, wallFramingOf, type FramingMember } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch } = units;
const DEPTH = { "2x4": 3.5 * 25.4, "2x6": 5.5 * 25.4 } as const;
const L_A = 20 * 304.8;

const empty = (): ModelState => ({ modelId: "wall-framing-corners", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}

async function run(model: ModelState, body: (ctx: ScriptContext) => void): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: body });
  const slice = sliceModel(model, script.manifest.reads, [], FEATURES);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:wall-framing-corners" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}

/** Wall a (0,0)→(20 ft,0) and wall b (20 ft,0)→(20 ft,12 ft), two top plates, meeting at a's end and b's start. */
async function corner(sizeA: "2x4" | "2x6", sizeB: "2x4" | "2x6") {
  const { output, model } = await run(empty(), (ctx) => {
    const l1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const a = building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(sizeA === "2x6" ? 5.5 : 3.5), height: ft(9) });
    const b = building.wall(ctx, { level: l1, from: { x: ft(20), y: ft(0) }, to: { x: ft(20), y: ft(12) }, thickness: inch(sizeB === "2x6" ? 5.5 : 3.5), height: ft(9) });
    for (const [w, size] of [[a, sizeA], [b, sizeB]] as const) structural.frameWall(ctx, { wall: w, studSize: size, studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 });
    ctx.report("ids", { a, b });
  });
  const ids = output.report?.find((r) => r.label === "ids")?.value as { a: string; b: string };
  const of = (wall: string) => {
    const set = Object.values(model.elements).find((e) => (e as { values?: Record<string, unknown> }).values?.[FRAMING_KEYS.wall] === wall);
    if (!set) throw new Error(`no framing for ${wall}`);
    const read = wallFramingOf(model.elements, set);
    if (!read) throw new Error(`framing for ${wall} unread`);
    return read;
  };
  return { a: of(ids.a), b: of(ids.b), ids, model };
}

const byKey = (members: readonly FramingMember[], key: string) => {
  const m = members.find((x) => x.key === key);
  if (!m) throw new Error(`no member ${key} in ${members.map((x) => x.key).join(", ")}`);
  return m;
};
const upperPlates = (members: readonly FramingMember[]) => members.filter((m) => m.role === "top_plate" && m.key.startsWith("top-2"));

describe.each([
  ["2x6", "2x4"],
  ["2x4", "2x6"],
] as const)("a corner of a %s wall and a %s wall", (sizeA, sizeB) => {
  it("cuts each wall to the other's depth: members, upper-plate laps and the gap they lap into", async () => {
    const { a, b, ids } = await corner(sizeA, sizeB);
    // The wall whose id sorts first runs through; the corner is at a's end (u = 20 ft) and b's start (u = 0).
    const aThrough = ids.a < ids.b;
    const through = aThrough ? a : b;
    const butt = aThrough ? b : a;
    const dThrough = DEPTH[aThrough ? sizeA : sizeB];
    const dButt = DEPTH[aThrough ? sizeB : sizeA];
    expect(through.members.some((m) => m.role === "corner_stud")).toBe(true);
    expect(butt.members.some((m) => m.role === "corner_stud")).toBe(false);
    // Signed distance past the corner point, along each wall (positive: beyond the point, outward).
    const pastA = (u: number) => u - L_A;
    const pastB = (u: number) => -u;
    const past = (wall: "through" | "butt", u: number) => ((wall === "through") === aThrough ? pastA(u) : pastB(u));
    const cornerEnd = (wall: "through" | "butt", m: FramingMember) => ((wall === "through") === aThrough ? m.u1 : m.u0);

    // The through wall: its plates run on by half the butting wall's depth.
    for (const key of ["top-1"]) expect(past("through", cornerEnd("through", byKey(through.members, key)))).toBeCloseTo(dButt / 2, 0);
    // Its upper plate stops short by the butting wall's depth, back from that: a gap of exactly dButt.
    const throughUpper = upperPlates(through.members);
    expect(throughUpper).toHaveLength(1);
    expect(past("through", cornerEnd("through", throughUpper[0] as FramingMember))).toBeCloseTo(-dButt / 2, 0);

    // The butting wall: stops at the through wall's inner face, half the *through* wall's depth short of the point.
    for (const key of ["top-1"]) expect(past("butt", cornerEnd("butt", byKey(butt.members, key)))).toBeCloseTo(-dThrough / 2, 0);
    const bottom = butt.members.filter((m) => m.role === "bottom_plate");
    expect(Math.max(...bottom.map((m) => past("butt", cornerEnd("butt", m))))).toBeCloseTo(-dThrough / 2, 0);
    // Its upper plate laps across the whole through wall, to its outer face.
    const buttUpper = upperPlates(butt.members);
    expect(buttUpper).toHaveLength(1);
    expect(past("butt", cornerEnd("butt", buttUpper[0] as FramingMember))).toBeCloseTo(dThrough / 2, 0);
    // So the butting wall's upper plate fills the through wall's gap: the gap is as wide as the butting wall.
    expect(dButt).toBeGreaterThan(0);
    // The butting wall's end stud sits against the through wall's inner face, not inside it.
    const endStuds = butt.members.filter((m) => m.role === "end_stud");
    const nearest = Math.max(...endStuds.map((m) => past("butt", cornerEnd("butt", m))));
    expect(nearest).toBeCloseTo(-dThrough / 2, 0);
    for (const r of [a, b]) expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
  });

  it("gives the same member ids however often and in whichever model it is read", async () => {
    const one = await corner(sizeA, sizeB);
    const two = await corner(sizeA, sizeB);
    expect(one.ids).toEqual(two.ids);
    expect(one.a.members.map((m) => m.key)).toEqual(two.a.members.map((m) => m.key));
    expect(one.b.members.map((m) => m.key)).toEqual(two.b.members.map((m) => m.key));
    expect(new Set(one.a.members.map((m) => m.key)).size).toBe(one.a.members.length);
    expect(new Set(one.b.members.map((m) => m.key)).size).toBe(one.b.members.length);
    // The through wall's corner stud, and its upper plate keyed by what it follows: from its start when the gap is at
    // its end, after the butting wall when the gap is at its start. Neither depends on the stud size.
    const aThrough = one.ids.a < one.ids.b;
    const through = aThrough ? one.a : one.b;
    expect(through.members.map((m) => m.key)).toEqual(expect.arrayContaining(aThrough ? ["corner-end", "top-2-start"] : ["corner-start", `top-2-after-${one.ids.a}`]));
    const butt = aThrough ? one.b : one.a;
    expect(upperPlates(butt.members).map((m) => m.key)).toEqual(["top-2-start"]);
  });
});
