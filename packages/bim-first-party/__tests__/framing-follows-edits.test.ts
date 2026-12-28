/**
 * @jest-environment node
 *
 * The studs of a framed wall are worked out from the wall, so moving the wall moves them though the framing set itself
 * is not edited. An index that is moved along by an edit has to move them too: here a framed wall is carried through the
 * joists of a floor and out again. The checks of an edit and of a merge proposal say what a check of the whole model does.
 */
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, finish, LintEngine, lintEdit, mergeProposalChecks, ProposalCheckReuse } from "@permitzip/bim-lint";
import { building, defineScript, runScript, sliceModel, structural, units, type ScriptContext } from "@permitzip/bim-script";
import { installFirstPartyAddOns } from "../src";

installFirstPartyAddOns();

const FEATURES: string[] = [ELEMENTS_CREATE_FEATURE, ELEMENTS_CORE_FEATURE, GEOMETRY_SOLID_PROGRAM_2_FEATURE, PARTS_PACK_VALUES_FEATURE];
const { ft, in: inch } = units;
const RULE = "struct.floor_framing_clash";

function apply(model: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((at, command) => {
    const made = executeCommand(at, command);
    if (!made.ok) throw new Error(`${command.type}: ${made.error.message}`);
    return { ...made.model, revision: (at.revision + 1) as Revision };
  }, model));
}

/** A framed floor on two walls, and a framed wall beside it that is tall enough to reach its joists. */
async function floorAndWall(): Promise<ModelState> {
  const empty: ModelState = { modelId: "framing-follows", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run: (ctx: ScriptContext) => {
    building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });
    building.level(ctx, { id: "L2", name: "Level 2", elevation: ft(10) });
    building.wall(ctx, { id: "wW", level: "L1", from: { x: inch(2.75), y: ft(0) }, to: { x: inch(2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
    building.wall(ctx, { id: "wE", level: "L1", from: { x: inch(192 - 2.75), y: ft(0) }, to: { x: inch(192 - 2.75), y: ft(12) }, thickness: inch(5.5), height: inch(110) });
    building.floor(ctx, { id: "FL2", level: "L2", points: [{ x: ft(0), y: ft(0) }, { x: ft(16), y: ft(0) }, { x: ft(16), y: ft(12) }, { x: ft(0), y: ft(12) }], thickness: inch(0.75) });
    structural.frameFloor(ctx, { floor: "FL2", joistSize: "2x10", spacing: inch(16), direction: 0, supports: ["wW-1", "wE-1"], id: "FF" });
    const tall = building.wall(ctx, { id: "wT", level: "L1", from: { x: ft(40), y: ft(1) }, to: { x: ft(40), y: ft(11) }, thickness: inch(5.5), height: inch(116) });
    building.door(ctx, { id: "door", wall: tall, along: ft(5), width: ft(3), height: ft(7), mark: "D1" });
    structural.frameWall(ctx, { wall: tall, studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1, id: "WF" });
  } });
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:framing-follows" }));
  if (output.kind !== "edits") throw new Error(JSON.stringify(output).slice(0, 300));
  return apply(empty, output.batches);
}

const WALL = "wT-1";
const move = (model: ModelState, feet: number) => apply(model, [{ type: "move_elements", ids: [WALL], delta: { x: feet * 304.8, y: 0 } } as Command]);

let beside: ModelState;
let through: ModelState;
let back: ModelState;
beforeAll(async () => {
  beside = await floorAndWall();
  through = move(beside, -34);
  back = move(through, 34);
});

const config = DEFAULT_LINT_CONFIG;
const clashes = (model: ModelState) => {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config }).filter((f) => f.rule === RULE).map((f) => f.id).sort();
};

it("the studs meet the joists only where the wall does", () => {
  expect(clashes(beside)).toEqual([]);
  expect(clashes(through)).toHaveLength(1);
  expect(clashes(back)).toEqual([]);
});

it("the check of an edit finds the clash and clears it, on an index moved along by each", () => {
  const engine = new LintEngine();
  engine.build(beside);
  const edit = (before: ModelState, after: ModelState) => {
    const block = lintEdit(engine, { before, after, changedIds: [WALL], options: { config }, budgetMs: 60_000 });
    expect(block.status).toBe("ok");
    return { found: block.new.filter((f) => f.rule === RULE).length, cleared: block.resolved.filter((id) => id.startsWith(RULE)) };
  };
  expect(edit(beside, through)).toEqual({ found: 1, cleared: [] });
  expect(edit(through, back)).toEqual({ found: 0, cleared: clashes(through) });
});

it("a merge proposal is checked the same on a kept index as on a new one", () => {
  const reuse = new ProposalCheckReuse();
  const found = (model: ModelState, kept?: ProposalCheckReuse) =>
    mergeProposalChecks(model, [WALL, "WF"], { top: 50, ...(kept ? { reuse: kept } : {}) }).top.filter((f) => f.rule === RULE);
  for (const [model, count] of [[beside, 0], [through, 1], [back, 0], [through, 1]] as const) {
    expect(found(model, reuse)).toEqual(found(model));
    expect(found(model)).toHaveLength(count);
  }
  expect(reuse.work).toMatchObject({ indexed: 1 });
});

it("a proposal that changes only the wall lists the clashes of the framing drawn from it", () => {
  // The wall's own box stops short of the joists. Neither the framing set nor the floor is among the changes.
  const checked = (model: ModelState, ids: readonly string[]) => mergeProposalChecks(model, ids, { top: 50 });
  const listed = checked(through, [WALL]);
  expect(listed.top.filter((f) => f.rule === RULE).map((f) => [...f.elementIds].sort())).toEqual([["FF", "WF"]]);
  // It is counted as what it is: one changed element.
  expect(listed.checked).toBe(1);
  expect(checked(beside, [WALL]).top.filter((f) => f.rule === RULE)).toEqual([]);
  // A level is read by everything on it, so a change to its record alone doesn't bring the whole floor in.
  expect(checked(through, ["L1"]).top.filter((f) => f.rule === RULE)).toEqual([]);
});

it("knows what is drawn from a wall and from an opening in it", () => {
  const engine = new LintEngine();
  engine.build(through);
  const drawnFrom = (id: string) => [...finish(engine.drawnFromSteps(new Set([id])))];
  // The floor's framing goes through the walls too, but is not drawn from this one.
  expect(drawnFrom(WALL)).toContain("WF");
  expect(drawnFrom(WALL)).not.toContain("FF");
  expect(drawnFrom("door")).toContain("WF");
  expect(drawnFrom("wW-1")).toContain("FF");
});

it.each([100, 1000])("shares framing indexes across %i sets without mixing up their bodies", (count) => {
  const wall = through.elements[WALL], framing = through.elements["WF"], door = through.elements["door"];
  if (wall?.kind !== "wall" || framing?.kind !== "component" || door?.kind !== "opening") throw new Error("missing framing");
  let visits = 0;
  const elements = { ...through.elements };
  for (let i = 1; i < count; i++) {
    const host = `wall-${i}`, set = `frame-${i}`, opening = `opening-${i}`;
    const dx = i * 10_000;
    elements[host] = { ...wall, id: host as typeof wall.id, start: { ...wall.start, x: wall.start.x + dx }, end: { ...wall.end, x: wall.end.x + dx } };
    elements[set] = { ...framing, id: set as typeof framing.id, values: { ...framing.values, get "struct.framing_wall_id"() { visits++; return host; } } };
    elements[opening] = { ...door, offset: door.offset + 10, id: opening as typeof door.id, get hostId() { visits++; return host as typeof wall.id; } };
  }
  const engine = new LintEngine();
  engine.build({ ...through, elements });
  const sources = (id: string) => [...finish(engine.drawnFromSteps(new Set([id])))].filter(x => x === "WF" || x.startsWith("frame-"));
  visits = 0;
  expect(sources(WALL)).toEqual(["WF"]);
  expect(visits).toBeLessThan(50 * count);
  expect(sources("wE-1")).toEqual([]);
  expect(sources(`opening-${count - 1}`)).toEqual([`frame-${count - 1}`]);
});
