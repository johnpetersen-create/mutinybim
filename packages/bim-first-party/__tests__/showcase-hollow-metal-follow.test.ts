/** @jest-environment node */
// Showcase sheet G-460 when its wall changes: the wall, the frame, its steel and every number on the drawing in one edit.
import { MeshCache } from "@permitzip/bim-geometry";
import {
  MAX_EDIT_BATCH_STEPS, asElementId, buildSheetSceneFor, commandSchema, DEFAULT_SETTINGS, dimensionLabels, elementsOfKind, partToWorld, sceneToSvg, setPartMeshProvider, sheetProof,
  type BimElement, type DrawingItem, type ModelState, type Revision,
} from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { HOLLOW_METAL_DEFAULT, HOLLOW_METAL_WALL_RULE, hollowMetalDetail, hollowMetalOpeningType, hollowMetalWallChange, readHollowMetal, type HollowMetalOpening } from "@permitzip/bim-pack-architecture";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { installFirstPartyAddOns } from "../src";
import { SHOWCASE_HOLLOW_METAL, showcaseHollowMetalSheet } from "../src/seed/showcase-hollow-metal";

const { sheet, views, wall, opening: { partId } } = SHOWCASE_HOLLOW_METAL;
const options = { projectName: "MutinyBIM Showcase" } as const;
type Hand = HollowMetalOpening["hand"];
const openingAt = (thicknessMm: number, hand: Hand = "LHR"): HollowMetalOpening => ({ ...HOLLOW_METAL_DEFAULT, hand, wall: { ...HOLLOW_METAL_DEFAULT.wall, thicknessMm } });

function run(log: Log, commands: readonly Parameters<Log["ok"]>[0][]): Log {
  for (const command of commands) log.ok(command);
  return log;
}
const level = (): Log => run(new Log({ modelId: "g460", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }), [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
const seeds = new Map<string, ModelState>();
/** The sheet seeded at this wall from the start, on a level and nothing else. */
function seeded(thicknessMm: number, hand: Hand = "LHR"): ModelState {
  const key = `${thicknessMm} ${hand}`, made = seeds.get(key) ?? run(level(), showcaseHollowMetalSheet(openingAt(thicknessMm, hand))).head;
  seeds.set(key, made);
  return made;
}
/** That model, ready to change. */
const from = (thicknessMm: number, hand?: Hand) => new Log(seeded(thicknessMm, hand));
function change(log: Log, thicknessMm: number) {
  const made = hollowMetalWallChange(log.head, wall, thicknessMm);
  if (!made.ok) throw new Error(made.problems.join(" "));
  expect(commandSchema.safeParse(made.command).success).toBe(true);
  return { ...made, revision: log.ok(made.command).revision };
}
function refusal(model: ModelState, thicknessMm: number, id: string = wall): string {
  const before = JSON.stringify(model), made = hollowMetalWallChange(model, id, thicknessMm, "metric");
  expect(JSON.stringify(model)).toBe(before);
  if (made.ok) throw new Error("it wasn't refused");
  return made.problems.join(" ");
}
/** Everything about an element but how many times it was edited. */
const plain = ({ version: _version, authoredRev: _authoredRev, ...rest }: BimElement) => rest;
const contents = (model: ModelState) => Object.fromEntries(Object.entries(model.elements).map(([id, element]) => [id, plain(element)]));
const proof = (model: ModelState) => sheetProof(model, sheet, options).findings.map(({ kind, message }) => `${kind}: ${message}`);
function printed(model: ModelState): string {
  const scene = buildSheetSceneFor(model, sheet, options);
  if (!scene) throw new Error("no sheet");
  return sceneToSvg(scene);
}
/** Each line of words on the sheet. A view's own words are printed with spaces that don't break. */
const wordsOn = (model: ModelState) => Array.from(printed(model).matchAll(/>([^<]+)</g), ([, text = ""]) => text.replaceAll("\u00a0", " "));
function item(model: ModelState, id: string): DrawingItem {
  const found = model.elements[id];
  if (found?.kind !== "drawing_item") throw new Error(`no ${id}`);
  return found;
}
const detailAt = (thicknessMm: number, hand?: Hand) => {
  const worked = hollowMetalDetail(openingAt(thicknessMm, hand));
  if (!worked.ok) throw new Error(worked.problems.join(" "));
  return worked.detail;
};
const n = (value: number) => String(Math.round(value * 100) / 100);

beforeAll(async () => {
  installFirstPartyAddOns();
  setPartMeshProvider(new MeshCache(await nodeManifoldEngine()));
}, 60_000);
afterAll(() => setPartMeshProvider(null));

it.each([[124, 190, "LHR"], [124, 190, "RHR"], [124, 300, "LHR"], [190, 139.7, "RHR"], [300, 118, "LHR"]] as const)("a %d wall made %d, %s: the same model, thing by thing, as one seeded there", (was, next, hand) => {
  const log = from(was, hand), { frames, command } = change(log, next);
  const made = contents(log.head), wanted = contents(seeded(next, hand));
  expect(Object.keys(made).sort()).toEqual(Object.keys(wanted).sort());
  for (const [id, element] of Object.entries(wanted)) expect({ id, element: made[id] }).toEqual({ id, element });
  expect(printed(log.head)).toBe(printed(seeded(next, hand)));
  expect(frames.map(({ partId: id, mark, before, after }) => [id, mark, before.opening.wall.thicknessMm, after.opening.wall.thicknessMm])).toEqual([[partId, "HM-1", was, next]]);
  // The wall goes first, and there is room to spare in one edit.
  expect(command.commands[0]).toEqual({ type: "set_element_thickness", elementIds: [wall], thicknessMm: next });
  expect(command.commands.length).toBeLessThan(200);
});

it("keeps the frame centered: the middle of its throat stays on the wall's center line", () => {
  const log = from(124);
  for (const thickness of [190, 118, 300]) {
    change(log, thickness);
    const part = log.head.elements[partId], line = log.head.elements[wall], type = part?.kind === "part" ? log.head.elements[part.typeId] : undefined;
    if (part?.kind !== "part" || line?.kind !== "wall" || type?.kind !== "part_type") throw new Error("no frame in a wall");
    const read = readHollowMetal(type.definition);
    if (!read.ok) throw new Error(read.problems.join(" "));
    expect(partToWorld(part, { x: 0, y: read.detail.size.wallY }).y).toBeCloseTo(line.start.y, 3);
    expect([line.thickness, read.detail.opening.wall.thicknessMm]).toEqual([thickness, thickness]);
  }
});

it.each([190, 300])("every number on the drawing is the worked detail's at %d", (thickness) => {
  const log = from(124);
  change(log, thickness);
  const { size, profile, members, mechanism, pieces, opening, leafPreps } = detailAt(thickness), model = log.head;
  const dimensions = (view: string) => elementsOfKind(model.elements, "drawing_item").filter(({ ownerId, shape }) => ownerId === view && shape === "dimension").map((one) => {
    const owner = model.elements[one.ownerId];
    if (owner?.kind !== "view") throw new Error("no view");
    return dimensionLabels(model, owner, one)[0] ?? "";
  });
  const { faceMm, stopMm, returnMm, rabbetMm, rabbet2Mm } = opening.profile;
  expect(dimensions(views.jamb).sort()).toEqual([
    `THROAT ${n(size.throat)}`, n(returnMm), n(returnMm), `WALL ${thickness}`, `DEPTH ${n(size.depth)}`, `RABBET ${n(rabbetMm)}`, `SOFFIT ${n(size.soffit)}`, `RABBET ${n(rabbet2Mm)}`, `FACE ${n(faceMm)}`, n(stopMm),
  ].sort());
  expect(dimensions(views.head).sort()).toEqual([`DEPTH ${n(size.depth)}`, `FACE ${n(faceMm)}`, `INTO FRAME ${n(size.frameHeight - size.holeHeight)}`, `STOP ${n(stopMm)}`]);
  expect(dimensions(views.plan).sort()).toEqual([`FRAME ${n(size.frameWidth)}`, `HOLE IN WALL ${n(size.holeWidth)}`, `RABBET ${n(size.rabbetWidth)}`]);
  // On the blanks: lengths, widths, and each prep along and across its piece.
  const flat = Object.values(members).flatMap(({ length, preps }) => [length, faceMm, faceMm + stopMm, profile.blankWidth, ...preps.flatMap(({ centreFromFloor, height, hole }) => [
    centreFromFloor, centreFromFloor - height / 2, height, ...(hole?.kind === "rect" ? [hole.u[0], hole.u[1] - hole.u[0]] : hole ? [hole.u] : []),
  ])]);
  const onFlat = dimensions(views.flat).map(Number);
  expect(onFlat.length).toBeGreaterThan(20);
  expect(onFlat.filter((value) => !flat.some((worked) => Math.abs(worked - value) < 0.0101))).toEqual([]);
  expect(onFlat.filter((value) => Math.abs(value - profile.blankWidth) < 0.0051)).toHaveLength(3);

  // The words and the tables.
  expect(item(model, "text-g460-jamb-steel-3").text).toBe(`BLANK ${n(profile.blankWidth)}`);
  const rows = (id: string) => (item(model, id).block?.template ?? "").split("\n").map((line) => line.split(" | "));
  expect(rows("note-g460-change")[1]).toEqual(["As drawn", n(size.depth), n(size.throat), n(profile.blankWidth), `LHR, wall ${thickness}.`]);
  expect(rows("note-g460-bends")[1]).toEqual(["Center line, from edge", ...profile.bends.map(({ centreU }) => n(centreU))]);
  expect(rows("note-g460-swing").find(([name]) => name?.startsWith("Clear width"))?.[1]).toBe(n(mechanism.clearAt90));
  const preps = [...Object.values(members).flatMap((member) => member.preps), ...leafPreps], prepRows = rows("note-g460-preps").slice(1);
  expect(prepRows).toHaveLength(preps.length);
  for (const [id, , floor, top, , across, height] of prepRows) {
    const prep = preps.find((one) => one.id === id);
    if (!prep) throw new Error(`no ${id}`);
    const { hole } = prep;
    expect([id, floor, top, across, height]).toEqual([id, n(prep.centreFromFloor), n(prep.centreFromTop), hole === null ? "-" : hole.kind === "rect" ? `${n(hole.u[0])} to ${n(hole.u[1])}` : n(hole.u), n(prep.height)]);
  }
  // The cut list counts the steel that lies on the floor.
  const view = model.elements[views.cut];
  if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("no cut list");
  expect(view.props.scheduleV2.filters).toContainEqual({ path: "type_mark", op: "in", value: pieces.map(({ mark }) => mark) });
  const list = openScheduleWithFallback(model, view.props.scheduleV2, { viewId: view.id, revision: model.revision }).rows();
  const column = (heading: RegExp) => Array.from<unknown>(list.values.get(list.columns.find((one) => heading.test(one.heading))?.id ?? "")?.values ?? []);
  const [marks, widths, lengths] = [column(/MARK/), column(/WIDTH/), column(/LENGTH/)];
  expect([...marks].sort()).toEqual(pieces.map(({ mark }) => mark).sort());
  for (const { mark, widthMm, lengthMm } of pieces) {
    const at = marks.indexOf(mark);
    expect({ mark, off: [Math.abs(Number(widths[at]) - widthMm) < 0.0051, Math.abs(Number(lengths[at]) - lengthMm) < 0.0051] }).toEqual({ mark, off: [true, true] });
  }
  // Nothing left of the 124 wall's own sizes, but for the row that compares a 190 wall with it.
  expect(wordsOn(model).filter((text) => /295\.75|THROAT 128|WALL 124|DEPTH 154|SOFFIT 69|206\.6/.test(text))).toEqual(thickness === 190 ? ["WALL 124", "295.75"] : []);
});

it("goes back with one undo, and going back to 124 is the same as never leaving", () => {
  const log = from(124), before = contents(log.head), sheetBefore = printed(log.head);
  const { revision } = change(log, 190);
  expect(printed(log.head)).not.toBe(sheetBefore);
  log.ok({ type: "undo", revision });
  expect(contents(log.head)).toEqual(before);
  expect(printed(log.head)).toBe(sheetBefore);

  for (const thickness of [190, 300, 139.7, 124]) change(log, thickness);
  expect(contents(log.head)).toEqual(before);
});

it("prints clean from the thinnest wall the frame takes to the thickest the sheet has room for", () => {
  for (const hand of ["LHR", "RHR"] as const) for (const thickness of [118, 139.7, 220, 260.3, 320]) {
    const log = from(124, hand);
    change(log, thickness);
    expect({ hand, thickness, found: proof(log.head) }).toEqual({ hand, thickness, found: [] });
  }
}, 60_000);

it("keeps what a person added, moved or deleted", () => {
  const log = from(124), moved = "text-g460-jamb-steel-1", gone = "text-g460-jamb-leaf-2", bends = "note-g460-bends", at = item(log.head, moved).points[0];
  if (!at) throw new Error("no words on the jamb");
  run(log, [
    { type: "add_drawing_item", itemId: "by-hand-sheet", ownerId: sheet, shape: "text", points: [{ x: 440, y: 420 }], text: "Hold for the shop's answer" },
    { type: "add_drawing_item", itemId: "by-hand-view", ownerId: views.jamb, shape: "text", points: [at], text: "Grout here" },
    { type: "update_drawing_item", itemId: moved, points: [{ x: at.x + 3, y: at.y + 2 }] },
    { type: "delete_elements", ids: [gone], policy: "refuse" },
    { type: "edit_field_block", itemId: bends, template: `${item(log.head, bends).block?.template ?? ""}\nChecked by | the shop` },
  ]);
  const byHand = ["by-hand-sheet", "by-hand-view"].map((id) => log.head.elements[id]);
  change(log, 190);
  expect(["by-hand-sheet", "by-hand-view"].map((id) => log.head.elements[id])).toEqual(byHand);
  expect(wordsOn(log.head)).toEqual(expect.arrayContaining([expect.stringContaining("HOLD FOR THE SHOP"), "GROUT HERE"]));
  // As far from its place at 190 as it was from its place at 124.
  const [now, there] = [item(log.head, moved).points[0], item(seeded(190), moved).points[0]];
  if (!now || !there) throw new Error("no words on the jamb");
  expect([now.x - there.x, now.y - there.y].map((v) => Math.round(v * 1000) / 1000)).toEqual([3, 2]);
  const deleted = log.head.elements[gone];
  expect(deleted === undefined || (deleted.kind === "drawing_item" && deleted.deleted)).toBeTruthy();
  expect(item(log.head, bends).block?.template).toBe(`${item(seeded(190), bends).block?.template ?? ""}\nChecked by | the shop`);
});

it("refuses in words, and changes nothing, when a size it has to change was typed over", () => {
  const log = from(124);
  log.ok({ type: "update_drawing_item", itemId: "text-g460-jamb-steel-3", text: "BLANK as the shop says" });
  expect(refusal(log.head, 190)).toBe('"BLANK as the shop says" on the shop drawing was changed by hand, where this has to write a new size. Put it back or delete it, then try again.');
  const table = from(124), change460 = "note-g460-change";
  table.ok({ type: "edit_field_block", itemId: change460, template: (item(table.head, change460).block?.template ?? "").replace("As drawn", "As built") });
  expect(refusal(table.head, 190)).toMatch(/^The table "CHANGE ONE INPUT.*" was changed by hand/);
});

it("refuses duplicate edited table rows rather than guessing which copy to update", () => {
  const log = from(124), id = "note-g460-bends", old = item(log.head, id).block?.template ?? "";
  const row = old.split("\n")[1];
  if (!row) throw new Error("no bend row");
  log.ok({ type: "edit_field_block", itemId: id, template: `${old}\n${row}` });
  expect(refusal(log.head, 190)).toContain("was changed by hand");
});

it("refuses in words what the frame, the drawing or the wall can't take", () => {
  const model = seeded(124);
  for (const thickness of [80, 100]) expect(refusal(model, thickness)).toContain("HM-1: The closer plate is 56 mm wide, and the soffit has only");
  expect(refusal(model, 400)).toBe("The frame would be 430 mm deep, and sheet G-460 has room for one up to 350 mm. Make the wall thinner.");
  expect(refusal(model, 124)).toBe("The wall is already 124 mm thick.");
  for (const bad of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) expect(refusal(model, bad)).toContain("more than zero");
  expect(refusal(model, 190, partId)).toBe("That isn't a wall.");
  expect(refusal(model, 190, "nowhere")).toBe("That isn't a wall.");

  const line = model.elements[wall];
  if (line?.kind !== "wall") throw new Error("no wall");
  const as = (changed: Partial<typeof line>): ModelState => ({ ...model, elements: { ...model.elements, [wall]: { ...line, ...changed } } });
  expect(refusal(as({ typeId: asElementId("W1") }), 190)).toContain("comes from its type");
  expect(refusal(as({ values: { "material.layer_set": "layer_set:w1" } }), 190)).toContain("made of layers");
  if (line.placement?.kind !== "line") throw new Error("no placement");
  for (const lateral of ["left", "right"] as const) expect(refusal(as({ placement: { ...line.placement, lateral } }), 190)).toContain("placed by its face");
});

it("resolves a legacy wall's level name for both the edit and the mismatch check", () => {
  const seed = seeded(124), line = seed.elements[wall];
  if (line?.kind !== "wall") throw new Error("no wall");
  const { placement: _placement, ...fields } = line;
  const legacy = (level: string, thickness: number): ModelState => ({
    ...seed, elements: { ...seed.elements, [wall]: { ...fields, thickness, partition: { level, zone: "A", discipline: "architecture" } } },
  });
  expect(hollowMetalWallChange(legacy("Level 1", 124), wall, 190)).toMatchObject({ ok: true, frames: [{ partId }] });
  expect(hollowMetalWallChange(legacy("Unknown", 124), wall, 190)).toMatchObject({ ok: true, frames: [] });
  const engine = new LintEngine();
  engine.build(legacy("Level 1", 190));
  expect(engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [HOLLOW_METAL_WALL_RULE] })).toMatchObject([{ elementIds: [partId, wall].sort() }]);
});

it("does not rework or flag a frame over a low wall, below a raised wall or after demolition", () => {
  const seed = seeded(124), line = seed.elements[wall], frame = seed.elements[partId];
  if (line?.kind !== "wall" || frame?.kind !== "part" || line.placement?.kind !== "line") throw Error("Missing wall or frame");
  const mismatched = { ...line, thickness: 190 };
  const cases: ModelState["elements"][] = [
    { [wall]: mismatched, [partId]: { ...frame, offsetMm: line.height } },
    { [wall]: { ...mismatched, placement: { ...line.placement, startOffsetMm: 3000, endOffsetMm: 3000 } } },
    { [wall]: { ...mismatched, phaseCreated: "phase-existing", phaseDemolished: "phase-new" } },
  ];
  for (const row of cases) {
    const model = { ...seed, elements: { ...seed.elements, ...row } };
    expect(hollowMetalWallChange(model, wall, 200)).toMatchObject({ ok: true, frames: [], command: { commands: [{ type: "set_element_thickness" }] } });
    const engine = new LintEngine();
    engine.build(model);
    expect(engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [HOLLOW_METAL_WALL_RULE] })).toEqual([]);
  }
});

it("refuses to resize a frame that could belong to either wall", () => {
  const seed = seeded(124), line = seed.elements[wall];
  if (line?.kind !== "wall") throw Error("Missing wall");
  const id = asElementId("parallel-wall");
  expect(refusal({ ...seed, elements: { ...seed.elements, [id]: { ...line, id } } }, 190)).toContain("more than one wall");
});

it("refuses to emit a wall change too large for a single batch", () => {
  const model = seeded(124), part = model.elements[partId];
  if (part?.kind !== "part") throw new Error("no frame");
  const elements = { ...model.elements };
  for (let i = 0; i < MAX_EDIT_BATCH_STEPS; i++) {
    const id = asElementId(`extra-${i}`);
    elements[id] = { ...part, id };
  }
  expect(refusal({ ...model, elements }, 190)).toContain("limit for one batch");
});

it("refuses a frame that another wall uses too", () => {
  const log = from(124), part = log.head.elements[partId];
  if (part?.kind !== "part") throw new Error("no frame");
  log.ok({ type: "place_part", partId: "elsewhere", typeId: part.typeId, levelId: "L1", position: { x: 20_000, y: 20_000 }, mark: "HM-1" });
  expect(refusal(log.head, 190)).toBe("HM-1 is also placed outside this wall, and it would change there too. Give this one a type of its own first.");
});

it.each(["HM-1", "hm-1"])("refuses duplicate stored frame mark %s even when the display name differs", (mark) => {
  const log = from(124), detail = hollowMetalDetail({ ...openingAt(124), mark });
  if (!detail.ok) throw new Error("no second frame");
  const other = hollowMetalOpeningType(detail.detail);
  log.ok({ type: "place_part", partId: "second-frame", typeId: "second-frame-type", partType: { ...other, typeName: "Renamed second frame" }, levelId: "L1", position: { x: 20_000, y: 20_000 }, mark });
  expect(refusal(log.head, 190)).toContain("Two frames are marked HM-1");
});

it("changes a wall with no frame in it, and a frame with no drawing", () => {
  const log = level();
  run(log, [{ type: "create_element", elementId: "bare", levelId: "L1", kind: "wall", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 3000 } }, size: { heightMm: 2700, thicknessMm: 124 } }]);
  const alone = hollowMetalWallChange(log.head, "bare", 190);
  expect(alone).toMatchObject({ ok: true, frames: [], command: { commands: [{ type: "set_element_thickness", elementIds: ["bare"], thicknessMm: 190 }] } });

  // Turned to stand in a wall that runs 3 across for every 4 along.
  const detail = detailAt(124), rotationDeg = (Math.atan2(3000, 4000) * 180) / Math.PI, middle = { x: 2000, y: 1500 };
  const off = partToWorld({ position: { x: 0, y: 0 }, rotationDeg }, { x: 0, y: detail.size.wallY });
  log.ok({ type: "place_part", partId: "turned", typeId: "turned-type", partType: hollowMetalOpeningType(detail), levelId: "L1", position: { x: middle.x - off.x, y: middle.y - off.y }, rotationDeg, mark: "HM-1" });
  const made = hollowMetalWallChange(log.head, "bare", 190);
  if (!made.ok) throw new Error(made.problems.join(" "));
  expect(made.frames.map(({ partId: id }) => id)).toEqual(["turned"]);
  log.ok(made.command);
  const part = log.head.elements.turned;
  if (part?.kind !== "part") throw new Error("no frame");
  const now = partToWorld(part, { x: 0, y: detailAt(190).size.wallY });
  expect(Math.hypot(now.x - middle.x, now.y - middle.y)).toBeLessThan(0.01);
});

it("the model check names a frame whose wall was changed without it, until the frame follows", () => {
  const log = from(124);
  const check = () => {
    const engine = new LintEngine();
    engine.build(log.head);
    return engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [HOLLOW_METAL_WALL_RULE] }).map(({ elementIds, message }) => ({ elementIds, message }));
  };
  log.ok({ type: "create_element", elementId: "next-door", levelId: "L1", kind: "wall", placement: { kind: "line", start: { x: 0, y: 90_000 }, end: { x: 4000, y: 90_000 } }, size: { heightMm: 2700, thicknessMm: 124 } });
  const alone = (id: string, thicknessMm: number) => log.ok({ type: "set_element_thickness", elementIds: [id], thicknessMm });
  alone("next-door", 190);
  expect(check()).toEqual([]);
  alone(wall, 190);
  // The sheet agrees with itself, so its own proof has nothing to say.
  expect(proof(log.head)).toEqual([]);
  expect(check()).toEqual([{ elementIds: [partId, wall].sort(), message: expect.stringMatching(/^HM-1 was worked for a .* wall and stands in a .* one\. Its steel, cut list and shop drawing are for the old size\.$/) }]);
  change(log, 200);
  expect(check()).toEqual([]);
});

it("keeps a renamed apart type while updating its geometry with the wall", () => {
  const log = from(124);
  const apart = log.head.elements[SHOWCASE_HOLLOW_METAL.apart.partId];
  if (apart?.kind !== "part") throw new Error("no apart frame");
  const type = log.head.elements[apart.typeId];
  if (type?.kind !== "part_type") throw new Error("no apart type");
  const renamed = "My shop's assembly demonstration";
  log.ok({ type: "save_part_types", types: [{ typeId: type.id, definition: { ...type.definition, typeName: renamed } }] });
  change(log, 190);
  const result = log.head.elements[type.id], expected = seeded(190).elements[type.id];
  if (result?.kind !== "part_type" || expected?.kind !== "part_type") throw new Error("no apart results");
  expect(result.definition.typeName).toBe(renamed);
  expect(result.definition.model).toEqual(expected.definition.model);
});

it("does not rework an unrelated apart type just because its display name matches", () => {
  const log = from(124);
  const apart = log.head.elements[SHOWCASE_HOLLOW_METAL.apart.partId];
  if (apart?.kind !== "part") throw new Error("no apart frame");
  const type = log.head.elements[apart.typeId];
  if (type?.kind !== "part_type") throw new Error("no apart type");
  log.ok({ type: "save_part_types", types: [{ typeId: "unrelated-apart", definition: type.definition }] });
  const unrelated = log.head.elements["unrelated-apart"];
  change(log, 190);
  expect(log.head.elements["unrelated-apart"]).toEqual(unrelated);
});

it("refuses to silently update part of a frame whose piece mark no longer matches the generated sheet", () => {
  const log = from(124);
  const id = `${SHOWCASE_HOLLOW_METAL.piece}-type-hm-1-hj`, type = log.head.elements[id];
  if (type?.kind !== "part_type") throw new Error("no hinge blank type");
  log.ok({ type: "save_part_types", types: [{ typeId: type.id, definition: { ...type.definition, typeMark: "SHOP-ALIAS" } }] });
  expect(refusal(log.head, 190)).toContain("SHOP-ALIAS");
});
