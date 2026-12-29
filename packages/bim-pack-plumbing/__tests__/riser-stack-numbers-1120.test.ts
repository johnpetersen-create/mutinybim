/**
 * @jest-environment node
 *
 * #1120: a stack named with `plumbing.manageStack` prints its number on the
 * plumbing riser, so the riser can be read against the plans' stack tags.
 */
import { evaluateDiagram, type DiagramHints, type ViewElement } from "@permitzip/bim-kernel";
import { stacksOf } from "../src";
import { Building } from "../../bim-kernel/__tests__/fixtures/electrical-building";
import { partType } from "../../bim-kernel/__tests__/fixtures/sample-market-risers";
import { stackRisers } from "../../bim-kernel/__tests__/fixtures/stack-risers";

const FT = 304.8;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * 25.4, material: "pvc" as const });
const SAN = { id: "sys-san", kind: "sanitary" as const, name: "Sanitary" };
const VENT = { id: "sys-vent", kind: "vent" as const, name: "Vent" };

function riser(b: Building, hints: DiagramHints) {
  const ev = evaluateDiagram(b.head.elements, { id: "v" as ViewElement["id"], props: { diagram: { kind: "plumbing_riser", hints } } }, "imperial");
  if (!ev) throw new Error("no riser");
  return ev;
}

/** Every line of every text block, a block to a list. */
function blocks(b: Building, hints: DiagramHints): string[][] {
  return riser(b, hints).items.flatMap((i) => (i.shape === "text" ? [(i.note?.paragraphs ?? []).map((p) => p.runs.map((r) => r.text).join(""))] : []));
}

const name = (b: Building, stacks: Readonly<Record<string, string>>) =>
  b.ok({ type: "name_stacks", stacks: Object.entries(stacks).map(([pipeId, number]) => ({ stackId: `stk-${number}`, pipeId, number })) });

const blocksWith = (all: readonly string[][], number: string) => all.filter((lines) => lines.includes(number));

describe("#1120 one system on its own riser", () => {
  const keyOf = (b: Building, systemId: string) => {
    const s = stacksOf(b.head.elements).stacks.find((x) => x.systemId === systemId);
    if (!s) throw new Error(`no ${systemId} stack`);
    return s.key;
  };

  it("prints the number once, with the size, on the stack; nothing for an unnamed stack", () => {
    const b = stackRisers();
    const before = blocks(b, { systemKinds: ["sanitary"] });
    name(b, { [keyOf(b, "sys-san")]: "B-01" });
    const after = blocks(b, { systemKinds: ["sanitary"] });
    expect(blocksWith(before, "B-01")).toEqual([]);
    expect(blocksWith(after, "B-01")).toHaveLength(1);
    expect(blocksWith(after, "B-01")[0]?.slice(0, 2)).toEqual(["B-01", '4"']);
    expect(blocks(b, { systemKinds: ["vent"] })).toEqual(blocks(stackRisers(), { systemKinds: ["vent"] }));
  });

  it("prints a vent stack's number, and follows a rename and a removed name", () => {
    const b = stackRisers();
    name(b, { [keyOf(b, "sys-vent")]: "V-01" });
    expect(blocksWith(blocks(b, { systemKinds: ["vent"] }), "V-01")).toHaveLength(1);
    expect(riser(b, { systemKinds: ["vent"] }).reads).toContain("stk-V-01");
    b.ok({ type: "edit_stack", stackId: "stk-V-01", number: "V-09" });
    const renamed = blocks(b, { systemKinds: ["vent"] });
    expect(blocksWith(renamed, "V-01")).toEqual([]);
    expect(blocksWith(renamed, "V-09")).toHaveLength(1);
    b.ok({ type: "delete_stacks", stackIds: ["stk-V-01"] });
    expect(blocksWith(blocks(b, { systemKinds: ["vent"] }), "V-09")).toEqual([]);
  });

  it("says a plain number is a stack's, so it isn't read as a size", () => {
    const b = stackRisers();
    name(b, { [keyOf(b, "sys-san")]: "19" });
    expect(blocksWith(blocks(b, { systemKinds: ["sanitary"] }), "STACK 19")).toHaveLength(1);
  });

  it("keeps the number when pipe labels are turned off", () => {
    const b = stackRisers();
    name(b, { [keyOf(b, "sys-san")]: "B-01" });
    expect(blocksWith(blocks(b, { systemKinds: ["sanitary"], pipeLabels: [] }), "B-01")).toEqual([["B-01"]]);
  });
});

/**
 * Two soil stacks on one building drain, a lavatory on Levels 2 and 3 of each,
 * vented to a vent stack beside it. `header`: the east vent stack joins the
 * west one under the roof instead of rising through it.
 */
function twoStacks(header = false): Building {
  const b = new Building();
  b.ok({ type: "create_level", levelId: "lvl-2", name: "Level 2", elevationMm: 12 * FT });
  b.ok({ type: "create_level", levelId: "lvl-3", name: "Level 3", elevationMm: 24 * FT });
  const run = (idPrefix: string, system: typeof SAN | typeof VENT, inches: number, points: readonly (readonly [number, number, number?])[], ends: object = {}) =>
    b.ok({
      type: "route_run", idPrefix, levelId: "lvl-1", domain: "pipe", size: pvc(inches), system, ...(points[0]?.[2] === undefined ? {} : { elevationMm: points[0][2] * FT }),
      points: points.map(([x, y, z]) => ({ x: x * FT, y: y * FT, ...(z === undefined ? {} : { elevationMm: z * FT }) })), ...ends,
    });
  const pieceAt = (prefix: string, zFt: number) => {
    const el = Object.values(b.head.elements).find((e) => e.kind === "run_segment" && e.id.startsWith(`${prefix}-s`) && Math.min(e.start.z, e.end.z) < zFt * FT && Math.max(e.start.z, e.end.z) > zFt * FT);
    if (!el) throw new Error(`no ${prefix} at ${zFt} ft`);
    return el.id;
  };
  run("bd", SAN, 4, [[0, 0, -3], [80, 0, -3]]);
  const lav = partType("Lavatory", "plumbing_fixture", [{ id: "s", kind: "sanitary", flow: 1 }, { id: "v", kind: "vent", at: [0, 0, 300], dir: [0, 0, 1] }]);
  for (const [side, x] of [["w", 10], ["e", 50]] as const) {
    run(`${side}-soil`, SAN, 3, [[x, 6, 26], [x, 6, -3], [x, 0]], { to: { kind: "run_branch", segmentId: "bd-s1" } });
    const roof = side === "w" || !header;
    run(`${side}-vent`, VENT, 2, [[x + 2, 6, 13], [x + 2, 6, roof ? 36 : 33]]);
    if (!roof) run("hdr", VENT, 2, [[x + 2, 6, 34.5], [12, 6]], { from: { kind: "run_end", elementId: pieceAt("e-vent", 32), port: "end" }, to: { kind: "run_branch", segmentId: pieceAt("w-vent", 34.5) } });
    for (const [level, z] of [[2, 12], [3, 24]] as const) {
      const id = `${side}-lav-${level}`;
      b.ok({ type: "place_part", partId: id, typeId: "t-lav", ...(b.head.elements["t-lav"] ? {} : { partType: lav }), levelId: "lvl-1", position: { x: (x + 8) * FT, y: 6 * FT }, offsetMm: (z + 1) * FT, rotationDeg: 180, mark: `L-${side.toUpperCase()}${level}` });
      run(`${id}-san`, SAN, 2, [[x, 6]], { from: { kind: "part", partId: id, connectorId: "s" }, to: { kind: "run_branch", segmentId: pieceAt(`${side}-soil`, z + 1) } });
      run(`${id}-vent`, VENT, 1.5, [[x + 8, 6, z + 5], [x + 2, 6, z + 5]], { from: { kind: "part", partId: id, connectorId: "v" }, to: { kind: "run_branch", segmentId: pieceAt(`${side}-vent`, z + 5) } });
    }
  }
  return b;
}

const DWV: DiagramHints = { systemKinds: ["sanitary", "vent"] };
const pieces = (b: Building, prefix: string) => {
  const s = stacksOf(b.head.elements).stacks.find((x) => x.chain.pieces.some((id) => id.startsWith(`${prefix}-s`)));
  if (!s) throw new Error(`no ${prefix} stack`);
  return s.key;
};
/** The x of the text block with this line in it. */
const xOf = (b: Building, line: string) => {
  const hit = riser(b, DWV).texts.find((t) => t.text === line);
  if (!hit) throw new Error(`no ${line}`);
  return hit.min.x;
};

describe("#1120 sanitary and vent on one riser", () => {
  it("made-up numbers only while no stack has its own", () => {
    const all = blocks(twoStacks(), DWV).flat();
    expect(all).toEqual(expect.arrayContaining(["S-1", "S-2", "V-1", "V-2"]));
  });

  it("prints each soil and vent stack's own number beside its fixtures", () => {
    const b = twoStacks();
    // Named against the drawing order, so a number is never right by position.
    name(b, { [pieces(b, "w-soil")]: "B-07", [pieces(b, "e-soil")]: "B-03", [pieces(b, "w-vent")]: "VS-7", [pieces(b, "e-vent")]: "VS-3" });
    const all = blocks(b, DWV);
    for (const n of ["B-07", "B-03", "VS-7", "VS-3"]) expect(blocksWith(all, n)).toHaveLength(1);
    expect(blocksWith(all, "B-07")[0]).toEqual(expect.arrayContaining(['3" SAN', "STACK"]));
    expect(all.flat()).not.toEqual(expect.arrayContaining([expect.stringMatching(/^[SV]-\d$/)]));
    const west = xOf(b, "L-W2") < xOf(b, "L-E2");
    expect(xOf(b, "B-07") < xOf(b, "B-03")).toBe(west);
    expect(xOf(b, "VS-7") < xOf(b, "VS-3")).toBe(west);
  });

  it("distinguishes plain stack numbers from the pipe size on both soil and vent lines", () => {
    const b = twoStacks(true);
    name(b, { [pieces(b, "w-soil")]: "19", [pieces(b, "e-vent")]: "12" });
    const all = blocks(b, DWV);
    expect(blocksWith(all, "STACK 19")).toEqual([expect.arrayContaining(['3" SAN'])]);
    expect(blocksWith(all, "STACK 12")).toEqual([expect.arrayContaining(['2" V'])]);
    expect(all.flat()).not.toContain("19");
    expect(all.flat()).not.toContain("12");
  });

  it("leaves an unnamed stack without a number beside a named one", () => {
    const b = twoStacks();
    name(b, { [pieces(b, "e-soil")]: "S-1" });
    const all = blocks(b, DWV);
    // The one S-1 is the named stack's, not a made-up number on the other.
    expect(blocksWith(all, "S-1")).toHaveLength(1);
    expect(all.flat()).not.toEqual(expect.arrayContaining(["S-2"]));
    expect(xOf(b, "S-1") > xOf(b, "L-E2")).toBe(true);
  });

  it("numbers vent stacks that share a header by their own stack", () => {
    const b = twoStacks(true);
    name(b, { [pieces(b, "w-vent")]: "VS-7", [pieces(b, "e-vent")]: "VS-3" });
    const all = blocks(b, DWV);
    expect(blocksWith(all, "VS-7")).toHaveLength(1);
    expect(blocksWith(all, "VS-3")).toHaveLength(1);
    // Only the west stack named: the east one doesn't take its number through the header.
    const one = twoStacks(true);
    name(one, { [pieces(one, "w-vent")]: "VS-7" });
    expect(blocksWith(blocks(one, DWV), "VS-7")).toHaveLength(1);
  });
});
