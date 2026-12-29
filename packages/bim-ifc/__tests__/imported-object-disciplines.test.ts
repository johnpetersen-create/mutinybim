/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/**
 * An IFC object that fits no category comes in as a generic model stored under "general", which is no discipline's
 * own work. A view, a sheet list and a legend read whose it is from the IFC class its type keeps, for the object and
 * for a copy of it alike; what is stored never changes.
 */
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { base64UrlEncode, buildSheetSceneFor, buildViewScene, canonicalJson, collectLegendData, contentDigestOfSync, drawnDisciplinesOf, executeCommand, explainPlanVisibility, generateMlDsa87Key, importSourceOf, importedClassDisciplines, landImport, listDisciplines, partitionOf, recordSetChanges, recordSetManifest, recordSetPlan, sheetsShowingElements, shownOnSheets, signRecordSet, verifyRecordSet, withUpgradePolicy, type BimElement, type ModelState, type PartInstance, type PartTypeElement, type ViewElement } from "@permitzip/bim-kernel";
import { partTypeItemSchema } from "@permitzip/bim-library";
import { nodeNoteFonts } from "../../bim-sheets/src/pdf";
import { issueDrawingSet, renderDrawingSet } from "../../bim-sheets/src/set-issue";
import { withMlDsa } from "../../bim-kernel/__tests__/ml-dsa-runtime";
import { liveDisplayOf } from "../../bim-viewer-3d/src/live-display";
import { importIfc } from "../src";
import { boxClass } from "../src/mapping";
import { isInstantiableEntity, predefinedTypes } from "../src/schema-ifc4x3";
import { IfcText, hostModel } from "./i9-fixtures";

installFirstPartyAddOns();

const A = "architecture", S = "structure", P = "plumbing", M = "mechanical", E = "electrical", C = "civil", F = "fire_protection";
const VIEW_DISCIPLINES = [A, S, P, M, E, C, F];

/** The whole table for the classes an import can leave stored under "general". `""`: no subtype, or one not listed. */
const KEPT_AS_GENERIC: Record<string, Record<string, readonly string[]>> = {
  IfcRailing: { "": [A] },
  IfcStairFlight: { "": [A] },
  IfcRampFlight: { "": [A] },
  IfcCovering: { "": [A], INSULATION: [A, P, M], SLEEVING: [A, P, M], WRAPPING: [A, P, M] },
  IfcSlab: { "": [A, S] },
  IfcBuildingElementPart: { "": [A, S] },
  IfcDiscreteAccessory: { "": [A, S] },
  IfcMember: { "": [A, S], MULLION: [A], ...Object.fromEntries("BRACE CHORD COLLAR PURLIN RAFTER STRUT STUD POST TIEBAR".split(" ").map((t) => [t, [S]])) },
  IfcPlate: { "": [A, S], CURTAIN_PANEL: [A], ...Object.fromEntries("BASE COVER FLANGE GUSSET SPLICE STIFFENER WEB".split(" ").map((t) => [`${t}_PLATE`, [S]])) },
  IfcCourse: { "": [C] },
  IfcTrackElement: { "": [C] },
  IfcBuildingElementProxy: { "": ["all"] },
};

/** Every class name the schema module spells out that `boxClass` keeps for a generic model, whatever the subtype. */
function classesKeptAsGeneric(): string[] {
  const names = new Set(readFileSync(path.join(__dirname, "../src/schema-ifc4x3.ts"), "utf8").match(/\bIfc[A-Za-z0-9]+\b/g));
  return [...names].filter((entity) => isInstantiableEntity(entity) && boxClass(entity, { occurrence: "NOTDEFINED", type: "NOTDEFINED" }) !== null);
}

describe("the table of IFC classes and disciplines", () => {
  it("has a row for every class an import can leave as a generic model", () => {
    const kept = [...classesKeptAsGeneric(), "IfcBuildingElementProxy"];
    expect(kept.length).toBeGreaterThan(8);
    expect(kept.filter((entity) => importedClassDisciplines(entity, null).length === 0)).toEqual([]);
    expect([...new Set(kept)].sort()).toEqual(Object.keys(KEPT_AS_GENERIC).sort());
  });

  it.each(Object.entries(KEPT_AS_GENERIC))("%s: every subtype goes to the disciplines listed for it", (entity, rows) => {
    const expected = (subtype: string) => [...(rows[subtype] ?? rows[""] ?? [])].sort();
    expect([...importedClassDisciplines(entity, null)].sort()).toEqual(expected(""));
    for (const subtype of predefinedTypes(entity)) {
      if (subtype === "NOTDEFINED" || subtype === "USERDEFINED") continue;
      expect([subtype, [...importedClassDisciplines(entity, subtype)].sort()]).toEqual([subtype, expected(subtype)]);
    }
    // A subtype listed here must be one the schema has, so a typo can't pass as a rule.
    expect(Object.keys(rows).filter((subtype) => subtype && !predefinedTypes(entity).has(subtype))).toEqual([]);
  });

  it("names only classes and subtypes that exist, in every discipline's list", () => {
    const older = new Set(["IfcElectricalElement", "IfcElectricDistributionPoint", "IfcEquipmentElement", "IfcBuildingElement", "IfcBuildingElementComponent"]);
    const rows = listDisciplines().flatMap((row) => (row.importedClasses ?? []).map((rule) => ({ of: row.id, ...rule })));
    expect(rows.length).toBeGreaterThan(100);
    const spatialOrAbstract = new Set(["IfcSite", "IfcAlignment", "IfcLinearElement", "IfcTransportationDevice", "IfcReinforcingElement", "IfcGeotechnicalElement", "IfcGeotechnicalStratum", "IfcEarthworksElement"]);
    expect(rows.filter(({ entity }) => !isInstantiableEntity(entity) && !older.has(entity) && !spatialOrAbstract.has(entity)).map((r) => r.entity)).toEqual([]);
    const wrong = rows.flatMap(({ of, entity, only, except }) => [...(only ?? []), ...(except ?? [])].filter((t) => t !== "" && !predefinedTypes(entity).has(t)).map((t) => `${of} ${entity} ${t}`));
    expect(wrong).toEqual([]);
    // One discipline names a class once.
    const keys = rows.map((r) => `${r.of} ${r.entity}`);
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
  });

  it.each([
    ["IfcFan", null, [M]], ["IfcSpaceHeater", null, [M]], ["IfcProtectiveDevice", null, [E]], ["IfcTransformer", null, [E]],
    ["IfcSensor", null, [E, M]], ["IfcSensor", "SMOKESENSOR", [E, F]], ["IfcHeatExchanger", null, [M, P]], ["IfcAlarm", null, [E, F]],
    ["IfcBeam", null, [S]], ["IfcFlowTerminal", null, [E, F, M, P]], ["IfcPipeSegment", "CULVERT", [C]], ["IfcPlateStandardCase", "BASE_PLATE", [S]],
    ["IfcBuildingElement", null, ["all"]], ["IfcNoSuchThing", null, []],
    // Structural work, but the kernel may not spell these names (trade-terms.test.ts), so they stay as they were.
    ["IfcMechanicalFastener", null, []], ["IfcTendonConduit", null, []],
  ] as const)("an older import's %s %s", (entity, subtype, expected) => {
    expect([...importedClassDisciplines(entity, subtype)].sort()).toEqual([...expected].sort());
  });
});

const run = (m: ModelState, command: unknown): ModelState => {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, command as Parameters<typeof executeCommand>[1]));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
};

const OBJECTS = [
  ["wall", "IFCWALL", ".STANDARD.", [A]],
  ["column", "IFCCOLUMN", ".COLUMN.", [S]],
  ["finish", "IFCCOVERING", ".FLOORING.", [A]],
  ["insulation", "IFCCOVERING", ".INSULATION.", [A, P, M]],
  ["railing", "IFCRAILING", ".HANDRAIL.", [A]],
  ["mullion", "IFCMEMBER", ".MULLION.", [A]],
  ["brace", "IFCMEMBER", ".BRACE.", [S]],
  ["member", "IFCMEMBER", ".NOTDEFINED.", [A, S]],
  ["glazing", "IFCPLATE", ".CURTAIN_PANEL.", [A]],
  ["sheet", "IFCPLATE", ".SHEET.", [A, S]],
  ["flight", "IFCSTAIRFLIGHT", "$,$,$,$,.STRAIGHT.", [A]],
  ["ramp", "IFCRAMPFLIGHT", ".STRAIGHT.", [A]],
  ["bracket", "IFCDISCRETEACCESSORY", ".BRACKET.", [A, S]],
  ["layer", "IFCBUILDINGELEMENTPART", ".PRECASTPANEL.", [A, S]],
  ["proxy", "IFCBUILDINGELEMENTPROXY", ".NOTDEFINED.", VIEW_DISCIPLINES],
] as const;
type Name = (typeof OBJECTS)[number][0];
const NAMES = OBJECTS.map(([name]) => name);
const GENERIC = NAMES.filter((name) => name !== "wall" && name !== "column");

function imported(): ModelState {
  const t = IfcText.start("mm");
  t.storey("Level 1", 0);
  t.storey("Level 2", 3500);
  OBJECTS.forEach(([name, entity, rest], i) => {
    const height = name === "finish" ? 50 : 2000;
    t.product("Level 1", entity, name, [i * 2000 + 1000, 2000, 0], t.body([t.extrude(t.rect(800, 300), height)]), rest, { tag: name });
  });
  const records = importIfc(t.text(), { model: hostModel(), referenceId: "r", sourceId: "v", sourceKey: "k", label: "Made up", disciplines: ["architecture"] }).records;
  let m = withUpgradePolicy(() => true, () => landImport(hostModel(), records)).model;
  const crop = { min: { x: -1000, y: 0 }, max: { x: 32000, y: 4000 } };
  for (const discipline of VIEW_DISCIPLINES) {
    m = run(m, { type: "create_view", viewId: `plan-${discipline}`, name: `Plan ${discipline}`, viewType: "floor_plan", crop, props: { level: "Level 1", scale: 100, discipline } });
    m = run(m, { type: "create_view", viewId: `cut-${discipline}`, name: `Section ${discipline}`, viewType: "section", crop: { min: { x: 0, y: -500 }, max: { x: 33000, y: 7000 } }, props: { discipline, scale: 100, section: { start: { x: -1000, y: 2000 }, end: { x: 32000, y: 2000 }, direction: 1, depthMm: 1500 } } });
    m = run(m, { type: "create_3d_view", viewId: `3d-${discipline}`, name: `3D ${discipline}`, lookFrom: "south_west", cropBox: { center: { x: 15000, y: 2000, z: 3000 }, halfSize: { x: 20000, y: 4000, z: 4000 }, rotationDeg: 0 } });
    m = run(m, { type: "set_view_properties", viewId: `3d-${discipline}`, props: { discipline } });
    m = run(m, { type: "create_sheet", sheetId: `sheet-${discipline}`, number: `X-${VIEW_DISCIPLINES.indexOf(discipline)}`, name: discipline, discipline });
    m = run(m, { type: "place_viewport", viewportId: `vp-${discipline}`, sheetId: `sheet-${discipline}`, viewId: `plan-${discipline}`, center: { x: 300, y: 300 } });
  }
  return m;
}

const model = imported();
const byName = new Map<string, BimElement>(Object.values(model.elements).flatMap((el) => {
  if (!importSourceOf(el)) return [];
  const name = OBJECTS.find((_, i) => {
    const at = "position" in el && el.position ? el.position.x : "start" in el && el.start && typeof el.start === "object" && "x" in el.start ? el.start.x : Number.NaN;
    return Math.abs(at - (i * 2000 + 1000)) < 500;
  })?.[0];
  return name ? [[name, el] as const] : [];
}));
const el = (name: Name): BimElement => {
  const found = byName.get(name);
  if (!found) throw new Error(`the import has no ${name}`);
  return found;
};
const part = (name: Name) => el(name) as PartInstance;
const typeOf = (m: ModelState, p: PartInstance) => m.elements[p.typeId] as PartTypeElement;
const view = (m: ModelState, id: string) => m.elements[id] as ViewElement;

/** An element's tones in a printed view. */
function tones(m: ModelState, viewId: string, id: string): string[] {
  const own = buildViewScene(m, viewId, [], { traceSources: true }).scene.primitives.filter((p) => Reflect.get(Reflect.get(p, "source") ?? {}, "elementId") === id);
  return [...new Set(own.map((p) => ("tone" in p && p.tone) || "ink"))].sort();
}
/** Whether a printed view draws an element as its own work: some of it in ink (a poché or hatch can be lighter). */
const inInk = (m: ModelState, viewId: string, id: string) => {
  const found = tones(m, viewId, id);
  expect([viewId, id, found.length > 0]).toEqual([viewId, id, true]);
  return found.includes("ink");
};
const withType = (m: ModelState, p: PartInstance, source: object | null): ModelState => {
  const { [p.typeId]: old, ...rest } = m.elements;
  if (!source) return { ...m, elements: rest };
  const type = old as PartTypeElement;
  return { ...m, elements: { ...rest, [p.typeId]: { ...type, definition: { ...type.definition, source } as PartTypeElement["definition"] } } };
};

describe("an imported object stored under general", () => {
  it("keeps its stored discipline", () => {
    expect(byName.size).toBe(OBJECTS.length);
    for (const name of GENERIC) expect([name, el(name).kind, partitionOf(el(name)).discipline]).toEqual([name, "part", "general"]);
  });

  it.each(VIEW_DISCIPLINES)("prints in ink on its own disciplines' plans, sections and 3D views, on screen and in reports: %s", (discipline) => {
    const report = explainPlanVisibility(model, `plan-${discipline}`);
    const live = liveDisplayOf(model, null, view(model, `3d-${discipline}`));
    const own = OBJECTS.filter(([, , , of]) => (of as readonly string[]).includes(discipline)).map(([name]) => name);
    for (const kind of ["plan", "cut", "3d"]) expect([kind, NAMES.filter((name) => inInk(model, `${kind}-${discipline}`, el(name).id))]).toEqual([kind, own]);
    expect(NAMES.filter((name) => live?.(el(name)).halftone === false)).toEqual(own);
    expect(NAMES.filter((name) => report?.elements.find((e) => e.id === el(name).id)?.tone === "ink")).toEqual(own);
  });

  it("is listed on the sheets and in the legends of its disciplines", () => {
    for (const [name, , , of] of OBJECTS) {
      expect([name, sheetsShowingElements(model, [el(name).id]).map((s) => s.sheetTitle).sort()]).toEqual([name, [...of].sort()]);
    }
    for (const discipline of VIEW_DISCIPLINES) {
      const listed = collectLegendData(model, { kind: "legend", discipline } as Parameters<typeof collectLegendData>[1]).parts.reduce((n, p) => n + p.count, 0);
      // An unidentified object is on every discipline's plan but in no discipline's legend.
      const own = OBJECTS.filter(([name, , , of]) => name !== "proxy" && el(name).kind === "part" && (of as readonly string[]).includes(discipline));
      expect([discipline, listed]).toEqual([discipline, own.length]);
    }
    // Its own discipline's sheets come first, whatever their number.
    let m = run(model, { type: "create_view", viewId: "plan-any", name: "Plan", viewType: "floor_plan", crop: { min: { x: -1000, y: 0 }, max: { x: 32000, y: 4000 } }, props: { level: "Level 1", scale: 100 } });
    m = run(m, { type: "create_sheet", sheetId: "sheet-any", number: "A-0", name: "any" });
    m = run(m, { type: "place_viewport", viewportId: "vp-any", sheetId: "sheet-any", viewId: "plan-any", center: { x: 300, y: 300 } });
    expect(shownOnSheets(m.elements, el("brace")).map((s) => s.title)).toEqual([S, "any"]);
  });

  it("says in the plan report whose it is, and names those disciplines when it prints as reference", () => {
    const report = explainPlanVisibility(model, `plan-${E}`);
    const row = report?.elements.find((e) => e.id === el("bracket").id);
    expect(row).toMatchObject({ discipline: "general", drawnFor: ["general", A, S], tone: "halftone" });
    expect(report?.elements.find((e) => e.id === el("proxy").id)).toMatchObject({ discipline: "general", drawnFor: ["general", "all"], tone: "ink" });
    const finding = report?.findings.find((f) => f.code === "other_discipline_drawn");
    expect(finding?.message).toContain(`${OBJECTS.length - 1} elements of other disciplines (${[A, M, P, S].join(", ")})`);
  });

  it("stays in ink on a view set to general, as before", () => {
    const m = run(model, { type: "set_view_properties", viewId: `plan-${A}`, props: { discipline: "general" } });
    for (const name of GENERIC) expect([name, inInk(m, `plan-${A}`, el(name).id)]).toEqual([name, true]);
    expect(inInk(m, `plan-${A}`, el("wall").id)).toBe(false);
  });

  it("follows the subtype on the object's own class when an import wrote no predefined type, and is both without one", () => {
    const { source } = typeOf(model, part("brace")).definition;
    if (source.kind !== "ifc") throw new Error("not an IFC type");
    const { predefinedType: _, ...older } = source;
    const read = (next: object) => drawnDisciplinesOf(withType(model, part("brace"), next).elements, part("brace")).slice(1);
    expect(read({ ...older, exportClass: { occurrence: "BRACE", type: "NOTDEFINED" } })).toEqual([S]);
    expect(read({ ...older, exportClass: { occurrence: null, type: "BRACE" } })).toEqual([S]);
    expect(read({ ...older, exportClass: { occurrence: "NOTDEFINED", type: "NOTDEFINED" } })).toEqual([A, S]);
    // Imports before 2026-12-15 kept the class alone.
    expect(read({ kind: "ifc", entity: "IfcMember", typeName: "x" })).toEqual([A, S]);
    expect(read({ kind: "ifc", entity: "IfcFan", typeName: "x" })).toEqual([M]);
  });
});

/** One discipline's plan of Level 2, on its own sheet. */
function upstairs(m: ModelState, discipline: string): ModelState {
  let next = run(m, { type: "create_view", viewId: `up-${discipline}`, name: `Upstairs ${discipline}`, viewType: "floor_plan", crop: { min: { x: -1000, y: 0 }, max: { x: 32000, y: 4000 } }, props: { level: "Level 2", scale: 100, discipline } });
  next = run(next, { type: "create_sheet", sheetId: `sheet-up-${discipline}`, number: `Y-${VIEW_DISCIPLINES.indexOf(discipline)}`, name: `up ${discipline}`, discipline });
  return run(next, { type: "place_viewport", viewportId: `vp-up-${discipline}`, sheetId: `sheet-up-${discipline}`, viewId: `up-${discipline}`, center: { x: 300, y: 300 } });
}
const levelId = (name: string) => {
  const level = Object.values(model.elements).find((e) => e.kind === "level" && e.name === name);
  if (!level) throw new Error(`no ${name}`);
  return level.id;
};
const copyId = (name: Name) => `copy-${name}`;
/** The imported model with every generic model copied to Level 2 by the command people use. */
const copied = VIEW_DISCIPLINES.reduce(upstairs, run(model, {
  type: "copy_to_levels", ids: GENERIC.map((name) => el(name).id),
  targets: [{ levelId: levelId("Level 2"), idMap: Object.fromEntries(GENERIC.map((name) => [el(name).id, copyId(name)])) }],
}));
const copy = (m: ModelState, name: Name) => m.elements[copyId(name)] as PartInstance;
/** A type somebody made here, with no IFC class. */
const OWN_TYPE = { ...typeOf(model, part("railing")).definition, id: "own-type", typeName: "Own", source: { kind: "script" } } as unknown as PartTypeElement["definition"] & { readonly id: string };
/** Whose views draw a part in ink: in plan, section, 3D and live 3D, which must agree. */
function drawnFor(m: ModelState, id: string, plan: string): string[] {
  const of = VIEW_DISCIPLINES.filter((discipline) => inInk(m, `${plan}-${discipline}`, id));
  for (const kind of ["cut", "3d"]) expect([kind, VIEW_DISCIPLINES.filter((discipline) => inInk(m, `${kind}-${discipline}`, id))]).toEqual([kind, of]);
  expect(VIEW_DISCIPLINES.filter((discipline) => liveDisplayOf(m, null, view(m, `3d-${discipline}`))?.(m.elements[id] as PartInstance).halftone === false)).toEqual(of);
  return of;
}

describe("a copy on another level", () => {
  it("carries no import record and draws as its original does, in every view, sheet list and legend", () => {
    for (const [name, , , of] of OBJECTS) {
      if (name === "wall" || name === "column") continue;
      const twin = copy(copied, name);
      expect([name, importSourceOf(twin), partitionOf(twin)]).toMatchObject([name, null, { level: "Level 2", discipline: "general" }]);
      expect([name, drawnFor(copied, el(name).id, "plan")]).toEqual([name, VIEW_DISCIPLINES.filter((d) => (of as readonly string[]).includes(d))]);
      expect([name, drawnFor(copied, twin.id, "up")]).toEqual([name, drawnFor(copied, el(name).id, "plan")]);
      expect([name, sheetsShowingElements(copied, [twin.id]).map((s) => s.sheetTitle).sort()]).toEqual([name, of.map((d) => `up ${d}`).sort()]);
    }
    for (const discipline of VIEW_DISCIPLINES) {
      const listed = (m: ModelState) => collectLegendData(m, { kind: "legend", discipline } as Parameters<typeof collectLegendData>[1]).parts.reduce((n, p) => n + p.count, 0);
      const generic = OBJECTS.filter(([name, , , of]) => name !== "proxy" && (GENERIC as readonly string[]).includes(name) && (of as readonly string[]).includes(discipline)).length;
      expect([discipline, listed(copied) - listed(model)]).toEqual([discipline, generic]);
    }
  });

  it("keeps a discipline somebody gave it", () => {
    // No command changes the stored discipline of a placed part. Placing the type with one named, or a record a host wrote, does.
    const { typeId, position } = copy(copied, "railing");
    const placed = run(copied, { type: "place_part", partId: "given", typeId, levelId: levelId("Level 2"), position, discipline: E });
    expect(partitionOf(placed.elements.given as PartInstance).discipline).toBe(E);
    expect(drawnFor(placed, "given", "up")).toEqual([E]);
    const twin = copy(copied, "railing");
    const written: ModelState = { ...copied, elements: { ...copied.elements, [twin.id]: { ...twin, partition: { ...partitionOf(twin), discipline: E } } } };
    expect(drawnFor(written, twin.id, "up")).toEqual([E]);
    expect(drawnFor(written, el("railing").id, "plan")).toEqual([A]);
  });

  it("goes grey again, on sheets already drawn, when its type no longer names the class", () => {
    const print = (m: ModelState, sheet: string) => JSON.stringify(buildSheetSceneFor(m, sheet, { projectName: "x" }).primitives);
    const twin = copy(copied, "railing");
    const type = typeOf(copied, twin);
    const { id: _, ...own } = OWN_TYPE;
    const edits = {
      swapped: run(copied, { type: "set_part_type", partIds: [twin.id], typeId: OWN_TYPE.id, partType: OWN_TYPE }),
      edited: run(copied, { type: "save_part_types", label: "No longer from IFC", types: [{ typeId: type.id, definition: { ...own, id: type.id } }] }),
    };
    const before = print(copied, `sheet-up-${A}`);
    for (const [how, m] of Object.entries(edits)) {
      expect([how, partitionOf(copy(m, "railing")).discipline, drawnFor(m, twin.id, "up")]).toEqual([how, "general", []]);
      const after = print(m, `sheet-up-${A}`);
      expect([how, after !== before]).toEqual([how, true]);
      expect([how, after === print({ ...m, elements: { ...m.elements } }, `sheet-up-${A}`)]).toEqual([how, true]);
    }
    expect(drawnFor(edits.swapped, el("railing").id, "plan")).toEqual([A]);
  });
});

describe("a part placed by hand", () => {
  const type = () => typeOf(model, part("railing"));
  const place = (m: ModelState, partId: string, more: object): ModelState => run(m, { type: "place_part", partId, typeId: type().id, levelId: levelId("Level 1"), position: { x: 5000, y: 3000 }, ...more });
  const stored = (m: ModelState, id: string) => partitionOf(m.elements[id] as PartInstance).discipline;

  it("follows its IFC class when a script files it under general, placed so or swapped to an imported type later", () => {
    const placed = place(model, "hand", { discipline: "general" });
    expect([stored(placed, "hand"), importSourceOf(placed.elements.hand as PartInstance)]).toEqual(["general", null]);
    expect(drawnFor(placed, "hand", "plan")).toEqual([A]);
    const own = place(model, "own", { typeId: OWN_TYPE.id, partType: OWN_TYPE, discipline: "general" });
    expect(drawnFor(own, "own", "plan")).toEqual([]);
    const swapped = run(own, { type: "set_part_type", partIds: ["own"], typeId: type().id });
    expect([stored(swapped, "own"), drawnFor(swapped, "own", "plan")]).toEqual(["general", [A]]);
  });

  it("keeps the category's discipline when nobody names one, for a type in the model or one from a library", () => {
    const bracket = typeOf(model, part("bracket"));
    const placed = place(model, "plain", { typeId: bracket.id });
    expect([stored(placed, "plain"), drawnFor(placed, "plain", "plan")]).toEqual([A, [A]]);
    // As a library keeps it: the item's own schema reads it, then placing copies its definition into a model that has no such type.
    const item = partTypeItemSchema.parse({ id: "item", key: bracket.id, name: "Bracket", revision: 1, definition: bracket.definition });
    expect(item.definition.source).toMatchObject({ kind: "ifc", entity: "IfcDiscreteAccessory" });
    const { [bracket.id]: _type, [el("bracket").id]: _part, ...without } = model.elements;
    const fromLibrary = place({ ...model, elements: without }, "library", { typeId: item.key, partType: item.definition });
    expect([stored(fromLibrary, "library"), drawnFor(fromLibrary, "library", "plan")]).toEqual([A, [A]]);
  });

  it("keeps its stored discipline and its tone when its class is set by hand", () => {
    const placed = place(model, "plain", {});
    for (const [id, was] of [["plain", A], [el("railing").id, "general"]] as const) {
      for (const classId of ["gen.generic_model", "mep.mechanical_equipment"]) {
        const m = run(placed, { type: "set_element_class", elementIds: [id], classId });
        expect((m.elements[id] as { classId?: string }).classId).toBe(classId);
        expect([id, classId, stored(m, id), drawnFor(m, id, "plan")]).toEqual([id, classId, was, [A]]);
      }
    }
  });
});

describe("what keeps its stored discipline", () => {
  const only = (elements: ModelState["elements"], p: BimElement) => expect(drawnDisciplinesOf(elements, p)).toEqual([partitionOf(p).discipline]);

  it("a part whose type is missing, not from IFC or of a class nobody names, and one stored under a discipline", () => {
    const p = part("railing");
    only(withType(model, p, null).elements, p);
    only(withType(model, p, { kind: "builtin", libraryVersion: "1" }).elements, p);
    only(model.elements, { ...p, partition: { ...partitionOf(p), discipline: E } });
    only(model.elements, el("wall"));
    const unlisted = withType(model, p, { kind: "ifc", entity: "IfcNoSuchThing", typeName: "x" });
    only(unlisted.elements, p);
    expect(drawnFor(unlisted, p.id, "plan")).toEqual([]);
  });
});

it("still draws an imported floor finish below a ceiling plan of its own discipline, as a light reference", () => {
  const m = run(model, { type: "create_view", viewId: "ceiling", name: "Ceiling", viewType: "ceiling_plan", crop: { min: { x: -1000, y: 0 }, max: { x: 32000, y: 4000 } }, props: { level: "Level 1", scale: 100, discipline: A, showFloorUnderlay: true, viewBottomMm: 1000 } });
  expect(tones(m, "ceiling", el("finish").id)).toEqual(["screened"]);
  expect(explainPlanVisibility(m, "ceiling")?.elements.find((e) => e.id === el("finish").id)?.tone ?? "halftone").toBe("halftone");
});

it("redraws every sheet that shows an object when its type's subtype changes, on every level", () => {
  const p = part("brace");
  const print = (of: ModelState, sheet: string) => JSON.stringify(buildSheetSceneFor(of, sheet, { projectName: "x" }).primitives);
  const sheets = [`sheet-${S}`, `sheet-${A}`, `sheet-up-${S}`, `sheet-up-${A}`];
  const before = sheets.map((s) => print(copied, s));
  const type = typeOf(copied, p);
  const source = { ...type.definition.source, predefinedType: "MULLION", exportClass: { occurrence: "MULLION", type: "MULLION" } };
  const edited = run(copied, { type: "save_part_types", label: "Now a mullion", types: [{ typeId: type.id, definition: { ...type.definition, source } }] });
  const after = sheets.map((s) => print(edited, s));
  for (const [i, sheet] of sheets.entries()) expect([sheet, after[i] !== before[i]]).toEqual([sheet, true]);
  // Not from the drawings kept from before the edit: a model never drawn prints the same.
  expect(sheets.map((s) => print({ ...edited, elements: { ...edited.elements } }, s))).toEqual(after);
  expect([drawnFor(edited, p.id, "plan"), drawnFor(edited, copyId("brace"), "up")]).toEqual([[A], [A]]);
});

describe("an issued record set", () => {
  const PLAN = { level: "Level 1", scale: 100 };
  const WHOLE = { min: { x: -1000, y: 0 }, max: { x: 32000, y: 4000 } };
  /** Two sheets the change reaches, and four it doesn't: only grey objects of others, no discipline, general, and walls alone. */
  const PAGES = [
    ["page-arch", { ...PLAN, discipline: A }, WHOLE, true],
    ["page-elec", { ...PLAN, discipline: E }, WHOLE, true],
    ["page-elec-others", { ...PLAN, discipline: E }, { min: WHOLE.min, max: { x: 27500, y: 4000 } }, false],
    ["page-any", PLAN, WHOLE, false],
    ["page-general", { ...PLAN, discipline: "general" }, WHOLE, false],
    ["page-walls", { ...PLAN, discipline: A }, { min: { x: 0, y: 0 }, max: { x: 1900, y: 4000 } }, false],
  ] as const;
  const now = PAGES.reduce((m, [id, props, crop], i) => {
    let next = run(m, { type: "create_view", viewId: `${id}-view`, name: id, viewType: "floor_plan", crop, props });
    next = run(next, { type: "create_sheet", sheetId: id, number: `R-${i + 1}`, name: id });
    return run(next, { type: "place_viewport", viewportId: `${id}-vp`, sheetId: id, viewId: `${id}-view`, center: { x: 300, y: 300 } });
  }, model);
  /** The same model as it printed before views read the class: every generic type names a class no discipline lists. */
  const old: ModelState = { ...now, elements: Object.fromEntries(Object.entries(now.elements).map(([id, e]) => [id, e.kind === "part_type" && e.definition.source.kind === "ifc" ? { ...e, definition: { ...e.definition, source: { ...e.definition.source, entity: "IfcNoSuchThing" } } } : e])) as ModelState["elements"] };
  const sheets = PAGES.map(([id]) => id);
  const sha512 = (bytes: Uint8Array) => contentDigestOfSync(bytes, "sha512");

  it("prints as before in the copy that stands in for the old look", () => {
    for (const name of GENERIC) expect([name, inInk(old, "page-arch-view", el(name).id), inInk(old, "page-any-view", el(name).id)]).toEqual([name, false, true]);
  });

  withMlDsa("keeps its PDFs, record and signature, and lists only the pages that now print differently", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "mutinybim-record-set-"));
    try {
      // Issued and signed while the objects printed grey.
      const issued = await issueDrawingSet(canonicalJson(old), { sheets, projectName: "x", title: "Record set", renderer: "test", noteFonts: nodeNoteFonts(), issueId: "record-set", name: "Record set", issuedBy: "tester", capturedAt: "2026-12-29T10:00:00Z" });
      const digests = Object.fromEntries(issued.sheetFiles.map((f) => [f.sheetId, sha512(f.bytes)]));
      const manifest = recordSetManifest(recordSetPlan(old, { from: "as_built", sheets, projectName: "x" }), { name: "Record set", modelId: old.modelId, issuedAt: "2026-12-29T10:00:00Z", pdfDigests: digests });
      const key = await generateMlDsa87Key();
      const signer = { provider: "record-key", subject: "signer-1", kind: "person" } as const;
      const envelope = await signRecordSet(manifest, { signer, privateKey: key.privateKey, publicKey: key.publicKey });
      const stored = { ...Object.fromEntries(issued.sheetFiles.map((f) => [f.name, f.bytes])), "set.pdf": issued.pdf.bytes, "manifest.json": JSON.stringify(manifest), "signature.json": JSON.stringify(envelope) };
      for (const [name, bytes] of Object.entries(stored)) await writeFile(path.join(dir, name), bytes);

      // The same model as views draw it now: the affected pages are listed, and reprinting them makes other files.
      const changed = PAGES.filter(([, , , reached]) => reached).map(([id]) => id);
      expect(recordSetChanges(now, manifest).map((s) => [s.sheetId, s.status])).toEqual(PAGES.map(([id, , , reached]) => [id, reached ? "changed" : "matches"]));
      expect(recordSetChanges(old, manifest).every((s) => s.status === "matches")).toBe(true);
      const reprint = await renderDrawingSet(now, { sheets, projectName: "x", title: "Record set", renderer: "test", noteFonts: nodeNoteFonts(), snapshotSha256: issued.snapshot.sha256 });
      expect(reprint.sheetPdfs.filter((p) => sha512(p.bytes) !== digests[p.sheetId]).map((p) => p.sheetId)).toEqual(changed);

      // What was stored is byte for byte what was issued, and still verifies.
      for (const [name, bytes] of Object.entries(stored)) expect([name, (await readFile(path.join(dir, name))).equals(Buffer.from(bytes))]).toEqual([name, true]);
      const measured = Object.fromEntries(await Promise.all(issued.sheetFiles.map(async (f) => [f.sheetId, sha512(await readFile(path.join(dir, f.name)))] as const)));
      const trustedKeys = [{ subject: signer.subject, keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) }];
      const read = async (name: string): Promise<unknown> => JSON.parse(await readFile(path.join(dir, name), "utf8"));
      expect(await verifyRecordSet(await read("manifest.json"), measured, await read("signature.json"), { trustedKeys })).toMatchObject({ status: "signed", changedPages: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
