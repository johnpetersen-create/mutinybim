/**
 * @jest-environment node
 *
 * building.hollowMetalFrame: one set of inputs makes the opening, the frame drawn apart and the flat steel, and calling
 * it again with the same id changes what is already placed.
 */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, openingWrapOf, partDefinition, withUpgradePolicy, type Command, type ModelState, type PartInstance, type PartTypeElement, type Revision } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { readHollowMetal } from "@permitzip/bim-pack-architecture";
import { building, defineScript, equipment, kitTypes, resolveValues, runScript, searchReference, sliceModel, units, type HollowMetalFrameInfo, type HollowMetalFrameSpec, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import frameExample from "../examples/hollow-metal-opening";
import wallExample from "../examples/change-the-wall";

installFirstPartyAddOns();

const { mm } = units;
const inMm = (m: HollowMetalFrameInfo["throat"]) => units.in_(m, "mm");
const empty = (): ModelState => ({ modelId: "hollow-metal", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

function apply(start: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return { ...result.model, revision: (model.revision + 1) as Revision };
  }, start));
}
async function exec(model: ModelState, script: ScriptDefinition, values: Parameters<typeof resolveValues>[1] = {}): Promise<{ readonly output: ScriptOutput; readonly model: ModelState }> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: resolveValues(script.manifest, values), scriptHash: "sha256:hollow-metal" }));
  return { output, model: output.kind === "edits" ? apply(model, output.batches) : model };
}
const layout = (run: (ctx: ScriptContext, level: string) => void) => defineScript({
  kind: "layout", parameters: {}, reads: { levels: true, kinds: ["wall", "opening", "part", "part_type"] },
  run(ctx) { run(ctx, building.level(ctx, { id: "L1", name: "Level 1", elevation: mm(0) })); },
});
const metric = (): ModelState => ({ ...empty(), settings: { ...DEFAULT_SETTINGS, unitSystem: "metric" } });
const refusal = async (spec: HollowMetalFrameSpec, model = metric()): Promise<string> =>
  exec(model, layout((ctx) => { building.hollowMetalFrame(ctx, spec); })).then(() => "", (error: unknown) => (error instanceof Error ? error.message : String(error)));
const typesOf = (model: ModelState) => Object.values(model.elements).filter((e): e is PartTypeElement => e.kind === "part_type");
const partsOf = (model: ModelState) => Object.values(model.elements).filter((e): e is PartInstance => e.kind === "part");
/** What a clash check says of the frames standing in their walls. */
const clashes = (model: ModelState) => {
  const frames = new Set<string>(partsOf(model).filter((p) => { const type = model.elements[p.typeId]; return type?.kind === "part_type" && openingWrapOf(type.definition); }).map((p) => p.id));
  expect(frames.size).toBeGreaterThan(0);
  const engine = new LintEngine();
  engine.build(model, []);
  return engine.check({ config: { ...DEFAULT_LINT_CONFIG, ruleset: "issue" } }).filter((f) => f.rule.startsWith("clash-") && f.elementIds.some((id) => frames.has(id))).map((f) => `${f.rule}: ${f.message}`);
};
const openingIn = (model: ModelState, id: string) => {
  const type = model.elements[id];
  if (type?.kind !== "part_type") throw new Error(`${id} isn't a part type`);
  const read = readHollowMetal(type.definition);
  if (!read.ok) throw new Error(read.problems.join(" "));
  return read.detail;
};

it("makes the opening, the frame apart and a flat type for every piece, in one edit", async () => {
  let info: HollowMetalFrameInfo | undefined;
  const { output, model } = await exec(empty(), layout((ctx) => { info = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1" }); }));
  expect(JSON.stringify(output.kind === "edits" ? output.batches : []).split('"save_part_types"')).toHaveLength(2);
  expect(info).toMatchObject({ opening: "hm", apart: "hm-apart", notes: expect.arrayContaining(["Sizes, bend radius and k-factor are typical. Check them with the shop.", expect.stringMatching(/^The hinge and strike plates stand .* off the back of the rabbet on shims/)]) });
  expect([info!.depth, info!.throat, info!.holeWidth, info!.holeHeight, info!.wallCenter].map((m) => +inMm(m).toFixed(6))).toEqual([154, 128, 991, 2182, 77]);
  expect(inMm(info!.blankWidth)).toBeCloseTo(295.75, 2);
  expect(info!.pieces.map((p) => [p.mark, p.qty, p.type])).toEqual([
    ["HM-1-HJ", 1, "hm-hj"], ["HM-1-SJ", 1, "hm-sj"], ["HM-1-HD", 1, "hm-hd"], ["HM-1-P1", 3, "hm-p1"], ["HM-1-P2", 1, "hm-p2"], ["HM-1-P3", 1, "hm-p3"], ["HM-1-S1", 6, "hm-s1"], ["HM-1-S2", 2, "hm-s2"], ["HM-1-A1", 8, "hm-a1"], ["HM-1-A2", 2, "hm-a2"],
  ]);
  expect(typesOf(model).map((t) => t.id).sort()).toEqual(["hm", "hm-apart", ...info!.pieces.map((p) => p.type)].sort());
});

it("reads the inputs in any unit, and turns the hand", async () => {
  const { model } = await exec(empty(), layout((ctx) => {
    building.hollowMetalFrame(ctx, { id: "a", mark: "A", hand: "RHR", wall: units.in(4.875), face: units.in(2), steel: mm(1.2) });
    building.hollowMetalFrame(ctx, { id: "b", mark: "B", throat: mm(150), wallKind: "masonry" });
    building.hollowMetalFrame(ctx, { id: "c", mark: "C", depth: mm(176) });
  }));
  const [a, b, c] = ["a", "b", "c"].map((id) => openingIn(model, id));
  expect(a).toMatchObject({ h: -1, opening: { wall: { thicknessMm: 123.825 }, profile: { faceMm: 50.8 }, steel: { thicknessMm: 1.2, insideRadiusMm: 1.2 } } });
  expect([b!.size.depth, c!.size.depth, b!.opening.wall.kind]).toEqual([176, 176, "masonry"]);
});

it("changes what is placed when it is called again with the same id, and does nothing when nothing changed", async () => {
  const frame = (wall: number, place: boolean) => layout((ctx, level) => {
    const made = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", wall: mm(wall) });
    if (place) equipment.place(ctx, { level, type: made.opening, mark: "HM-1", at: { x: mm(0), y: mm(0) } });
  });
  const first = await exec(empty(), frame(124, true));
  await expect(exec(first.model, frame(124, false))).rejects.toThrow("The script made no edits");
  const next = await exec(first.model, frame(190, false));
  expect(partsOf(next.model)).toEqual(partsOf(first.model));
  const [before, after] = [openingIn(first.model, "hm"), openingIn(next.model, "hm")];
  expect([before.size.depth, after.size.depth]).toEqual([154, 220]);
  expect(after.members.HJ.preps.map((p) => p.cut)).toEqual(before.members.HJ.preps.map((p) => p.cut));
});

it("finds the wall change and stages the frame, wall and steel together only with a complete model", async () => {
  expect(searchReference("change wall thickness hollow metal", 5).map((hit) => hit.name)).toContain("building.hollowMetalWallChange");
  expect(kitTypes().topic("HollowMetalWallFrameInfo", Infinity)?.declaration).toContain("afterBlankWidth: Measure");
  const first = await exec(empty(), layout((ctx, level) => {
    const frame = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", wall: mm(124) });
    const wall = building.wall(ctx, { id: "host", level, from: { x: mm(-1500), y: frame.wallCenter }, to: { x: mm(1500), y: frame.wallCenter }, thickness: mm(124), height: mm(2700) });
    building.wallOpening(ctx, { wall, along: mm(1500), width: frame.holeWidth, height: frame.holeHeight, sill: mm(0) });
    equipment.place(ctx, { level, type: frame.opening, mark: "HM-1", at: { x: mm(0), y: mm(0) } });
  }));
  const resize = (complete: boolean, thickness = mm(190)) => defineScript({
    kind: "layout", parameters: {}, reads: complete ? { all: true } : { levels: true },
    run(ctx) {
      const changes = building.hollowMetalWallChange(ctx, "host-1", thickness);
      ctx.report("Widths", changes.map((f) => [f.mark, inMm(f.beforeBlankWidth), inMm(f.afterBlankWidth)]));
    },
  });
  await expect(exec(first.model, resize(false))).rejects.toThrow(/complete working model/);
  await expect(exec(first.model, resize(true, mm(80)))).rejects.toThrow(/closer plate/);
  const { model, output } = await exec(first.model, resize(true));
  expect(output.kind === "edits" && output.batches.length).toBe(1);
  expect(output.report?.[0]?.value).toEqual([["HM-1", expect.closeTo(295.75, 2), expect.closeTo(361.75, 2)]]);
  expect(model.elements["host-1"]).toMatchObject({ kind: "wall", thickness: 190 });
  expect(openingIn(model, "hm").opening.wall.thicknessMm).toBe(190);
  expect(model.elements["hm-hj"]).toMatchObject({ definition: { typeValues: { hm_width: 361.75 } } });
  expect(clashes(model)).toEqual([]);
});

it("keeps a recess in the wall when a frame follows its thickness, and says so when it no longer fits", async () => {
  const first = await exec(empty(), layout((ctx, level) => {
    const frame = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", wall: mm(190) });
    const wall = building.wall(ctx, { id: "host", level, from: { x: mm(-1500), y: frame.wallCenter }, to: { x: mm(1500), y: frame.wallCenter }, thickness: mm(190), height: mm(2700) });
    building.wallOpening(ctx, { wall, along: mm(1500), width: frame.holeWidth, height: frame.holeHeight, sill: mm(0) });
    equipment.place(ctx, { level, type: frame.opening, mark: "HM-1", at: { x: mm(0), y: mm(0) } });
  }));
  const host = first.model.elements["host-1"];
  if (host?.kind !== "wall") throw new Error("Missing wall");
  const cuts = [{ id: "r", kind: "recess" as const, face: "left" as const, fromMm: 100, toMm: 500, bottomMm: 500, topMm: 1500, depthMm: 120 }];
  const cut: ModelState = { ...first.model, elements: { ...first.model.elements, "host-1": { ...host, cuts } } };
  const resize = (thickness: number) => defineScript({ kind: "layout", parameters: {}, reads: { all: true }, run(ctx) { building.hollowMetalWallChange(ctx, "host-1", mm(thickness)); } });
  const warnings = (output: ScriptOutput) => (output.report ?? []).filter((r) => r.label === "Warning: wall recesses this script changed").map((r) => r.value);
  for (const [thickness, said] of [[210, []], [124, [expect.stringContaining("Recess r in Wall host-1 is no longer cut")]]] as const) {
    const { model, output } = await exec(cut, resize(thickness));
    expect(model.elements["host-1"]).toMatchObject({ thickness, cuts });
    expect(openingIn(model, "hm").opening.wall.thicknessMm).toBe(thickness);
    expect(warnings(output)).toEqual(said);
  }
});

it("queries sorted, unique or ambiguous frame hosts without editing and refuses a partial model", async () => {
  const { model } = await exec(metric(), layout((ctx, level) => {
    const frame = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1" });
    const y = frame.wallCenter;
    building.wall(ctx, { id: "z-host", level, from: { x: mm(-1500), y }, to: { x: mm(1500), y }, thickness: mm(124), height: mm(2700) });
    building.wall(ctx, { id: "a-joined", level, from: { x: mm(1500), y }, to: { x: mm(3000), y }, thickness: mm(124), height: mm(2700) });
    building.wall(ctx, { id: "b-next", level, from: { x: mm(3000.5), y }, to: { x: mm(5000), y }, thickness: mm(124), height: mm(2700) });
    building.wall(ctx, { id: "skip-gap", level, from: { x: mm(5001), y }, to: { x: mm(6000), y }, thickness: mm(124), height: mm(2700) });
    equipment.place(ctx, { id: "door", level, type: frame.opening, mark: "HM-1", at: { x: mm(0), y: mm(0) } });
  }));
  const query = (complete: boolean, id = "door") => defineScript({
    kind: "layout", parameters: {}, reads: complete ? { all: true } : { levels: true },
    run(ctx) { ctx.report("Hosts", building.hollowMetalFrameWalls(ctx, id)); },
  });
  const result = await exec(model, query(true));
  expect(result.output.report?.[0]?.value).toEqual({ hostIds: ["z-host-1"], joinedIds: ["a-joined-1", "b-next-1", "z-host-1"] });
  expect(result.model).toEqual(model);
  await expect(exec(model, query(false))).rejects.toThrow(/complete working model/);
  expect((await exec(model, query(true, "unknown"))).output.report?.[0]?.value).toEqual({ hostIds: [], joinedIds: [] });
  const host = model.elements["z-host-1"];
  if (host?.kind !== "wall") throw new Error("Missing host");
  const ambiguous = { ...model, elements: { ...model.elements, "a-host": { ...host, id: "a-host" as typeof host.id } } };
  const multiple = await exec(ambiguous, query(true));
  expect(multiple.output.report?.[0]?.value).toEqual({ hostIds: ["a-host", "z-host-1"], joinedIds: [] });
  expect(multiple.model).toEqual(ambiguous);
});

it("declares both leaf dimensions to scripts and editors", () => {
  const spec = kitTypes().topic("HollowMetalFrameSpec", Infinity)?.declaration;
  expect(spec).toContain("leafWidth?: Measure");
  expect(spec).toContain("leafHeight?: Measure");
});

it("makes a door of another size, with hinges to suit", async () => {
  const { model } = await exec(empty(), layout((ctx) => { building.hollowMetalFrame(ctx, { id: "tall", mark: "T", leafWidth: units.ft(4), leafHeight: units.ft(8) }); }));
  // 4 ft and 8 ft, and 76 and 48 more for the hole.
  expect(openingIn(model, "tall")).toMatchObject({ size: { holeWidth: 1295.2, holeHeight: 2486.4 }, opening: { leaf: { widthMm: 1219.2, heightMm: 2438.4, thicknessMm: 45 }, hinges: { centresMm: [250, 901, 1553, 2204.4] } } });
});

it("reports changed quantities for existing types when the leaf gains or loses a hinge", async () => {
  let notes: readonly string[] = [];
  const frame = (height: number) => layout((ctx) => {
    notes = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", leafHeight: mm(height) }).notes;
  });
  const first = await exec(metric(), frame(2134));
  const taller = await exec(first.model, frame(2438));
  expect(notes.join()).toContain("HM-1-P1 changed from 3 to 4 per frame");
  expect(notes.join()).toContain("HM-1-S1 changed from 6 to 8 per frame");
  await exec(taller.model, frame(2134));
  expect(notes.join()).toContain("HM-1-P1 changed from 4 to 3 per frame");
  expect(notes.join()).toContain("HM-1-S1 changed from 8 to 6 per frame");
});

it("deletes a piece the frame no longer has, with what was laid out of it, and says so", async () => {
  let info: HollowMetalFrameInfo | undefined;
  const frame = (spec: Partial<HollowMetalFrameSpec>, lay: boolean) => layout((ctx, level) => {
    info = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", ...spec });
    if (lay) info.pieces.forEach((p, i) => { equipment.place(ctx, { level, type: p.type, mark: p.mark, at: { x: mm(0), y: mm(5000 + i * 500) } }); });
  });
  const first = await exec(metric(), frame({}, true));
  expect(info?.notes.join()).not.toMatch(/deleted|is new/);
  const without = await exec(first.model, frame({ closer: false }, false));
  expect(info?.pieces.map((p) => p.mark)).not.toContain("HM-1-P3");
  expect(info?.notes).toEqual(expect.arrayContaining([expect.stringMatching(/^This frame no longer has a .*P3.*, so that piece was deleted, with every one placed \(1\): HM-1-P3\.$/)]));
  expect(partsOf(first.model).filter((p) => p.mark === "HM-1-P3")).toHaveLength(1);
  expect(partsOf(without.model).map((p) => p.mark).sort()).toEqual(info?.pieces.map((p) => p.mark).sort());
  expect(typesOf(without.model).map((t) => t.id).sort()).toEqual(["hm", "hm-apart", ...(info?.pieces ?? []).map((p) => p.type)].sort());
  // Nothing more to do the second time.
  await expect(exec(without.model, frame({ closer: false }, false))).rejects.toThrow("The script made no edits");
  // Back again, the plate is there to place, and it says to.
  const back = await exec(without.model, frame({}, false));
  expect(typesOf(back.model).map((t) => t.id)).toContain("hm-p3");
  expect(info?.notes).toContain("HM-1-P3 is new on this frame. Lay it flat too, or a cut list misses it.");
});

/** A shelf of a person's own, saved under an id a frame might use. */
const shelf = (typeId: string): readonly Command[] => [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "place_part", partId: "shelf", typeId, levelId: "L1", position: { x: 9000, y: 0 }, mark: "SHELF", partType: partDefinition("My shelf", {
    typeName: "Shelf P3", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
    geometry: [{ kind: "box", center: [0, 0, 10], size: [600, 300, 20] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 300] }], source: { kind: "builtin", libraryVersion: "test" },
  }) },
];

it("leaves alone a type that isn't this frame's own piece, whatever its id", async () => {
  // A person's own shelf, before the frame is first made and after.
  const own = apply(metric(), shelf("hm-p3"));
  const make = (id: string, mark: string, spec: Partial<HollowMetalFrameSpec> = {}, place = false) => layout((ctx, level) => {
    const made = building.hollowMetalFrame(ctx, { id, mark, ...spec });
    if (place) equipment.place(ctx, { level, type: made.opening, mark, at: { x: mm(0), y: mm(0) } });
  });
  const first = await exec(own, make("hm", "HM-1", { closer: false }));
  const again = await exec(first.model, make("hm", "HM-1", { closer: false, wall: mm(190) }));
  for (const { model } of [first, again]) expect([model.elements["hm-p3"], model.elements["shelf"]]).toEqual([own.elements["hm-p3"], own.elements["shelf"]]);
  // Another whole door.
  const door = await exec(apply(first.model, [{ type: "delete_elements", ids: ["shelf", "hm-p3"], policy: "disconnect" }]), make("hm-p3", "HM-2", {}, true));
  const both = await exec(door.model, make("hm", "HM-1", { closer: false, wall: mm(190) }));
  expect(openingIn(both.model, "hm-p3").opening.mark).toBe("HM-2");
  expect(partsOf(both.model).map((p) => p.mark)).toEqual(["HM-2"]);
  // With its closer the frame needs that id for a plate, and it won't write over what has it.
  await expect(exec(own, make("hm", "HM-1"))).rejects.toThrow('the part type "hm-p3" is already Shelf P3, and this frame would write over it. Give the frame another `id`.');
  await expect(exec(both.model, make("hm", "HM-1"))).rejects.toThrow('"hm-p3" is already HM-2');
});

it("won't write over a person's own part because it has a parameter called apart", async () => {
  const [level, place] = shelf("door-apart");
  if (level?.type !== "create_level" || place?.type !== "place_part" || !place.partType) throw new Error("No shelf");
  const own = apply(metric(), [level, { ...place, partType: { ...place.partType, typeParams: [{ name: "apart", label: "Legs apart", kind: "number" }], typeValues: { apart: 400 } } }]);
  expect(await refusal({ id: "door", mark: "HM-9" }, own)).toContain('the part type "door-apart" is already Shelf P3, and this frame would write over it.');
  // The frame's own is still written over.
  const make = (wall: number) => layout((ctx) => { building.hollowMetalFrame(ctx, { id: "door", mark: "HM-9", wall: mm(wall) }); });
  const first = await exec(metric(), make(124)), next = await exec(first.model, make(190));
  expect(next.model.elements["door-apart"]).not.toEqual(first.model.elements["door-apart"]);
});

it.each([["door", "hm_data"], ["door-p3", "hm_piece"]] as const)("leaves an unrelated type at %s alone even when it has a parameter named %s", async (id, name) => {
  const [level, place] = shelf(id);
  if (level?.type !== "create_level" || place?.type !== "place_part" || !place.partType) throw new Error("No shelf");
  const own = apply(metric(), [level, { ...place, partType: { ...place.partType, typeParams: [{ name, label: "Shelf note", kind: "text", maxLength: 80 }], typeValues: { [name]: "My shelf" } } }]);
  expect(await refusal({ id: "door", mark: "HM-9" }, own)).toContain(`the part type "${id}" is already Shelf P3`);
});

it("names every plate it deletes, and deletes none for a frame it is making new", async () => {
  let info: HollowMetalFrameInfo | undefined;
  const frame = (closer: boolean, marks: readonly string[] = [], wall = 124) => layout((ctx, level) => {
    info = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", closer, wall: mm(wall) });
    for (const mark of marks) equipment.place(ctx, { level, type: "hm-p3", mark, at: { x: mm(0), y: mm(5000) } });
  });
  const first = await exec(metric(), frame(true, ["HM-1-P3", "SPARE, KEEP"]));
  await exec(first.model, frame(false));
  expect(info?.notes.find((note) => note.includes("deleted"))).toMatch(/with every one placed \(2\): HM-1-P3, SPARE, KEEP\.$/);
  const alone = apply(first.model, [{ type: "delete_elements", ids: ["hm"], policy: "disconnect" }]);
  const anew = await exec(alone, frame(false));
  const leftover = expect.stringMatching(/P3.* is left from an earlier frame with this id\. Delete it, or a cut list still counts it\.$/);
  expect(partsOf(anew.model)).toHaveLength(2);
  expect(info?.notes).toContainEqual(leftover);
  // Nor when it is worked again: this frame never had the plate.
  const again = await exec(anew.model, frame(false, [], 190));
  expect(openingIn(again.model, "hm").opening.wall.thicknessMm).toBe(190);
  expect(partsOf(again.model).map((p) => p.mark).sort()).toEqual(["HM-1-P3", "SPARE, KEEP"]);
  expect(info?.notes).toContainEqual(leftover);
  expect(info?.notes.join()).not.toContain("deleted");
});

it("rolls back the type save when a script catches a refused closer cleanup", async () => {
  const { model } = await exec(metric(), layout((ctx) => { building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1" }); }));
  const partial = defineScript({
    kind: "layout", parameters: {}, reads: { kinds: ["part_type"] },
    run(ctx) {
      try {
        building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", closer: false });
      } catch (error) {
        ctx.report("Refusal", String(error));
      }
    },
  });
  const caught = await exec(model, partial);
  expect(caught.output.report?.[0]?.value).toContain('Add "part" to reads.kinds');
  expect(typesOf(caught.model)).toEqual(typesOf(model));
});

it.each(["door hand", "bend lines", "G-460"])("finds the hollow metal example for %s", (query) => {
  expect(searchReference(query, 5).map((hit) => hit.name)).toContain("hollow-metal-opening");
});

it("refuses a script that doesn't read the part types, before it takes a frame for a new one", async () => {
  const { model } = await exec(metric(), layout((ctx) => { building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1" }); }));
  const blind = defineScript({ kind: "layout", parameters: {}, reads: { kinds: ["wall"] }, run(ctx) { building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", closer: false }); } });
  await expect(exec(model, blind)).rejects.toThrow('Add "part_type" to reads.kinds');
});

it("clashes with a wall too thick for it, whatever throat is typed over its own", async () => {
  const { model } = await exec(empty(), layout((ctx, level) => {
    const frame = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1" }), y = frame.wallCenter;
    const wall = building.wall(ctx, { level, from: { x: mm(-1500), y }, to: { x: mm(1500), y }, thickness: mm(400), height: mm(3000) });
    building.wallOpening(ctx, { wall, along: mm(1500), width: frame.holeWidth, height: frame.holeHeight, sill: mm(0) });
    equipment.place(ctx, { level, type: frame.opening, mark: "HM-1", at: { x: mm(0), y: mm(0) } });
  }));
  expect(clashes(model)).toEqual([expect.stringMatching(/^clash-hard: .*has a throat of/)]);
  const typed = apply(model, [{ type: "set_parameters", id: "hm", scope: "type", values: { opening_wrap_throat: 500 } }]);
  expect(clashes(typed)).toEqual([expect.stringMatching(/^clash-hard: /)]);
});

it("stands in the wall and the hole it asks for with no clash, whatever its size and hand", async () => {
  for (const spec of [{}, { hand: "RHR" as const, wall: mm(190) }, { leafWidth: mm(1220), leafHeight: mm(2438), face: mm(60) }]) {
    const { model } = await exec(empty(), layout((ctx, level) => {
      const frame = building.hollowMetalFrame(ctx, { mark: "HM-1", ...spec }), y = frame.wallCenter;
      const wall = building.wall(ctx, { level, from: { x: mm(-1500), y }, to: { x: mm(1500), y }, thickness: spec.wall ?? mm(124), height: mm(3000) });
      building.wallOpening(ctx, { wall, along: mm(1500), width: frame.holeWidth, height: frame.holeHeight, sill: mm(0) });
      equipment.place(ctx, { level, type: frame.opening, mark: "HM-1", at: { x: mm(0), y: mm(0) } });
    }));
    expect({ spec, clashes: clashes(model) }).toEqual({ spec, clashes: [] });
  }
});

it("refuses in words", async () => {
  expect(await refusal({ mark: "HM-1", depth: mm(150), wall: mm(130) })).toMatch(/building\.hollowMetalFrame: HM-1 can't be made\. The throat is 124 mm, and a 130 mm wall needs 134 mm .* Make the frame 10 mm deeper or the wall 10 mm thinner\./);
  // A model in feet and inches hears it in inches.
  expect(await refusal({ mark: "HM-1", depth: mm(150), wall: mm(130) }, empty())).toContain('Make the frame 0.394" deeper or the wall 0.394" thinner.');
  expect(await refusal({ mark: "HM-1", depth: mm(150), throat: mm(130) })).toMatch(/give the frame's `depth` or its `throat`, not both/);
  // A thin wall leaves no flat steel for the closer's plate. Leaving the plate out is the way on.
  expect(await refusal({ mark: "HM-1", wall: mm(92) })).toMatch(/closer plate is 56 mm wide/);
  expect(await refusal({ mark: "HM-1", wall: mm(92), closer: false })).toBe("");
  expect(await refusal({ mark: "HM-1", wall: units.of("force", 3, "lbf") })).toMatch(/`wall` is a length such as units\.mm\(124\); the value given is a force/);
  expect(await refusal({ mark: "HM-1", thickness: mm(3) } as HollowMetalFrameSpec)).toMatch(/thickness/);
  // The words name the input, in the model's own units.
  expect(await refusal({ mark: "HM-1", steel: mm(9) })).toContain("The steel's thickness is 9 mm, and it can't be more than 6 mm. Make it smaller.");
  expect(await refusal({ mark: "HM-1", steel: mm(9) }, empty())).toContain('The steel\'s thickness is 0.354", and it can\'t be more than 0.236". Make it smaller.');
  expect(await refusal({ mark: "HM-1", leafWidth: mm(-3) })).toContain("The leaf's width is -3 mm, and it can't be less than 300 mm. Make it bigger.");
});

// A script that worked a size out wrong hands over a null, a zero or a bare number. None of them is the 124 mm wall it would have been given.
it.each<[string, unknown, RegExp]>([
  ...(["wall", "steel", "depth", "throat", "face", "leafWidth", "leafHeight"] as const).flatMap((key): [string, unknown, RegExp][] =>
    [null, 0, "", Number.NaN, 190, "190", false].map((value) => [key, value, new RegExp(`\\\`${key}\\\` is a length with its unit, such as units\\.mm`)])),
  ["wall", { kind: "length", value: "0.19" }, /`wall` is a length with no number in it \("0\.19"\)/],
  ["wall", { kind: "length", value: Number.NaN }, /`wall` is a length with no number in it/],
  ["wall", { kind: "length", value: null }, /`wall` is a length with no number in it/],
  ["wall", units.mm(0), /The wall's thickness is 0 mm\. Make it more than zero\./],
  ["depth", units.mm(0), /The frame's depth is 0 mm\. Make it more than zero\./],
  ...[null, 0, "", "false", "true"].map((value): [string, unknown, RegExp] => ["closer", value, /`closer` is true or false/]),
  ...[null, 0, "", "left"].map((value): [string, unknown, RegExp] => ["hand", value, /The hand is .*\. Use LH, RH, LHR or RHR\./]),
  ...[null, 0, "", "brick"].map((value): [string, unknown, RegExp] => ["wallKind", value, /The kind of wall is .*\. Use .* or .*\./]),
  ...[null, 0, "", " "].map((value): [string, unknown, RegExp] => ["mark", value, /give the frame a `mark`/]),
  ...[null, 0, ""].map((value): [string, unknown, RegExp] => ["id", value, /`id` is text/]),
])("never makes the usual frame from a bad %s: %j", async (key, value, words) => {
  const spec: unknown = { mark: "HM-1", [key]: value };
  expect(await refusal(spec as HollowMetalFrameSpec)).toMatch(words);
});

it("takes an input left undefined as left out", async () => {
  const { model } = await exec(empty(), layout((ctx) => { building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-1", hand: undefined, wall: undefined, wallKind: undefined, steel: undefined, closer: undefined, depth: undefined }); }));
  expect(openingIn(model, "hm")).toMatchObject({ size: { depth: 154 }, opening: { hand: "LHR", closer: { fromHingeMm: expect.any(Number) } } });
});

it("runs the example: one change moves the door, the frame apart and the steel to cut", async () => {
  const { output, model } = await exec(empty(), frameExample);
  expect(output.report?.find((r) => r.label.startsWith("One change"))?.value).toEqual({
    before: { depth: 154, throat: 128, blank: 295.75, hole: "991 x 2182" }, after: { depth: 220, throat: 194, blank: 361.75, hole: "991 x 2182" },
  });
  const reported = (label: string) => output.report?.find((r) => r.label.startsWith(label))?.value;
  expect(reported("Profile")).toEqual(["Return, pull side: 13", "Face, pull side: 50", "Rabbet, leaf side: 47", "Stop, leaf side: 16", "Soffit: 135", "Stop, far side: 16", "Rabbet, far side: 38", "Face, push side: 50", "Return, push side: 13"]);
  expect(reported("Preps in mm")).toHaveLength(13);
  expect(reported("Preps in mm")).toEqual(expect.arrayContaining([expect.objectContaining({ prep: "HJ-hinge-3", up_from_floor: 1900, height: 114, across_flat: "56.97 to 99.34" }), expect.objectContaining({ prep: "SJ-silencer-1", across_flat: "108.91 to 114.91" })]));
  expect(reported("Preps that moved")).toEqual([]);
  expect(openingIn(model, "example-hollow-metal").opening.wall.thicknessMm).toBe(190);
  expect(partsOf(model)).toHaveLength(28);
  expect(clashes(model)).toEqual([]);
  const view = Object.values(model.elements).find((e) => e.kind === "view" && e.name === "Cut list, one EX-HM7 frame");
  if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("No cut list");
  const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId: view.id, revision: model.revision }).rows();
  const cells = (heading: RegExp) => Array.from<unknown>(rows.values.get(rows.columns.find((c) => heading.test(c.heading))?.id ?? "")?.values ?? []);
  expect(cells(/mark/i)).toEqual(["A1", "A2", "HD", "HJ", "P1", "P2", "P3", "S1", "S2", "SJ"].map((tail) => `EX-HM7-${tail}`));
  expect(rows.rowElementIds?.map((ids) => ids.length)).toEqual([8, 2, 1, 1, 3, 1, 1, 6, 2, 1]);
  expect([cells(/width/i)[3], cells(/length/i)[3]]).toEqual([361.75, 2197]);
});

it("runs the example with other inputs", async () => {
  const { output, model } = await exec(empty(), frameExample, { hand: "RHR", wall: 0.15, changed_wall: 0.15, leaf_width: 0.76, leaf_height: 2.438, face: 0.06 });
  expect(openingIn(model, "example-hollow-metal")).toMatchObject({ h: -1, size: { depth: 180, frameWidth: 886, holeHeight: 2496 }, opening: { hand: "RHR", profile: { faceMm: 60 } } });
  expect(output.report?.[0]?.label).toBe("One change, a 150 mm wall to 150 mm");
  expect(clashes(model)).toEqual([]);
});

it.each(["hollow metal frame", "door frame shop drawing", "flat blank bend allowance"])("is found by asking for: %s", (query) => {
  expect(searchReference(query, 5).map((hit) => hit.name)).toContain("building.hollowMetalFrame");
});

it("reads the saved opening without resetting hand, closer, leaf size or an explicit throat", async () => {
  const spec = { id: "hm", mark: "HM-1", hand: "RH", leafWidth: mm(980), closer: false, throat: mm(140) } as const;
  await exec(metric(), layout((ctx) => {
    const made = building.hollowMetalFrame(ctx, spec);
    expect(building.hollowMetalFrameInputs(ctx, made.opening)).toMatchObject(spec);
    expect(building.hollowMetalFrameInputs(ctx, made.apart)).toBeNull();
  }));
});

it("refuses an ambiguous host or unreadable frame before writing any wall or shop drawing", async () => {
  const { model } = await exec(metric(), layout((ctx, level) => {
    const frame = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-26" });
    const y = frame.wallCenter;
    building.wall(ctx, { level, from: { x: mm(-1500), y }, to: { x: mm(1500), y }, thickness: mm(124), height: mm(3000) });
    equipment.place(ctx, { level, type: frame.opening, mark: "HM-26", at: { x: mm(0), y: mm(0) } });
  }));
  const type = model.elements["hm"], wall = Object.values(model.elements).find((e) => e.kind === "wall");
  if (type?.kind !== "part_type" || !wall) throw new Error("Missing frame or wall");
  const definition = { ...type.definition, typeValues: { ...type.definition.typeValues, hm_data: "{" } };
  for (const elements of [
    { ...model.elements, hm: { ...type, definition } },
    { ...model.elements, other: { ...wall, id: "other" as typeof wall.id } },
  ]) {
    const { output } = await exec({ ...model, elements }, wallExample);
    expect(output).toMatchObject({ report: [expect.objectContaining({ label: "Nothing changed" })] });
    expect(output.kind === "edits" ? output.batches : []).toEqual([]);
  }
});

it("does not follow a retained wall back to a wall demolished before the door was built", async () => {
  const walls: string[] = [];
  const { model } = await exec(metric(), layout((ctx, level) => {
    const frame = building.hollowMetalFrame(ctx, { id: "hm", mark: "HM-26" });
    const y = frame.wallCenter;
    for (const [i, id] of ["host", "retained", "old"].entries()) {
      walls.push(building.wall(ctx, { id, level, from: { x: mm(i * 3000), y }, to: { x: mm((i + 1) * 3000), y }, thickness: mm(124), height: mm(3000) }));
    }
    const left = building.wall(ctx, { id: "left", level, from: { x: mm(-3000), y }, to: { x: mm(0), y }, thickness: mm(124), height: mm(3000) });
    walls.push(left);
    equipment.place(ctx, { id: "door", level, type: frame.opening, mark: "HM-26", at: { x: mm(1500), y: mm(0) } });
  }));
  const [hostId, retainedId, oldId, leftId] = walls;
  if (!hostId || !retainedId || !oldId || !leftId) throw new Error("Expected four wall ids");
  const retained = model.elements[retainedId], old = model.elements[oldId];
  if (retained?.kind !== "wall" || old?.kind !== "wall") throw new Error("Missing walls");
  const elements = {
    ...model.elements,
    [retainedId]: { ...retained, phaseCreated: "phase-existing" },
    [oldId]: { ...old, phaseCreated: "phase-existing", phaseDemolished: "phase-new" },
  };
  const query = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      ctx.report("Joined walls", building.hollowMetalFrameWalls(ctx, "door").joinedIds);
    },
  });
  const { output } = await exec({ ...model, elements }, query);
  expect(output.report).toEqual([{ label: "Joined walls", value: [leftId, hostId, retainedId].sort() }]);

  // A retained host and door can see both ends, but the left and old walls never stand together.
  const host = model.elements[hostId], door = model.elements["door"];
  if (host?.kind !== "wall" || door?.kind !== "part") throw new Error("Missing host or door");
  const both = { ...elements, [hostId]: { ...host, phaseCreated: "phase-existing" }, door: { ...door, phaseCreated: "phase-existing" } };
  await expect(exec({ ...model, elements: both }, query)).rejects.toThrow(/different construction phases/);
});
