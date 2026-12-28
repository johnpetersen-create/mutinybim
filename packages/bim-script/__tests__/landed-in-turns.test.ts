/**
 * @jest-environment node
 *
 * The check after a save runs on a server that has other people to answer. An
 * edit no clash rule reads never indexes the model, linked elements count
 * toward the limit, the rest runs in turns with a time limit, and whatever is
 * left out is said, never passed off as checked.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { LintEngine } from "@permitzip/bim-lint";
import { LANDED_FINDINGS_MAX_RECORDS, landedNeedsClashCheck, verifyLanded, verifyLandedInTurns, type VerifyLandedInput } from "../src";

const FT = 304.8;
const empty: ModelState = { modelId: "m", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };

function apply(model: ModelState, ...commands: unknown[]): { model: ModelState; changedIds: string[] } {
  const changedIds: string[] = [];
  let m = model;
  for (const c of commands) {
    const at = m;
    const made = withUpgradePolicy(() => true, () => executeCommand(at, c as Command));
    if (!made.ok) throw new Error(made.error.message);
    changedIds.push(...made.changedIds, ...made.removedIds);
    m = made.model;
  }
  return { model: m, changedIds };
}

const duct = (idPrefix: string, systemId: string, points: readonly (readonly [number, number])[]) => ({
  type: "route_run", idPrefix, levelId: "l1", domain: "duct", size: { shape: "rect", width: 500, height: 300 }, elevationMm: 9 * FT,
  system: { id: systemId, kind: systemId === "sa" ? "supply_air" : "return_air", name: systemId }, points: points.map(([x, y]) => ({ x: x * FT, y: y * FT })),
});

const base = apply(empty,
  { type: "create_level", levelId: "l1", name: "Level 1", elevationMm: 0 },
  { type: "create_sheet", sheetId: "s1", number: "M-101", name: "Plan" },
  duct("ra", "ra", [[30, 0], [30, 30]]),
).model;

function edit(...commands: unknown[]): VerifyLandedInput {
  const made = apply(base, ...commands);
  return { before: base, after: made.model, preview: { base, after: made.model, changedIds: [...new Set(made.changedIds)] } };
}

const TITLE = { type: "set_sheet_properties", sheetId: "s1", name: "Plan, revised" };
const NOTE = { type: "create_text_note", itemId: "n1", ownerId: "s1", at: { x: 40, y: 40 }, width: 60, textSize: 3, paragraphs: [{ runs: [{ text: "Synthetic" }] }] };
const RENAME = { type: "update_level", levelId: "l1", name: "Ground" };
const CROSSING = duct("sa", "sa", [[10, 10], [50, 10]]);

function linkedOf(count: number): LinkedSurfaceSource[] {
  return [{
    modelId: "ref", label: "Shell", discipline: "architecture",
    elements: Array.from({ length: count }, (_, i) => ({ globalId: `g${i}`, name: `W${i}`, ifcClass: "IFCWALL", kind: "wall", box: [i * 5000, 90_000, 0, i * 5000 + 1000, 90_200, 3000] })),
  } as unknown as LinkedSurfaceSource];
}

afterEach(() => jest.restoreAllMocks());

describe("the check after a save", () => {
  it.each([["a sheet title", TITLE], ["a text note", NOTE]])("indexes no geometry for %s, and says nothing is missing", (_what, command) => {
    const build = jest.spyOn(LintEngine.prototype, "buildSteps");
    const input = edit(command);
    expect(landedNeedsClashCheck(input.before, input.after)).toBe(false);
    const verified = verifyLanded({ ...input, linkedNote: "The linked models could not be read." });
    expect(build).not.toHaveBeenCalled();
    expect(verified).toMatchObject({ verdict: "verified", findings: { introduced: [] } });
    expect(verified.findings.note).toBeUndefined();
    expect(verified.summary).toContain("no new findings");
  });

  it("adds no clash check for a keynote on a duct, and checks only the duct that moved beside it", async () => {
    const id = Object.values(base.elements).find((el) => el.kind === "run_segment")?.id;
    const keynote = { type: "set_element_values", elementIds: [id], values: { keynote: "M1" } };
    const build = jest.spyOn(LintEngine.prototype, "buildSteps");
    const noted = edit(keynote);
    expect(landedNeedsClashCheck(noted.before, noted.after)).toBe(false);
    const verified = await verifyLandedInTurns(noted, { endsAt: Infinity, clashStepMs: Infinity });
    expect(build).not.toHaveBeenCalled();
    expect(verified).toMatchObject({ verdict: "verified", landed: { changed: 1 }, findings: { introduced: [] } });
    expect(verified.findings.note).toBeUndefined();
    const both = edit(keynote, CROSSING);
    expect(landedNeedsClashCheck(both.before, both.after)).toBe(true);
    expect(verifyLanded(both).findings.introduced.length).toBeGreaterThan(0);
  });

  it("reports a new clash when keynote is a part width, not a drawing note", async () => {
    const partType = {
      familyName: "Cabinet", typeName: "Standard", category: "generic", typeParams: [], typeValues: {},
      instanceParams: [{ name: "keynote", label: "Width", kind: "length", unit: "mm", default: 100 }],
      tagFields: ["mark"], connectors: [],
      geometry: [{ kind: "box", center: [0, 0, 300], size: [{ param: "keynote" }, 600, 600] }],
      symbol: [{ kind: "rect", center: [0, 0], size: [100, 600] }],
      source: { kind: "builtin", libraryVersion: "test" },
    };
    const place = (id: string, x: number) => ({
      type: "place_part", partId: id, typeId: "cabinet", levelId: "l1", position: { x, y: 0 }, mark: id, values: { keynote: 100 },
    });
    const before = apply(base, { ...place("a", 0), partType }, place("b", 450)).model;
    const { model: after, changedIds } = apply(before, { type: "set_parameters", id: "a", scope: "instance", values: { keynote: 1000 } });
    expect(landedNeedsClashCheck(before, after)).toBe(true);
    const result = await verifyLandedInTurns({ before, after, preview: { base: before, after, changedIds } }, { endsAt: Infinity, clashStepMs: Infinity });
    expect(result.findings.note).toBeUndefined();
    expect(result.verdict).toBe("verified with new findings");
    expect(result.findings.introduced.length).toBeGreaterThan(0);
  });

  it("still checks a keynoted duct when a joint or a model setting changed in the same save", () => {
    const id = Object.values(base.elements).find((el) => el.kind === "run_segment")?.id;
    const { before, after } = edit({ type: "set_element_values", elementIds: [id], values: { keynote: "M1" } });
    expect(landedNeedsClashCheck(before, after)).toBe(false);
    expect(landedNeedsClashCheck(before, { ...after, connections: [...after.connections, ...after.connections.slice(0, 1), { a: "x", b: "y" } as never] })).toBe(true);
    expect(landedNeedsClashCheck(before, { ...after, settings: { ...after.settings, changed: true } as never })).toBe(true);
  });

  it("still finds the clash a duct introduces, the same in turns as in one go", async () => {
    const input = edit(TITLE, CROSSING);
    const once = verifyLanded(input);
    expect(once.verdict).toBe("verified with new findings");
    expect(await verifyLandedInTurns(input, { endsAt: Infinity, clashStepMs: Infinity })).toEqual(once);
  });

  it.each([
    { shift: 10, secondId: "shared", changedWall: true, overlap: true },
    { shift: 10, secondId: "shared", changedWall: true, overlap: true, reverse: true },
    { shift: 10, secondId: "shared", changedWall: true },
    { shift: 10, secondId: "different", changedWall: true },
    { shift: 0.1, secondId: "shared", changedWall: false },
  ])("compares linked walls by file and GlobalId after a $shift ft move (case $#)", async ({ shift, secondId, changedWall, overlap, reverse }) => {
    const segment = Object.values(base.elements).find(el => el.kind === "run_segment");
    if (!segment) throw new Error("Missing return duct");
    const wall = (modelId: string, globalId: string, x: number, end = x): LinkedSurfaceSource => ({
      modelId, label: modelId,
      elements: [{ globalId, name: modelId, ifcClass: "IfcWall", kind: "wall", box: [x - 500, 4000, 0, end + 500, 4200, 3600] }],
    });
    const west = wall("West", "shared", 30 * FT, overlap ? 40 * FT : 30 * FT);
    const east = wall("East", secondId, 40 * FT);
    const input = {
      ...edit({ type: "move_elements", ids: [segment.id], delta: { x: shift * FT, y: 0 } }),
      linked: reverse ? [east, west] : [west, east],
    };
    const once = verifyLanded(input);
    expect(once.findings).toEqual(changedWall
      ? { already_present: overlap ? 1 : 0, resolved: overlap ? 0 : 1, introduced: [expect.objectContaining({
        id: `clash-hard:${segment.id}|linked:${secondId}`, message: expect.stringContaining("East"),
      })] }
      : { already_present: 1, resolved: 0, introduced: [] });
    expect(once.verdict).toBe(changedWall ? "verified with new findings" : "verified");
    expect(await verifyLandedInTurns(input, { endsAt: Infinity, clashStepMs: Infinity })).toEqual(once);
  });

  it("lists both newly hit files in the same order even when their GlobalIds match", async () => {
    const segment = Object.values(base.elements).find(el => el.kind === "run_segment");
    if (!segment) throw new Error("Missing return duct");
    const moved = edit({ type: "move_elements", ids: [segment.id], delta: { x: 10 * FT, y: 0 } });
    const linked = ["West", "East"].map((modelId): LinkedSurfaceSource => ({
      modelId, label: modelId,
      elements: [{ globalId: "shared", name: modelId, ifcClass: "IfcWall", kind: "wall", box: [40 * FT - 500, 4000, 0, 40 * FT + 500, 4200, 3600] }],
    }));
    const once = verifyLanded({ ...moved, linked });
    expect(once.findings.introduced).toEqual(["East", "West"].map(name => expect.objectContaining({
      id: `clash-hard:${segment.id}|linked:shared`, message: expect.stringContaining(name),
    })));
    const reversed = { ...moved, linked: [...linked].reverse() };
    expect(verifyLanded(reversed)).toEqual(once);
    expect(await verifyLandedInTurns(reversed, { endsAt: Infinity, clashStepMs: Infinity })).toEqual(once);
  });

  it("answers others between its steps, and never does two of the heavy ones in one", async () => {
    const order: string[] = [];
    const build = LintEngine.prototype.buildSteps;
    jest.spyOn(LintEngine.prototype, "buildSteps").mockImplementation(function* (this: LintEngine, ...args) {
      order.push("index");
      // As long as a real model takes.
      for (const until = performance.now() + 20; performance.now() < until;);
      yield* build.apply(this, args);
    });
    let checking = true;
    const other = () => { order.push("other"); if (checking) setTimeout(other, 0); };
    setTimeout(other, 0);
    await verifyLandedInTurns(edit(RENAME), { endsAt: Infinity, clashStepMs: Infinity });
    checking = false;
    const first = order.indexOf("index");
    const last = order.lastIndexOf("index");
    expect(order.filter((o) => o === "index")).toHaveLength(2);
    expect(order.slice(0, first)).toContain("other");
    expect(order.slice(first, last)).toContain("other");
  });

  it("past its time it leaves the findings out and says so, but still compares what landed", async () => {
    const build = jest.spyOn(LintEngine.prototype, "buildSteps");
    const input = edit(CROSSING);
    const late = await verifyLandedInTurns(input, { endsAt: 0 });
    expect(build).not.toHaveBeenCalled();
    expect(late.findings).toMatchObject({ introduced: [], already_present: 0, resolved: 0 });
    expect(late.findings.note).toContain("The clash check did not run or finish");
    expect(late.findings.note).toContain("run checks.clashes on the changed elements in a read-only script");
    expect(late.summary).toContain("findings incomplete: saved, not checked for clashes");
    expect(late.summary).not.toContain("no new findings");
    const wrong = await verifyLandedInTurns({ ...input, preview: { ...input.preview, changedIds: [] } }, { endsAt: 0 });
    expect(wrong.verdict).toBe("mismatch");
  });

  it("a clash check cut short on one side reports neither side", async () => {
    const cut = await verifyLandedInTurns(edit(CROSSING), { endsAt: Infinity, clashStepMs: -1 });
    expect(cut.findings.introduced).toEqual([]);
    expect(cut.findings.note).toContain("The clash check did not finish");
    expect(cut.summary).toContain("saved, not checked for clashes");
  });

  it("counts linked elements toward the limit", () => {
    const build = jest.spyOn(LintEngine.prototype, "buildSteps");
    const input = edit(CROSSING);
    const big = verifyLanded({ ...input, linked: linkedOf(LANDED_FINDINGS_MAX_RECORDS) });
    expect(build).not.toHaveBeenCalled();
    expect(big.findings.note).toContain("Clashes were not checked");
    expect(big.summary).toContain("saved, not checked for clashes");
    expect(verifyLanded({ ...input, linked: linkedOf(10) }).findings.note).toBeUndefined();
  });
});
