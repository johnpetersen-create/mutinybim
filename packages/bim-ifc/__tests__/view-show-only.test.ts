/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * A view's Show only (`showOnlyDisciplines`) on the model's own objects, drawn here and imported alike: what a plan
 * and the live 3D view leave out, and that someone who came in by a guest link sees what the host sees and is
 * never sent the rest.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DISCIPLINE_POINT, activeCategoryRegistry, bidPackageScope, buildCategoryRegistry, buildViewPickIndex, buildViewScene, displayContextOf, elementLook, executeCommand, explainPlanVisibility, findImpactedSheets, isUnidentified, landImport, linkedLeftOutByShowOnly, linkedUnidentified, partitionOf, playCopy, sheetsShowingElements, shownDisciplinesOf, unidentifiedCount, updatePlayCopy, visiblePlanParts, visibleViewLevelElements, withCategoryRegistry, withUpgradePolicy, type BimElement, type LinkedSurfaceSource, type ModelState, type PartInstance, type PartTypeElement, type ViewElement } from "@permitzip/bim-kernel";
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { PackSet, bindModelPacks, contribute, unbindModelPacks, withPackSet } from "@permitzip/bim-kernel/packs";
import * as THREE from "three";
import { ModelViewer3D } from "../../bim-viewer-3d/src";
import { KeptDraws } from "../../bim-viewer-3d/src/kept-draws";
import { liveDisplayOf } from "../../bim-viewer-3d/src/live-display";
import { DEFAULT_ELEVATIONS } from "../../bim-viewer-3d/src/native-geometry";
import { ViewerPalette } from "../../bim-viewer-3d/src/viewer-colors";
import { importIfc } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

installFirstPartyAddOns();

const A = "architecture", S = "structure", P = "plumbing", M = "mechanical", F = "fire_protection";
const BAR = "firm:behind_the_bar";
const CROP = { min: { x: -20000, y: -20000 }, max: { x: 40000, y: 40000 } };

const run = (m: ModelState, command: unknown): ModelState => {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command as Parameters<typeof executeCommand>[1]));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};
const put = (m: ModelState, ...records: readonly object[]): ModelState => ({ ...m, elements: { ...m.elements, ...Object.fromEntries(records.map((r) => [Reflect.get(r, "id") as string, { version: 1, authoredRev: {}, ...r }])) } as ModelState["elements"] });
const partition = (discipline: string) => ({ level: "Level 1", zone: "Z1", discipline });

/** Imported objects of every kind an import makes, then ours: a wall, a floor, pipes in three systems, and work of the firm's own trade. */
function building(): ModelState {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.storey("Level 2", 3500);
  const objects = [["wall", "IFCWALL", ".STANDARD."], ["column", "IFCCOLUMN", ".COLUMN."], ["railing", "IFCRAILING", ".HANDRAIL."], ["slab", "IFCSLAB", ".FLOOR."], ["proxy", "IFCBUILDINGELEMENTPROXY", ".NOTDEFINED."], ["brace", "IFCMEMBER", ".BRACE."]] as const;
  objects.forEach(([name, entity, rest], i) => t.product("Level 1", entity, name, [i * 2000 + 1000, 2000, 0], t.body([t.extrude(t.rect(800, 300), name === "slab" ? 200 : 2000)]), rest, { tag: name }));
  const records = importIfc(t.text(), { model: hostModel(), referenceId: "r", sourceId: "v", sourceKey: "k", label: "Made up", disciplines: [A] }).records;
  let m = withUpgradePolicy(() => true, () => landImport(hostModel(), records)).model;
  const level = Object.values(m.elements).find((el) => el.kind === "level" && el.name === "Level 1")?.id;
  const pipe = (id: string, y: number, systemId: string) => ({ id, kind: "run_segment", domain: "pipe", systemId, levelId: level, start: { x: 0, y, z: 1000 }, end: { x: 6000, y, z: 1000 }, size: { shape: "round", diameter: 60 }, flow: 0, links: {}, branches: [], partition: partition(P) });
  const system = (id: string, systemKind: string) => ({ id, kind: "mep_system", name: id, systemKind, domain: "pipe" });
  const railing = Object.values(m.elements).find((el): el is PartInstance => el.kind === "part" && partitionOf(el).discipline === "general");
  if (!railing) throw new Error("no generic part came in");
  m = put(m, system("cold", "domestic_cold_water"), system("heat", "hydronic_supply"), system("fire", "fire_protection_wet"), system("odd", "other"),
    pipe("pipe-cold", 6000, "cold"), pipe("pipe-heat", 7000, "heat"), pipe("pipe-fire", 8000, "fire"), pipe("pipe-odd", 9000, "odd"),
    { ...railing, id: "bar-tap", position: { x: 1000, y: 11000 }, partition: partition(BAR) });
  for (const [id, y] of [["own-wall", 14000], ["bar-wall", 16000]] as const) m = run(m, { type: "create_element", elementId: id, kind: "wall", levelId: level, placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } });
  m = put(m, { ...m.elements["bar-wall" as BimElement["id"]], partition: partition(BAR) });
  m = run(m, { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: CROP, props: { level: "Level 1", scale: 100 } });
  m = run(m, { type: "create_3d_view", viewId: "walk", name: "Walk", lookFrom: "south_west", cropBox: { center: { x: 5000, y: 8000, z: 2000 }, halfSize: { x: 30000, y: 30000, z: 6000 }, rotationDeg: 0 } });
  return m;
}

const PACKS = PackSet.create([], { firm: [contribute(DISCIPLINE_POINT, [{ id: BAR, label: "Behind the bar", parent: P, display: { colour: "#7c3aed" } }])] });
const model = building();
beforeAll(() => bindModelPacks(model.modelId, PACKS));
afterAll(() => unbindModelPacks(model.modelId));

const view = (m: ModelState, id: string) => m.elements[id as BimElement["id"]] as ViewElement;
const only = (m: ModelState, viewId: string, ...showOnlyDisciplines: string[]) => run(m, { type: "set_view_properties", viewId, props: { showOnlyDisciplines } });
const standing = (m: ModelState) => Object.values(m.elements).filter((el) => ["part", "wall", "slab", "column", "run_segment", "opening"].includes(el.kind));
const planned = (m: ModelState) => visibleViewLevelElements(m, view(m, "plan")).map((el) => el.id as string);
/** What the live 3D view shows, on the host's page or, given their copy, on a guest's, which hasn't got the firm's trades. */
const shownIn = (host: ModelState, viewId: string, guest?: ModelState): string[] => {
  const of = guest ?? host;
  return withPackSet(guest ? PackSet.create([]) : PACKS, () => {
    const look = liveDisplayOf(of, null, view(of, viewId));
    return standing(of).filter((el) => look?.(el).visible ?? true).map((el) => el.id as string).sort();
  });
};
const named = (m: ModelState, entity: string): string => {
  const found = Object.values(m.elements).find((el) => {
    const type = el.kind === "part" ? m.elements[el.typeId] : undefined;
    return type?.kind === "part_type" && type.definition.source.kind === "ifc" && type.definition.source.entity === entity && !(el.id as string).startsWith("bar-");
  });
  if (!found) throw new Error(`the import has no ${entity}`);
  return found.id;
};

describe("Show only on the model's own objects", () => {
  it("changes nothing until it is set, or while it says all", () => {
    expect(shownIn(model, "walk")).toEqual(standing(model).map((el) => el.id).sort());
    expect(shownIn(only(model, "walk", "all"), "walk")).toEqual(shownIn(model, "walk"));
    expect(planned(only(model, "plan", "all"))).toEqual(planned(model));
  });

  it("keeps each object for every discipline it belongs to, and leaves out the rest", () => {
    const shows = (id: string) => [A, S, P, M, F].filter((d) => shownIn(only(model, "walk", d), "walk").includes(id));
    expect(shows("pipe-cold")).toEqual([P]);
    expect(shows("pipe-heat")).toEqual([M]);
    expect(shows("pipe-fire")).toEqual([F]);
    expect(shows("own-wall")).toEqual([A]);
    expect(shows(named(model, "IfcRailing"))).toEqual([A]);
    expect(shows(named(model, "IfcMember"))).toEqual([S]);
    // What nothing places is everyone's, so it never goes missing.
    expect(shows(named(model, "IfcBuildingElementProxy"))).toEqual([A, S, P, M, F]);
    expect(shownIn(only(model, "walk", P, F), "walk")).toEqual(expect.arrayContaining(["pipe-cold", "pipe-fire"]));
  });

  it("takes in the firm's own trades by name and under their parent", () => {
    expect(shownIn(only(model, "walk", BAR), "walk")).toEqual(expect.arrayContaining(["bar-tap", "bar-wall"]));
    expect(shownIn(only(model, "walk", BAR), "walk")).not.toContain("pipe-cold");
    expect(shownIn(only(model, "walk", P), "walk")).toContain("bar-wall");
  });

  it("leaves the same out of a plan, and shows there what the plan's discipline would leave out", () => {
    const seen = (m: ModelState) => planned(m).filter((id) => id.startsWith("pipe-") || id === "own-wall");
    const architects = run(model, { type: "set_view_properties", viewId: "plan", props: { discipline: A } });
    expect(seen(architects)).toEqual(["own-wall"]);
    expect(seen(only(architects, "plan", A, F)).sort()).toEqual(["own-wall", "pipe-fire"]);
    expect(seen(only(architects, "plan", P)).sort()).toEqual(["pipe-cold", "pipe-odd"]);
  });

  it("leaves levels, grids and notes alone, and something hidden by hand stays hidden", () => {
    const m = only(put(model, { id: "g", kind: "grid", name: "A", start: { x: 0, y: 0 }, end: { x: 0, y: 9000 }, partition: partition(A) }), "walk", F);
    for (const el of Object.values(m.elements).filter((one) => one.kind === "level" || one.kind === "grid" || one.kind === "view" || one.kind === "mep_system")) expect([el.id, elementLook(m, view(m, "walk"), el).visible]).toEqual([el.id, true]);
    const byHand = run(m, { type: "set_view_properties", viewId: "walk", props: { hiddenElementIds: ["pipe-fire"] } });
    expect(shownIn(byHand, "walk")).not.toContain("pipe-fire");
  });

  it("prints a tag on what it leaves out as one hidden by hand prints, in the tone its category has", () => {
    let m = run(model, { type: "create_view", viewId: "cut", name: "Cut", viewType: "section", crop: { min: { x: -1000, y: -1000 }, max: { x: 9000, y: 4000 } }, props: { scale: 50, discipline: S, categoryOverrides: { walls: { halftone: false } }, section: { start: { x: -1000, y: 12000 }, end: { x: 8000, y: 12000 }, direction: 1, depthMm: 3000 } } });
    m = run(m, { type: "add_drawing_item", itemId: "tag", ownerId: "cut", shape: "tag", points: [{ x: 3000, y: 1500 }], tag: { elementId: "own-wall", template: "mark", leader: false } });
    const tag = (of: ModelState) => buildViewScene(of, "cut").scene.primitives.filter((prim) => prim.kind === "text" && prim.anchor === "middle"); // The levels are named at their ends.
    const byHand = tag(run(m, { type: "set_view_properties", viewId: "cut", props: { hiddenElementIds: ["own-wall"] } }));
    expect(byHand).toHaveLength(1);
    expect(tag(only(m, "cut", P))).toEqual(byHand);
  });

  it("follows an edit to the system a pipe is in, or to the type of a part, though the object itself is the same record", () => {
    const m = only(model, "walk", F);
    const moved = put(m, { ...m.elements["cold" as BimElement["id"]], systemKind: "fire_protection_wet" });
    expect([shownIn(m, "walk").includes("pipe-cold"), shownIn(moved, "walk").includes("pipe-cold")]).toEqual([false, true]);
    const railing = m.elements[named(m, "IfcRailing") as BimElement["id"]] as PartInstance;
    const type = m.elements[railing.typeId] as PartTypeElement;
    const nobodys = put(m, { ...type, definition: { ...type.definition, source: { kind: "ifc", entity: "IfcBuildingElementProxy", typeName: "x" } } });
    expect([shownIn(m, "walk").includes(railing.id), shownIn(nobodys, "walk").includes(railing.id)]).toEqual([false, true]);
  });

  it("follows a system swapped for another, a class set by hand, and a firm's own class library", () => {
    const m = only(model, "walk", F, S), has = (of: ModelState, id: string) => shownIn(of, "walk").includes(id);
    const swapped = put(m, { ...m.elements["pipe-cold" as BimElement["id"]], systemId: "fire" });
    expect([has(m, "pipe-cold"), has(swapped, "pipe-cold")]).toEqual([false, true]);
    // Classes the structure's: one set by hand, then one a firm's library gives to walls drawn before it was loaded.
    const classed = put(m, { ...m.elements["own-wall" as BimElement["id"]], classId: "firm.bracing" });
    const firm = withPackSet(PACKS, () => buildCategoryRegistry({ classes: activeCategoryRegistry().classes.extend()
      .addClass({ id: "firm.bracing", label: "Bracing", discipline: S, parent: "arch.wall", recognize: { elementKinds: ["wall"], where: [{ path: "wallType", op: "contains", value: "Brace" }] }, ifc: { entity: "IfcMember", predefinedType: "BRACE" }, source: "library:bracing@1" }).build() }));
    expect([has(m, "own-wall"), has(classed, "own-wall")]).toEqual([false, false]);
    expect(withCategoryRegistry(firm, () => [has(m, "own-wall"), has(classed, "own-wall")])).toEqual([false, true]);
    expect(has(classed, "own-wall")).toBe(false);
  });
});

/** Leaves out what nothing says whose it is, too. */
/** The count, however many stops it makes on the way. */
  const counted = ({ elements }: Pick<ModelState, "elements">): number => {
    const counting = unidentifiedCount(elements);
    for (;;) {
      const step = counting.next();
      if (step.done) return step.value;
    }
  };
  const strict = (m: ModelState, viewId: string, ...showOnlyDisciplines: string[]) => run(m, { type: "set_view_properties", viewId, props: { showOnlyDisciplines, showOnlyUnidentified: false } });

describe("with objects of no known discipline hidden", () => {
  const thing = named(model, "IfcBuildingElementProxy");
  const change = (m: ModelState, id: string, fields: object) => put(m, { ...m.elements[id as BimElement["id"]], ...fields });

  it("leaves out exactly those, and nothing without a Show only", () => {
    for (const d of [A, P, S]) expect(shownIn(strict(model, "walk", d), "walk")).toEqual(shownIn(only(model, "walk", d), "walk").filter((id) => id !== thing));
    for (const m of [strict(model, "walk"), strict(model, "walk", "all"), run(model, { type: "set_view_properties", viewId: "walk", props: { showOnlyUnidentified: false } })]) expect(shownIn(m, "walk")).toEqual(shownIn(model, "walk"));
    expect(planned(only(model, "plan", A))).toContain(thing);
    expect(planned(strict(model, "plan", A))).not.toContain(thing);
  });

  it("keeps a floor, a pipe in a system nobody knows, and every level, grid and note", () => {
    const slab = String(standing(model).find((el) => el.kind === "slab")?.id), m = strict(put(model, { id: "g", kind: "grid", name: "A", start: { x: 0, y: 0 }, end: { x: 0, y: 9000 }, partition: partition("general") }), "walk", S, P);
    expect(shownIn(m, "walk")).toEqual(expect.arrayContaining([slab, "pipe-odd"]));
    for (const el of Object.values(m.elements).filter((one) => ["level", "grid", "view", "mep_system"].includes(one.kind))) expect([el.id, elementLook(m, view(m, "walk"), el).visible]).toEqual([el.id, true]);
    expect(counted(m)).toBe(1);
  });

  it("goes by the discipline or the class somebody gives such an object", () => {
    const shows = (m: ModelState) => [A, S, P, M].filter((d) => shownIn(strict(m, "walk", d), "walk").includes(thing));
    expect(shows(model)).toEqual([]);
    expect(shows(change(model, thing, { partition: partition(P) }))).toEqual([P]);
    expect(shows(change(model, thing, { classId: "arch.wall" }))).toEqual([A]);
    expect(counted(change(model, thing, { partition: partition(P) }))).toBe(0);
    // One drawn here and filed under no discipline is such an object as well.
    expect(shows(change(model, "own-wall", { partition: partition("general") }))).toEqual([]);
    expect(counted(change(model, "own-wall", { partition: partition("general") }))).toBe(2);
  });

  it("stops every few hundred while it counts, and loses none", () => {
    const wall = change(model, "own-wall", { partition: partition("general") }).elements["own-wall" as BimElement["id"]] as BimElement;
    const elements = Object.fromEntries(Array.from({ length: 1001 }, (_, i) => [`w${i}`, { ...wall, id: `w${i}` }])) as unknown as ModelState["elements"];
    expect([...unidentifiedCount(elements)]).toHaveLength(2);
    expect(counted({ elements })).toBe(1001);
  });

  it("counts every one it would hide", () => {
    expect(Object.values(model.elements).filter((el) => isUnidentified(model.elements, el)).map((el) => el.id)).toEqual([thing]);
  });

  it("does the same to a linked file, whose grids, notes, openings and room edges are nobody's to leave out", () => {
    const left = (ifcClass: string) => linkedLeftOutByShowOnly({ showOnlyDisciplines: [P], showOnlyUnidentified: false }, { ifcClass });
    for (const ifcClass of ["IFCBUILDINGELEMENTPROXY", "IFCMECHANICALFASTENER", "IFCGIZMO"]) expect([ifcClass, left(ifcClass), linkedUnidentified({ ifcClass })]).toEqual([ifcClass, true, true]);
    for (const ifcClass of ["IFCGRID", "IFCANNOTATION", "IFCOPENINGELEMENT", "IFCVIRTUALELEMENT"]) expect([ifcClass, left(ifcClass), linkedUnidentified({ ifcClass })]).toEqual([ifcClass, false, false]);
    expect([left("IFCWALL"), linkedUnidentified({ ifcClass: "IFCWALL" }), linkedUnidentified({ ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Gizmo 1" }] })]).toEqual([true, false, false]);
  });

  it("has a reason of its own, and says how to show them", () => {
    const report = withPackSet(PACKS, () => explainPlanVisibility(strict(model, "plan", P), "plan"));
    expect(report?.elements.find((el) => el.id === thing)?.reason).toBe("it has no clear discipline, and this view hides those");
    expect(report?.elements.find((el) => el.id === "own-wall")?.reason).toBe("its discipline isn't one this view shows only");
    expect(report?.findings.find((f) => f.message === "This plan leaves out 1 element with no clear discipline.")?.fix).toMatch(/showOnlyUnidentified to true/);
  });

  it("lists no sheet for one, and marks no change to it", () => {
    const sheeted = run(run(model, { type: "create_sheet", sheetId: "sheet", number: "P-1", name: "Pipes" }), { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "plan", center: { x: 300, y: 300 } });
    const seen = (m: ModelState) => withPackSet(PACKS, () => {
      const el = m.elements[thing as BimElement["id"]] as PartInstance, moved = change(m, thing, { version: el.version + 1, position: { ...el.position, x: el.position.x + 500 } });
      return [sheetsShowingElements(m, [thing]).length, findImpactedSheets(m, moved, undefined, { verifyWithSceneDiff: false }).flatMap((s) => s.highlights.map((h) => h.elementId as string)).includes(thing)];
    });
    expect([seen(only(sheeted, "plan", P)), seen(strict(sheeted, "plan", P))]).toEqual([[1, true], [0, false]]);
  });

  it("is so for a guest, who isn't sent them, and follows the host's click", () => {
    const shown = only(model, "walk", P), hidden = strict(model, "walk", P), first = playCopy(shown, "walk");
    expect(shownIn(shown, "walk", first.model)).toContain(thing);
    const next = updatePlayCopy(first, hidden, ["walk"]);
    if (!next) throw new Error("a fresh copy was asked for");
    for (const guest of [next.copy.model, playCopy(hidden, "walk").model]) {
      expect(shownIn(hidden, "walk", guest)).toEqual(shownIn(hidden, "walk"));
      expect(guest.elements[thing as BimElement["id"]]).toBeUndefined();
    }
    const back = updatePlayCopy(next.copy, shown, ["walk"]);
    expect(back && shownIn(shown, "walk", back.copy.model)).toEqual(shownIn(shown, "walk"));
  });
});

describe("what else follows a view's Show only", () => {
  const onSheet = (m: ModelState) => run(run(m, { type: "create_sheet", sheetId: "sheet", number: "P-1", name: "Pipes" }), { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "plan", center: { x: 300, y: 300 } });
  const architects = run(onSheet(model), { type: "set_view_properties", viewId: "plan", props: { discipline: A } });
  const inPacks = <T>(fn: () => T): T => withPackSet(PACKS, fn);

  it("says why a plan leaves something out, and what to change", () => {
    const report = inPacks(() => explainPlanVisibility(only(architects, "plan", P), "plan"));
    const reason = (id: string) => report?.elements.find((el) => el.id === id)?.reason;
    expect([reason("pipe-cold"), reason("own-wall"), reason("pipe-heat")]).toEqual(["drawn", "its discipline isn't one this view shows only", "its discipline isn't one this view shows only"]);
    const finding = report?.findings.find((f) => f.code === "show_only_left_out");
    expect(finding?.message).toMatch(/^This plan shows only Plumbing, and leaves out \d+ elements of other disciplines\.$/);
    expect(inPacks(() => explainPlanVisibility(architects, "plan"))?.findings.map((f) => f.code)).not.toContain("show_only_left_out");
  });

  const countOf = (m: ModelState) => Number(inPacks(() => explainPlanVisibility(m, "plan"))?.findings.find((f) => f.code === "show_only_left_out" && f.message.includes("other disciplines"))?.message.match(/leaves out (\d+)/)?.[1] ?? 0);

  it("counts only what it alone leaves out: naming the other disciplines brings back exactly that many", () => {
    const set = (m: ModelState, props: object) => run(m, { type: "set_view_properties", viewId: "plan", props });
    const gained = (m: ModelState) => planned(only(m, "plan", P, A, S, M, F)).length - planned(m).length;
    const pipes = only(architects, "plan", P), noWalls = set(pipes, { hiddenCategories: ["walls"] }), low = set(pipes, { viewBottomMm: 0, cutHeightMm: 400, viewTopMm: 500 });
    const templated = run(run(architects, { type: "create_view_template", viewTemplateId: "t", name: "Pipes", locks: ["discipline"], props: { showOnlyDisciplines: [P] } }), { type: "set_view_properties", viewId: "plan", props: { viewTemplateId: "t" } });
    expect(gained(pipes)).toBeGreaterThan(0);
    for (const m of [pipes, noWalls, low]) expect(countOf(m)).toBe(gained(m));
    expect(countOf(noWalls)).toBeLessThan(countOf(pipes));
    expect(countOf(low)).toBeLessThan(countOf(pipes));
    expect(planned(templated)).not.toContain("own-wall");
    expect(countOf(templated)).toBeGreaterThan(0);
  });

  describe("on a plan with equipment below its bottom", () => {
    const levelId = Object.values(model.elements).find((el) => el.kind === "level" && el.name === "Level 1")?.id;
    const cube = { familyName: "Made-up pump", typeName: "600 cube", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [{ kind: "box", center: [0, 0, 300], size: [600, 600, 600] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" } };
    const pump = (m: ModelState, id: string, discipline: string, x: number) => {
      const placed = run(m, { type: "place_part", partId: id, typeId: "cube", partType: cube, levelId, position: { x, y: 18000 }, offsetMm: -2000, mark: id.toUpperCase() });
      return put(placed, { ...placed.elements[id as BimElement["id"]], partition: partition(discipline) });
    };
    const plan = (m: ModelState, props: object) => run(m, { type: "set_view_properties", viewId: "plan", props: { viewBottomMm: -300, ...props } });
    const withPipePump = pump(model, "pump-p", P, 1000), both = pump(withPipePump, "pump-m", M, 3000);
    const below = (m: ModelState) => inPacks(() => explainPlanVisibility(m, "plan"))?.findings.find((f) => f.code === "equipment_below_bottom")?.message;

    it("offers to show only what the setting would bring back", () => {
      expect(below(plan(both, {}))).toMatch(/^2 pieces of equipment .*PUMP-/);
      expect(below(plan(both, { showOnlyDisciplines: [P] }))).toMatch(/^1 piece of equipment .*PUMP-P/);
      expect(below(plan(both, { showOnlyDisciplines: [P] }))).not.toContain("PUMP-M");
      expect(below(plan(both, { showOnlyDisciplines: [S] }))).toBeUndefined();
    });

    it("counts a left-out one only once nothing else hides it", () => {
      const count = (m: ModelState, equipmentBelowBottom: boolean) => countOf(plan(m, { showOnlyDisciplines: [P], equipmentBelowBottom }));
      expect(count(both, false)).toBe(count(withPipePump, false));
      expect(count(both, true)).toBe(count(withPipePump, true) + 1);
    });

    it("shows the kept discipline's and not the left-out one's", () => {
      const pumps = (props: object) => planned(plan(both, props)).filter((id) => id.startsWith("pump-")).sort();
      expect(pumps({ showOnlyDisciplines: [P] })).toEqual([]);
      expect(pumps({ equipmentBelowBottom: true })).toEqual(["pump-m", "pump-p"]);
      expect(pumps({ equipmentBelowBottom: true, showOnlyDisciplines: [P] })).toEqual(["pump-p"]);
    });
  });

  it("lists a sheet for what its view shows, whatever the view's own discipline, and not for what it leaves out", () => {
    const listed = (m: ModelState, id: string) => inPacks(() => sheetsShowingElements(m, [id])).length > 0;
    const brace = named(model, "IfcMember");
    const seen = (m: ModelState) => ["own-wall", "pipe-cold", "pipe-heat", brace].filter((id) => listed(m, id));
    expect(seen(architects)).toEqual(["own-wall"]);
    expect(seen(only(architects, "plan", P))).toEqual(["pipe-cold"]);
    expect(seen(only(architects, "plan", A, S))).toEqual(["own-wall", brace]);
  });

  it("gives a bid package the same sheets, read outside the model's scope", () => {
    const system = "firm:csi_2018", ids = ["bar-wall", "own-wall", "pipe-cold"];
    const coded = put(architects, ...ids.map((id) => ({ ...architects.elements[id as BimElement["id"]], classification: [{ system, code: "22 11 16" }] })));
    const read = (m: ModelState) => {
      const scope = bidPackageScope(m, { id: "BP-22", label: "Pipes", system, codes: ["22"] });
      expect(scope.package.elementIds).toEqual(ids);
      const same = sheetsShowingElements(m, ids).map((sheet) => ({ ...sheet, matchedElementIds: [...sheet.matchedElementIds].sort() }));
      expect(scope.sheets).toEqual(same);
      return [scope.sheets.map((sheet) => [sheet.sheetNumber, sheet.matchedElementIds]), scope.unshownElementIds];
    };
    expect(read(coded)).toEqual([[["P-1", ["own-wall"]]], ["bar-wall", "pipe-cold"]]);
    // The firm's own trade is part of plumbing, which only the model's packs say.
    expect(read(only(coded, "plan", P))).toEqual([[["P-1", ["bar-wall", "pipe-cold"]]], ["own-wall"]]);
  });

  it("draws a plan and a section as if what it leaves out weren't there", () => {
    const cut = run(model, { type: "create_view", viewId: "cut", name: "Section", viewType: "section", crop: { min: { x: -5000, y: -500 }, max: { x: 25000, y: 7000 } }, props: { scale: 100, section: { start: { x: 3000, y: -3000 }, end: { x: 3000, y: 20000 }, direction: 1, depthMm: 12000 } } });
    const drawn = (m: ModelState, id: string) => inPacks(() => buildViewScene(m, id).scene.primitives);
    for (const id of ["plan", "cut"]) for (const discipline of [A, P, F]) {
      const m = only(cut, id, discipline);
      const gone = standing(m).filter((el) => !inPacks(() => elementLook(m, view(m, id), el).visible)).map((el) => el.id);
      const without = { ...cut, elements: Object.fromEntries(Object.entries(cut.elements).filter(([key]) => !gone.includes(key as BimElement["id"]))) } as ModelState;
      expect([id, discipline, gone.length > 0, drawn(m, id).length < drawn(cut, id).length]).toEqual([id, discipline, true, true]);
      expect(drawn(m, id)).toEqual(drawn(without, id));
    }
  });

  it("marks a change only where its view shows it", () => {
    const marked = (m: ModelState, id: string) => {
      const el = m.elements[id as BimElement["id"]] as Extract<BimElement, { kind: "wall" | "run_segment" }>;
      const next = put(m, { ...el, version: el.version + 1, end: { ...el.end, x: el.end.x + 500 } });
      return inPacks(() => findImpactedSheets(m, next, undefined, { verifyWithSceneDiff: false })).flatMap((s) => s.highlights.map((h) => h.elementId as string)).includes(id);
    };
    const marks = (m: ModelState) => ["own-wall", "pipe-cold", "pipe-heat"].filter((id) => marked(m, id));
    expect(marks(architects)).toEqual(["own-wall"]);
    expect(marks(only(architects, "plan", P))).toEqual(["pipe-cold"]);
  });
});

describe("with an installed-status filter on the same view", () => {
  const DAY = "2027-01-20", VIEWS = ["plan", "cut", "walk"] as const;
  type Status = NonNullable<ViewElement["props"]>["installStatusFilter"];
  /** The view's status filter, on the day. */
  const by = (m: ModelState, viewId: string, filter: Partial<NonNullable<Status>> = {}) => run(m, { type: "set_view_properties", viewId, props: { installStatusFilter: { on: DAY, ...filter } } });
  // A wall stands over the cold water pipe, so its body hides some of it.
  let start = run(model, { type: "create_element", elementId: "over", kind: "wall", levelId: Object.values(model.elements).find((el) => el.kind === "level" && el.name === "Level 1")?.id, placement: { kind: "line", start: { x: 3000, y: 5000 }, end: { x: 3000, y: 6900 } } });
  start = run(start, { type: "create_view", viewId: "cut", name: "Section", viewType: "section", crop: { min: { x: -5000, y: -500 }, max: { x: 25000, y: 7000 } }, props: { scale: 100, section: { start: { x: 1500, y: -3000 }, end: { x: 1500, y: 20000 }, direction: 1, depthMm: 12000 } } });
  start = put(start, ...["over", "own-wall", "bar-wall", "pipe-cold", "pipe-heat"].map((id) => ({ ...start.elements[id as BimElement["id"]], installStatus: { installed: { on: "2027-01-10" } } })));
  // No line codes: a plan keeps those clear of every wall, hidden ones too.
  start = run(start, { type: "set_view_properties", viewId: "plan", props: { showLineCodes: false } });
  const drawn = (m: ModelState, viewId: string, linked3d: LinkedSurfaceSource[] = []) => withPackSet(PACKS, () => buildViewScene(m, viewId, [], { traceSources: true, linked3d }).scene.primitives);
  const linesOf = (m: ModelState, viewId: string, id: string) => drawn(m, viewId).filter((prim) => prim.source?.elementId === id);

  it("draws no line and no hatch of what Show only leaves out, which hides nothing either", () => {
    for (const viewId of VIEWS) {
      const all = by(start, viewId), m = only(all, viewId, P);
      expect([viewId, linesOf(all, viewId, "own-wall").length > linesOf(by(start, viewId, { hatch: false }), viewId, "own-wall").length]).toEqual([viewId, true]);
      const gone = standing(m).filter((el) => !withPackSet(PACKS, () => elementLook(m, view(m, viewId), el).visible)).map((el) => el.id as string);
      expect(gone).toEqual(expect.arrayContaining(["over", "own-wall", "pipe-heat"]));
      const without = { ...all, elements: Object.fromEntries(Object.entries(all.elements).filter(([id]) => !gone.includes(id))) } as ModelState;
      expect(drawn(m, viewId)).toEqual(drawn(without, viewId));
      expect(linesOf(m, viewId, "pipe-cold").length).toBeGreaterThan(0);
      // The wall over the pipe did hide some of it.
      if (viewId === "plan") expect(linesOf(m, viewId, "pipe-cold")).not.toEqual(linesOf(all, viewId, "pipe-cold"));
    }
  });

  it("goes by the status of what Show only brings in, on the drawing, its sheet and in the reasons", () => {
    const architects = run(start, { type: "set_view_properties", viewId: "plan", props: { discipline: A, categoryOverrides: { pipe: { halftone: false } } } });
    const sheeted = run(run(architects, { type: "create_sheet", sheetId: "sheet", number: "P-1", name: "Pipes" }), { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "plan", center: { x: 300, y: 300 } });
    const said = (installed: "show" | "halftone" | "hide", hatch = true) => {
      const m = by(only(sheeted, "plan", P), "plan", { display: { installed }, hatch }), lines = linesOf(m, "plan", "pipe-cold");
      const reasons = withPackSet(PACKS, () => explainPlanVisibility(m, "plan"))?.elements, listed = (id: string) => sheetsShowingElements(m, [id]).length > 0;
      for (const id of ["pipe-cold", "pipe-odd", "bar-wall", "own-wall", "pipe-heat"]) {
        const shows = linesOf(m, "plan", id).length > 0;
        expect([installed, id, listed(id), reasons?.find((el) => el.id === id)?.drawn ?? false]).toEqual([installed, id, shows, shows]);
      }
      return { count: lines.length, tones: [...new Set(lines.map((prim) => ("tone" in prim ? prim.tone : undefined) ?? "ink"))] };
    };
    expect(said("hide")).toEqual({ count: 0, tones: [] });
    expect(said("halftone").tones).toEqual(["halftone"]);
    expect(said("show").tones).toEqual(["ink"]);
    expect(said("show").count).toBeGreaterThan(said("show", false).count);
  });

  it("leaves a linked file to Show only, though the filter hides everything with no status", () => {
    const linked = (...classes: string[]): LinkedSurfaceSource[] => [{ modelId: "link", label: "Link", discipline: A, elements: classes.map((ifcClass, i) => ({ globalId: ifcClass, name: ifcClass, ifcClass, kind: "other", box: [i * 3000, -6000, 0, i * 3000 + 1000, -5000, 1500] })) }];
    const both = linked("IFCWALL", "IFCSANITARYTERMINAL"), hides = by(start, "walk", { other: "hide" }), m = only(hides, "walk", P);
    // In live 3D, where the filter colours by status, too.
    const ids = standing(m).map((el) => el.id as string).sort(), viewer = Object.create(ModelViewer3D.prototype) as { resolveDisplay(m: ModelState, fades: Set<string>): unknown; tintSolidsOf(id: string): readonly unknown[] };
    Object.assign(viewer, { categoryView: view(m, "walk"), displayContext: displayContextOf(view(m, "walk")), worn: null, mode: "3d", leftPlan: false, hiddenGroups: new Set(), solidsById: new Map(ids.map((id) => [id, [{}]])) });
    viewer.resolveDisplay(m, new Set());
    expect(ids.filter((id) => viewer.tintSolidsOf(id).length > 0)).toEqual(["bar-wall", "pipe-cold"]);
    expect(drawn(hides, "walk", both)).not.toEqual(drawn(hides, "walk", both.map((one) => ({ ...one, elements: one.elements.slice(1) }))));
    expect(drawn(m, "walk", both)).toEqual(drawn(m, "walk", both.map((one) => ({ ...one, elements: one.elements.slice(1) }))));
    expect(drawn(m, "walk", both)).not.toEqual(drawn(m, "walk"));
  });
});

describe("the ground", () => {
  it("stays out of live 3D and of a still of the saved view once Show only leaves it out", () => {
    const level = Object.values(model.elements).find((el) => el.kind === "level" && el.name === "Level 1")?.id;
    const m = run(model, { type: "civil.build_grading_surface", id: "ground", name: "Ground", role: "existing", levelId: level, featureLineIds: [], spotPoints: [[0, 0], [9000, 0], [9000, 9000], [0, 9000]].map(([xMm, yMm]) => ({ xMm, yMm, elevationMm: 100 })) });
    // Drawn as the page draws it, which turns the ground on or off last, by the view's own terrain setting.
    const live = (of: ModelState) => {
      const viewer = Object.create(ModelViewer3D.prototype) as ModelViewer3D, noop = () => undefined, material = new THREE.MeshStandardMaterial(), found = new Map<string, unknown[]>();
      Object.assign(viewer, {
        categoryView: view(of, "walk"), displayContext: null, worn: null, mode: "3d", leftPlan: false, options: {}, nativeRoot: new THREE.Group(), selectedRoot: new THREE.Group(), groupRoot: new THREE.Group(), travelGhostRoot: new THREE.Group(),
        nativeEntries: [], nativeEntriesByElement: found, piecesByElement: new Map(), keptDraws: new KeptDraws(), solidsById: new Map(), materials: new Map(), material: () => material, toneMaterial: () => material, palette: new ViewerPalette(), referencePickRoot: new THREE.Group(),
        elevations: DEFAULT_ELEVATIONS, hiddenGroups: new Set(), hiddenElements: new Set(), references: new Map(), fragments: { update: noop }, markPlanFootprintsStale: noop, drawHighlight: noop, drawPlanSymbols: noop, drawCadUnderlays: noop, invalidateShadows: noop, refreshOrbitFallback: noop,
      });
      viewer.setAuthored(of);
      return ["ground", "pipe-cold"].filter((id) => found.get(id)?.length);
    };
    const still = (of: ModelState) => { const { nodes } = extractExportScene(of, { kind: "view", viewId: view(of, "walk").id }); return ["ground", "pipe-cold"].filter((id) => nodes.some((node) => node.id === id)); };
    for (const [of, drawn] of [[m, ["ground", "pipe-cold"]], [only(m, "walk", P), ["pipe-cold"]], [only(m, "walk", "civil"), ["ground"]]] as const) expect([live(of), still(of)]).toEqual([drawn, drawn]);
  });
});

describe("a reader outside the model's scope", () => {
  // Railings are the firm's by its own rule: only its set says so.
  const RAILS = "firm:rails", packs = PackSet.create([], { firm: [contribute(DISCIPLINE_POINT, [{ id: RAILS, label: "Rails", display: { colour: "#112233" }, importedClasses: [{ entity: "IfcRailing" }] }])] });
  const railed = (viewId: string): ModelState => withPackSet(packs, () => only({ ...model, modelId: "rails" }, viewId, RAILS));
  beforeAll(() => bindModelPacks("rails", packs));
  afterAll(() => unbindModelPacks("rails"));
  const railing = named(model, "IfcRailing"), wall = "own-wall";

  it("picks in a plan what the plan draws", () => {
    const m = railed("plan"), index = buildViewPickIndex(m, view(m, "plan"));
    expect([index.footprints.has(railing), index.footprints.has(wall)]).toEqual([true, false]);
    // What the drawing canvas, the tag tool and an export list.
    const listed = visibleViewLevelElements(m, view(m, "plan")).map((el) => el.id as string);
    expect([listed.includes(railing), listed.includes(wall), visiblePlanParts(m, view(m, "plan")).has(railing)]).toEqual([true, false, true]);
  });

  it("says the same of a plan, a sheet and a change", () => {
    const m = railed("plan");
    const reasons = explainPlanVisibility(m, "plan")?.elements;
    expect([reasons?.find((el) => el.id === railing)?.reason, reasons?.find((el) => el.id === wall)?.reason]).toEqual(["drawn", "its discipline isn't one this view shows only"]);
    const listed = run(run(m, { type: "create_sheet", sheetId: "sheet", number: "P-1", name: "Rails" }), { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "plan", center: { x: 300, y: 300 } });
    expect([sheetsShowingElements(listed, [railing]).length, sheetsShowingElements(listed, [wall]).length]).toEqual([1, 0]);
    const rail = listed.elements[railing as BimElement["id"]] as PartInstance, own = listed.elements[wall as BimElement["id"]] as Extract<BimElement, { kind: "wall" }>;
    const moved = put(listed, { ...rail, version: rail.version + 1, position: { ...rail.position, x: rail.position.x + 500 } }, { ...own, version: own.version + 1, end: { ...own.end, x: own.end.x + 500 } });
    const marked = findImpactedSheets(listed, moved, undefined, { verifyWithSceneDiff: false }).flatMap((sheet) => sheet.highlights.map((h) => h.elementId as string));
    expect([...new Set(marked)]).toEqual([railing]);
  });

  it("hides in live 3D what a print leaves out", () => {
    const m = railed("walk"), viewer = Object.create(ModelViewer3D.prototype) as { resolveDisplay(m: ModelState, fades: Set<string>): unknown; hiddenElements: ReadonlySet<string> };
    Object.assign(viewer, { categoryView: view(m, "walk"), displayContext: null, worn: null, mode: "3d", leftPlan: false, solidsById: new Map([[railing, []], [wall, []]]) });
    viewer.resolveDisplay(m, new Set());
    expect([...viewer.hiddenElements]).toEqual([wall]);
  });
});

describe("part of a discipline (fire alarm and sprinklers, of fire protection)", () => {
  const ALARM = "fire_alarm", SPRINKLER = "fire_sprinkler";
  const type = (entity: string) => ({ id: "t-fire", kind: "part_type", definition: { familyName: "x", typeName: "x", category: "generic", connectors: [], typeParams: [], instanceParams: [], geometry: [], symbol: [], tagFields: [], typeValues: {}, source: entity ? { kind: "ifc", entity, typeName: "x" } : { kind: "script" } } });
  const device = (entity: string, filed: string) => put(model, type(entity), { id: "device", kind: "part", typeId: "t-fire", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 0, rotationDeg: 0, values: {}, partition: partition(filed) });
  const shows = (m: ModelState, id: string) => [ALARM, SPRINKLER, F, P].filter((d) => shownIn(only(m, "walk", d), "walk").includes(id));

  it("shows what a file only says is fire protection for any part of it", () => {
    for (const entity of ["IfcAlarm", "IfcFireSuppressionTerminal"]) expect([entity, shows(device(entity, F), "device")]).toEqual([entity, expect.arrayContaining([ALARM, SPRINKLER, F])]);
    const main = put(model, { ...model.elements["pipe-fire" as BimElement["id"]], provenance: { ifcGlobalId: "g", source: "s" } });
    expect(shows(main, "pipe-fire")).toEqual([ALARM, SPRINKLER, F]);
  });

  it("goes by where somebody filed one of ours", () => {
    expect(shows(device("", F), "device")).toEqual([F]);
    expect(shows(device("", SPRINKLER), "device")).toEqual([SPRINKLER, F]);
    expect(shows(model, "pipe-fire")).toEqual([F]);
  });

  it("believes somebody who filed an imported one more closely", () => {
    expect(shows(device("IfcFireSuppressionTerminal", SPRINKLER), "device")).toEqual([SPRINKLER, F]);
  });

  it("shows a linked one for any part too", () => {
    const linked = (d: string, el: Parameters<typeof linkedLeftOutByShowOnly>[1]) => !linkedLeftOutByShowOnly({ showOnlyDisciplines: [d] }, el);
    const terminal = { ifcClass: "IFCFIRESUPPRESSIONTERMINAL" }, main = { ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Fire Protection Wet 1" }] };
    for (const el of [terminal, main]) expect([ALARM, SPRINKLER, F, P].filter((d) => linked(d, el))).toEqual([ALARM, SPRINKLER, F]);
    expect([ALARM, P].filter((d) => linked(d, { ifcClass: "IFCGIZMO" }))).toEqual([ALARM, P]);
    expect(linkedLeftOutByShowOnly({}, main)).toBe(false);
  });
});

describe("someone who came in by a guest link", () => {
  const CHOICES = [[A], [S], [P], [M], [F], [BAR], [P, F], [A, S]];

  it.each(CHOICES.map((list) => [list.join(" and "), list] as const))("sees exactly what the host sees with only %s shown, and isn't sent the rest", (_name, list) => {
    const host = only(model, "walk", ...list);
    const guest = playCopy(host, "walk").model;
    const seen = shownIn(host, "walk");
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.length).toBeLessThan(standing(host).length);
    expect(shownIn(host, "walk", guest)).toEqual(seen);
    expect(standing(guest).map((el) => el.id).sort()).toEqual(seen);
  });

  it("sees an imported part for each discipline its class says, though it is filed under one", () => {
    // A guest's copy says nothing of the file's class, so asked there the part is only its stored discipline's.
    const railing = model.elements[named(model, "IfcRailing") as BimElement["id"]], type = railing?.kind === "part" ? model.elements[railing.typeId] : undefined;
    if (railing?.kind !== "part" || type?.kind !== "part_type") throw new Error("no generic part came in");
    const filed = [["boiler", "IfcBoiler", P, 18000], ["slab-part", "IfcSlab", A, 20000], ["tank", "IfcTank", "general", 22000]] as const;
    const with2 = put(model, ...filed.flatMap(([id, entity, stored, y]) => [
      { ...type, id: `type-${id}`, definition: { ...type.definition, source: { kind: "ifc", entity, typeName: id } } },
      { ...railing, id, typeId: `type-${id}`, position: { x: 1000, y }, partition: partition(stored) },
    ]));
    for (const [trade, expected] of [[M, ["boiler", "tank"]], [P, ["boiler", "tank"]], [S, ["slab-part"]], [A, ["slab-part"]], [F, ["tank"]]] as const) {
      // The second view asks for something else, so the copy holds every part and each view has to leave one out itself.
      const start = view(with2, "walk"), both = put(with2, { ...start, id: "game", name: "Game", props: { ...start.props, walkGame: GAME } });
      const host = only(only(both, "walk", trade), "game", M, S), guest = playCopy(host, "walk").model;
      const seen = (viewId: string, copy?: ModelState) => shownIn(host, viewId, copy).filter((id) => filed.some(([name]) => name === id));
      expect([trade, seen("walk"), seen("walk", guest)]).toEqual([trade, expected, expected]);
      expect(seen("game", guest)).toEqual(["boiler", "slab-part", "tank"]);
    }
  });

  it("isn't told which trades are shown, or whose a thing is", () => {
    const guest = playCopy(only(model, "walk", BAR), "walk").model;
    expect(JSON.stringify(view(guest, "walk"))).not.toContain("behind_the_bar");
    expect(view(guest, "walk").props?.showOnlyDisciplines).toEqual(["guest:walk"]);
  });

  it.each([["text", "guest:walk SECRET"], ["a number", 7], ["a list", ["guest:walk", "SECRET"]]])("is never sent what a stored record says of itself, and still draws: %s", (_what, leftOutOf) => {
    const host = put(only(model, "walk", P), { ...model.elements["pipe-cold" as BimElement["id"]], leftOutOf });
    const guest = playCopy(host, "walk").model;
    expect(JSON.stringify(guest)).not.toContain("SECRET");
    expect(shownIn(host, "walk", guest)).toEqual(shownIn(host, "walk"));
    expect(shownIn(host, "walk")).toContain("pipe-cold");
    const damaged = put(guest, { ...guest.elements["pipe-cold" as BimElement["id"]], leftOutOf: Array.isArray(leftOutOf) ? 7 : leftOutOf });
    expect(shownIn(host, "walk", damaged)).toContain("pipe-cold");
  });

  /** A second shared view with a game: its things are sent too, so the first has to leave them out on the guest's side. */
  const withGame = (first: readonly string[], second: readonly string[]): ModelState => {
    const start = view(model, "walk");
    const both = put(model, { ...start, id: "game", name: "Game", props: { ...start.props, walkGame: GAME } });
    return only(only(both, "walk", ...first), "game", ...second);
  };
  const GAME = { version: 1, title: "Find the way out", bindings: { places: { door: { x: 1000, y: 1000, z: 0 } } }, roles: [{ id: "lost", name: "Lost", start: "door" }] };

  it("sees each of several shared views as the host does, though they share one copy", () => {
    const host = withGame([P], [A, F]);
    const guest = playCopy(host, "walk").model;
    expect(guest.elements["pipe-fire" as BimElement["id"]]).toBeDefined();
    for (const id of ["walk", "game"]) expect([id, shownIn(host, id, guest)]).toEqual([id, shownIn(host, id)]);
    expect(standing(guest).map((el) => el.id as string)).not.toContain("pipe-heat");
  });

  it("keeps each game's visibility separate when a view id looks like two joined ids", () => {
    const id = "walk,guest:game", first = withGame([A], [A]), game = view(first, "game");
    const before = only(put(first, { ...game, id, name: "Other game" }), id, P);
    const guest = playCopy(before, "walk");
    expect(shownIn(before, id, guest.model)).toContain("pipe-cold");
    const after = only(only(only(before, "walk", P), "game", P), id, A);
    const changed = updatePlayCopy(guest, after, ["walk", "game", id]);
    if (!changed) throw new Error("expected an incremental change");
    for (const shared of ["walk", "game", id]) expect(shownIn(after, shared, changed.copy.model)).toEqual(shownIn(after, shared));
    expect(shownIn(after, id, changed.copy.model)).not.toContain("pipe-cold");
  });

  it("goes on seeing the same while the host changes what is shown, a system or a type", () => {
    let host = withGame([P], [A, F]);
    let guest = playCopy(host, "walk");
    const railing = model.elements[named(model, "IfcRailing") as BimElement["id"]] as PartInstance;
    const type = model.elements[railing.typeId] as PartTypeElement;
    const edits: readonly (readonly [string, (m: ModelState) => ModelState])[] = [
      ["walk", (m) => only(m, "walk", A)],
      ["walk", (m) => only(m, "walk", F, P)],
      ["cold", (m) => put(m, { ...m.elements["cold" as BimElement["id"]], systemKind: "hydronic_supply" })],
      [type.id, (m) => put(m, { ...type, definition: { ...type.definition, source: { kind: "ifc", entity: "IfcMember", typeName: "x", predefinedType: "BRACE" } } })],
      ["game", (m) => only(m, "game", P)],
      ["walk", (m) => only(m, "walk")],
      ["walk", (m) => only(m, "walk", M)],
    ];
    for (const [id, edit] of edits) {
      host = edit(host);
      const next = updatePlayCopy(guest, host, [id]);
      if (!next) throw new Error("a fresh copy was asked for");
      guest = next.copy;
      const fresh = playCopy(host, "walk").model;
      for (const viewId of ["walk", "game"]) expect([id, viewId, shownIn(host, viewId, guest.model)]).toEqual([id, viewId, shownIn(host, viewId)]);
      expect(Object.keys(guest.model.elements).sort()).toEqual(Object.keys(fresh.elements).sort());
      expect(standing(guest.model).map((el) => [el.id, Reflect.get(el, "leftOutOf")])).toEqual(expect.arrayContaining(standing(fresh).map((el) => [el.id, Reflect.get(el, "leftOutOf")])));
    }
  });

  it("whatever a record claims, the answer is worked out", () => {
    const claims = put(only(model, "walk", P), { ...model.elements["pipe-cold" as BimElement["id"]], leftOutOf: ["guest:walk"] });
    expect(shownIn(claims, "walk")).toContain("pipe-cold");
    expect(playCopy(claims, "walk").model.elements["pipe-cold" as BimElement["id"]]).toEqual(expect.not.objectContaining({ leftOutOf: expect.anything() }));
    expect(shownDisciplinesOf(claims.elements, claims.elements["pipe-cold" as BimElement["id"]] as BimElement)).toEqual([P]);
  });
});
