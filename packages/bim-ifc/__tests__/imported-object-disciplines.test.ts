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
import { DISCIPLINE_POINT, activeServiceRegistry, base64UrlEncode, buildSheetSceneFor, buildViewScene, canonicalJson, collectLegendData, contentDigestOfSync, disciplineDraws, drawnDisciplinesOf, executeCommand, explainPlanVisibility, findImpactedSheets, frameForViewport, generateMlDsa87Key, importSourceOf, importedClassDisciplines, landImport, linkedObjectDisciplines, listDisciplines, partitionOf, planAutoPartMarks, playCopy, recordSetChanges, recordSetManifest, recordSetPlan, sheetsShowingElements, shownOnSheets, signRecordSet, updatePlayCopy, verifyRecordSet, withUpgradePolicy, type BimElement, type DisciplineDef, type ModelState, type PartInstance, type PartTypeElement, type ViewElement, type Viewport } from "@permitzip/bim-kernel";
import { openScheduleWithFallback, scheduleCellAt } from "@permitzip/bim-kernel/schedules";
import { PackSet, bindModelPacks, contribute, definePack, unbindModelPacks, withPackSet } from "@permitzip/bim-kernel/packs";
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
  IfcSlab: { "": [A, S], PAVING: [A, S, C], SIDEWALK: [A, S, C] },
  IfcBuildingElementPart: { "": [A, S] },
  IfcDiscreteAccessory: {
    "": [A, S], CABLEARRANGER: [A, S, E],
    ...Object.fromEntries("RAILBRACE RAILPAD RAIL_LUBRICATION SLIDINGCHAIR POINTMACHINEMOUNTINGDEVICE POINT_MACHINE_LOCKING_DEVICE".split(" ").map((t) => [t, [A, S, C]])),
  },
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

  it("names only subtypes that exist, and a class once per discipline", () => {
    const rows = listDisciplines().flatMap((row) => (row.importedClasses ?? []).map((rule) => ({ of: row.id, ...rule })));
    expect(rows.flatMap(({ of, entity, only, except }) => [...(only ?? []), ...(except ?? [])].filter((t) => t !== "" && !predefinedTypes(entity).has(t)).map((t) => `${of} ${entity} ${t}`))).toEqual([]);
    const keys = rows.map((r) => `${r.of} ${r.entity}${r.unknownSystem ? " in no known system" : ""}`);
    expect(keys.filter((key, i) => keys.indexOf(key) !== i)).toEqual([]);
  });

  it("also looks only for systems of a service that exists, and reads past a list an add-on wrote wrong", () => {
    const services = new Set(activeServiceRegistry().rows.map(({ id }) => id)), named = listDisciplines().flatMap((row) => row.linkedServices ?? []);
    expect(named).toContain("civil.fire_water");
    expect(named.filter((id) => !services.has(id))).toEqual([]);
    const wrong = { id: "firm:odd", label: "Odd", display: { colour: "#112233" }, linkedServices: 7 } as unknown as DisciplineDef;
    const all = PackSet.create([], { firm: [contribute(DISCIPLINE_POINT, [wrong])] });
    expect(withPackSet(all, () => linkedObjectDisciplines({ ifcClass: "IFCPIPESEGMENT", systems: [{ name: "Site Fire Water" }] }))).toEqual(["civil", "fire_protection"]);
  });

  it.each([
    ["IfcBeam", null, [S]], ["IfcPlateStandardCase", "BASE_PLATE", [S]], ["IFCSLABELEMENTEDCASE", null, [A, S]], ["ifcmember", "Mullion", [A]],
    ["IfcFan", null, [M]], ["IfcNoSuchThing", null, []], ["", null, []],
  ] as const)("%s %s", (entity, subtype, expected) => {
    expect([...importedClassDisciplines(entity, subtype)].sort()).toEqual([...expected].sort());
  });

  it("follows the add-ons in force, and goes back when they do", () => {
    const zz = definePack({ id: "zz", name: "Gizmos", version: "1.0.0", kernel: "^1.0.0" }, [contribute(DISCIPLINE_POINT, [{ id: "zz.gizmos", label: "Gizmos", display: { colour: "#112233" }, importedClasses: [{ entity: "IfcGizmo", only: ["round"] }, { entity: "IfcRailing" }] }])]);
    const read = () => [importedClassDisciplines("IfcGizmo", "ROUND"), importedClassDisciplines("IfcRailing", null)];
    expect(read()).toEqual([[], [A]]);
    expect(withPackSet(PackSet.create([zz]), read)).toEqual([["zz.gizmos"], [A, "zz.gizmos"]]);
    expect(read()).toEqual([[], [A]]);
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
    // An import can keep the class alone.
    expect(read({ kind: "ifc", entity: "IfcMember", typeName: "x" })).toEqual([A, S]);
    // The type's own subtype comes first. One that names nothing, in any case, leaves it to the next.
    expect(read({ ...older, predefinedType: "MULLION", exportClass: { occurrence: "BRACE", type: "BRACE" } })).toEqual([A]);
    for (const nothing of ["USERDEFINED", "NOTDEFINED", "notdefined", ""]) {
      expect([nothing, read({ kind: "ifc", entity: "IfcPlate", typeName: "x", predefinedType: nothing })]).toEqual([nothing, [A, S]]);
      expect([nothing, read({ ...older, predefinedType: nothing, exportClass: { occurrence: "BRACE", type: "BRACE" } })]).toEqual([nothing, [S]]);
    }
    expect(read({ ...older, predefinedType: "brace" })).toEqual([S]);
  });
});

describe("someone who came in by a guest link", () => {
  /** What every discipline's live 3D view does with each part, on whichever copy of the model. */
  const looks = (host: ModelState, of: ModelState) => VIEW_DISCIPLINES.flatMap((discipline) => {
    const look = liveDisplayOf(of, null, view(host, `3d-${discipline}`));
    return Object.values(host.elements).filter((e) => e.kind === "part").map((e) => {
      const own = of.elements[e.id];
      return `${discipline} ${e.id} ${own ? look?.(own).halftone ? "faded" : "plain" : "not sent"}`;
    });
  });
  const guestPart = (of: ModelState, id: string) => of.elements[id] as PartInstance;
  const expectSame = (host: ModelState, guest: ModelState) => expect(looks(host, guest)).toEqual(looks(host, host));

  it("sees every discipline's view as the host does, copies on other levels included", () => {
    const own = playCopy(copied).model;
    expectSame(copied, own);
    expect(new Set(looks(copied, own).map((l) => l.split(" ").at(-1)))).toEqual(new Set(["faded", "plain"]));
    expect([el("railing").id, copyId("railing")].map((id) => [guestPart(own, id).drawnFor, partitionOf(guestPart(own, id)).discipline])).toEqual([[[A], "general"], [[A], "general"]]);
  });

  it("goes on seeing the same when a type's class or subtype changes while they are in", () => {
    let host = copied;
    let guest = playCopy(host);
    const type = typeOf(host, part("brace"));
    const steps = [{ predefinedType: "MULLION" }, { entity: "IfcNoSuchThing" }, { entity: "IfcBuildingElementProxy" }, { entity: "IfcRailing" }].map((change) => ({ ...type.definition.source, exportClass: undefined, predefinedType: undefined, ...change }));
    for (const source of steps) {
      host = { ...host, elements: { ...host.elements, [type.id]: { ...type, definition: { ...type.definition, source } as PartTypeElement["definition"] } } };
      const next = updatePlayCopy(guest, host, [type.id]);
      if (!next) throw new Error("a fresh copy was asked for");
      guest = next.copy;
      expectSame(host, guest.model);
      expect(guest.model.elements).toEqual(playCopy(host).model.elements);
      expect(next.change.put.map((e) => e.id as string)).toEqual(expect.arrayContaining([el("brace").id, copyId("brace")]));
    }
  });

  it("sees a part filed under a discipline somebody made up as the host does, whatever class its type names", () => {
    const p = part("railing");
    const host: ModelState = { ...copied, elements: { ...copied.elements, [p.id]: { ...p, partition: { ...partitionOf(p), discipline: "firm:behind_the_bar" as never } } } };
    const own = playCopy(host).model;
    expectSame(host, own);
    expect([partitionOf(guestPart(own, p.id)).discipline, guestPart(own, p.id).drawnFor]).toEqual(["general", undefined]);
  });

  it("is sent registered disciplines and nothing the file said", () => {
    const MARK = "ZQMARK";
    const p = part("brace");
    const type = typeOf(model, p);
    const given = (source: object, more: object = {}) => {
      const own = playCopy({ ...model, elements: { ...model.elements, [p.id]: { ...p, ...more }, [type.id]: { ...type, definition: { ...type.definition, source } as unknown as PartTypeElement["definition"] } } }).model;
      expect(JSON.stringify(own)).not.toContain(MARK);
      expect(JSON.stringify(own)).not.toMatch(/ifc(?:member|railing|slab|plate|covering|beam|buildingelement)/i);
      expect((own.elements[type.id] as PartTypeElement).definition.source).toEqual({ kind: "builtin", libraryVersion: "guest" });
      return guestPart(own, p.id).drawnFor;
    };
    const rest = { kind: "ifc", typeName: MARK, boundingBoxGeometry: false, future: MARK };
    expect(given({ ...rest, entity: "IfcMember", predefinedType: "BRACE", exportClass: { occurrence: MARK, type: MARK } })).toEqual([S]);
    expect(given({ ...rest, entity: "IfcMember", predefinedType: MARK })).toEqual([A, S]);
    expect(given({ ...rest, entity: `Ifc${MARK}`, predefinedType: "BRACE" })).toBeUndefined();
    expect(given({ ...rest, entity: MARK })).toBeUndefined();
    // The answer is worked out, never copied: a record that already claims one changes nothing here or for them.
    expect(given({ kind: "script", key: MARK }, { drawnFor: [MARK, A] })).toBeUndefined();
    const claims = { ...p, typeId: "own" as PartInstance["typeId"], drawnFor: [A] };
    const own = { ...type, id: "own", definition: OWN_TYPE } as unknown as PartTypeElement;
    expect(disciplineDraws(A, { ...model.elements, own }, claims)).toBe(false);
  });

  /** A real model whose type says it is `libraryVersion` of the library, and whose part holds `drawnFor` already. */
  const claiming = (libraryVersion: string, drawnFor: unknown): ModelState => {
    const p = part("brace");
    const type = typeOf(model, p);
    return { ...model, elements: { ...model.elements, [p.id]: { ...p, drawnFor } as unknown as PartInstance, [type.id]: { ...type, definition: { ...type.definition, source: { kind: "builtin", libraryVersion } } } } };
  };

  it.each([["a list", ["SECRET", A]], ["text", "SECRET"], ["a list with something else in it", ["SECRET", 7]], ["a record", { SECRET: A }], ["nothing", null]])("is never sent an answer a stored record holds: %s", (_what, drawnFor) => {
    const host = claiming("guest", drawnFor);
    const own = playCopy(host).model;
    expect(guestPart(own, el("brace").id).drawnFor).toBeUndefined();
    expect(JSON.stringify(own)).not.toContain("SECRET");
    // Every view of the host's own still draws, whatever the record holds.
    expect(looks(host, host).length).toBeGreaterThan(0);
  });

  it("believes an answer only when it is a list of ids", () => {
    const draws = (drawnFor: unknown) => { const m = claiming("guest", drawnFor); return disciplineDraws(A, m.elements, guestPart(m, el("brace").id)); };
    expect([[A], [], [A, 7], A, { 0: A, length: 1 }, null, undefined].map(draws)).toEqual([true, false, false, false, false, false, false]);
  });

  it.each(["1", "part-editor", "Guest"])("ignores an answer on a part of any other library type: %s", (libraryVersion) => {
    const host = claiming(libraryVersion, [A]);
    expect(disciplineDraws(A, host.elements, guestPart(host, el("brace").id))).toBe(false);
  });

  it("hears which disciplines an add-on's list names, whether or not their page has that add-on", () => {
    const zz = definePack({ id: "zz", name: "Gizmos", version: "1.0.0", kernel: "^1.0.0" }, [contribute(DISCIPLINE_POINT, [{ id: "zz.gizmos", label: "Gizmos", display: { colour: "#112233" }, importedClasses: [{ entity: "IfcRailing" }] }])]);
    const p = part("railing");
    const own = (bindModelPacks(model.modelId, PackSet.create([zz])), playCopy(model).model);
    unbindModelPacks(model.modelId);
    expect(guestPart(own, p.id).drawnFor).toEqual([A, "zz.gizmos"]);
    // Read here with no such add-on in force, as on a guest's page that hasn't got it.
    expect(["zz.gizmos", A, S].map((d) => disciplineDraws(d, own.elements, guestPart(own, p.id)))).toEqual([true, true, false]);
  });
});

describe("where else a view's own work counts", () => {
  it("draws a typical group's copies as it draws the original", () => {
    let m = run(model, { type: "create_group", groupId: "unit", name: "Unit" });
    m = run(m, { type: "assign_elements_to_group", ids: [el("railing").id], groupId: "unit" });
    const lines = (of: ModelState, discipline: string) => buildViewScene(of, `plan-${discipline}`, [], { traceSources: true }).scene.primitives.filter((p) => Reflect.get(Reflect.get(p, "source") ?? {}, "elementId") === el("railing").id).length;
    const once: Record<string, number> = { [A]: lines(m, A), [E]: lines(m, E) };
    m = run(m, { type: "set_group_typical", groupId: "unit", mark: "1", array: { count: 2, columns: 2, spacingMm: { x: 1000, y: 0 } } });
    for (const discipline of [A, E]) {
      expect([discipline, lines(m, discipline)]).toEqual([discipline, 2 * (once[discipline] ?? 0)]);
      expect([discipline, tones(m, `plan-${discipline}`, el("railing").id)]).toEqual([discipline, [discipline === A ? "ink" : "halftone"]]);
    }
  });

  it("marks a moved object as a change on its own disciplines' sections, and no others", () => {
    let m = model;
    for (const discipline of VIEW_DISCIPLINES) {
      m = run(m, { type: "create_sheet", sheetId: `cuts-${discipline}`, number: `Z-${VIEW_DISCIPLINES.indexOf(discipline)}`, name: `cuts ${discipline}` });
      m = run(m, { type: "place_viewport", viewportId: `vp-cuts-${discipline}`, sheetId: `cuts-${discipline}`, viewId: `cut-${discipline}`, center: { x: 300, y: 300 } });
    }
    const p = part("railing");
    const moved: ModelState = { ...m, elements: { ...m.elements, [p.id]: { ...p, position: { ...p.position, x: p.position.x + 200 } } } };
    const marked = findImpactedSheets(m, moved).filter((s) => s.sheetId.startsWith("cuts-") && s.highlights.some((h) => h.elementId === p.id));
    expect(marked.map((s) => s.sheetId)).toEqual([`cuts-${A}`]);
  });

  it("lists another first sheet in a schedule already drawn, when its type's class changes", () => {
    const schedule = { name: "Where", source: { kind: "classes", classes: ["gen.generic_model"], includeSubclasses: true }, columns: [{ id: "sheet", kind: "field", path: "sheet" }], filters: [], sort: [], groups: [], grandTotals: false, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.5, emptyText: "NONE" } };
    let m = run(model, { type: "create_view", viewId: "where", name: "Where", viewType: "schedule", props: { scheduleV2: schedule } });
    m = run(m, { type: "create_sheet", sheetId: "where-sheet", number: "W-1", name: "Where" });
    m = run(m, { type: "place_viewport", viewportId: "vp-where", sheetId: "where-sheet", viewId: "where", center: { x: 300, y: 300 } });
    const count = (of: ModelState, number: string) => buildSheetSceneFor(of, "where-sheet", { projectName: "x" }).primitives.filter((p) => p.kind === "text" && p.text === number).length;
    const type = typeOf(m, part("brace"));
    const structure = `X-${VIEW_DISCIPLINES.indexOf(S)}`, architecture = `X-${VIEW_DISCIPLINES.indexOf(A)}`;
    const before = [count(m, structure), count(m, architecture)];
    const edited = run(m, { type: "save_part_types", label: "Now a mullion", types: [{ typeId: type.id, definition: { ...type.definition, source: { ...type.definition.source, predefinedType: "MULLION" } } }] });
    expect([count(edited, structure), count(edited, architecture)]).toEqual([(before[0] ?? 0) - 1, (before[1] ?? 0) + 1]);
    // A schedule left open is told only that the type changed, and reads the same as one opened now.
    const definition = view(m, "where").props?.scheduleV2;
    if (!definition) throw new Error("no schedule");
    const open = (of: ModelState) => openScheduleWithFallback(of, definition, { viewId: "where", revision: of.revision });
    const cells = (s: ReturnType<typeof open>) => {
      const rows = s.rows();
      return rows.elementIds.map((id, i) => [id, scheduleCellAt(rows.values.get("sheet"), i)]);
    };
    const session = open(m);
    // And it says it needs the types, so a caller that loads only what a schedule reads gets the right sheet.
    expect(session.reads?.().kinds).toContain("part_type");
    const first = cells(session);
    session.apply({ model: edited, revision: edited.revision, changedIds: [type.id] });
    expect(cells(session)).toEqual(cells(open(edited)));
    expect(first).toContainEqual([el("brace").id, structure]);
    expect(cells(session)).toContainEqual([el("brace").id, architecture]);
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

describe("a plan that marks only some disciplines' parts", () => {
  /** The marks a plan prints when it marks only `disciplines`, which the editor's own picks must agree with. */
  const marks = (m: ModelState, plan: string, disciplines: readonly string[], categories?: readonly string[]) => {
    const filtered = run(m, { type: "set_view_properties", viewId: plan, props: { partMarkFilter: { disciplines, ...(categories ? { categories } : {}) } } });
    const printed = buildViewScene(filtered, plan, []).scene.primitives.flatMap((p) => (p.kind === "text" && NAMES.some((name) => name === p.text) ? [p.text] : []));
    const frame = frameForViewport(filtered, filtered.elements[plan.replace("plan", "vp")] as Viewport, view(filtered, plan));
    expect(planAutoPartMarks(filtered, view(filtered, plan), frame).map((hit) => hit.text).sort()).toEqual(printed.sort());
    return printed;
  };
  const inkOf = (discipline: string) => OBJECTS.filter(([name, , , own]) => name !== "wall" && name !== "column" && name !== "proxy" && own.some((d) => d === discipline)).map(([name]) => name).sort();

  it.each(VIEW_DISCIPLINES)("marks the imported objects of a discipline it names, and none its file never identified: %s", (discipline) => {
    expect(marks(model, `plan-${discipline}`, [discipline])).toEqual(inkOf(discipline));
  });

  it("goes by the disciplines it names, not by the plan's own", () => {
    expect(marks(model, `plan-${P}`, [S])).toEqual(inkOf(S));
    expect(marks(model, `plan-${P}`, ["all"])).toEqual([...GENERIC].sort());
    expect(marks(model, `plan-${P}`, ["general"])).toEqual([...GENERIC].sort());
  });

  it("marks an object under the discipline somebody gave it, and no other", () => {
    const given = (["proxy", "railing"] as const).reduce((m, name) => run(m, { type: "set_part_discipline", elementIds: [el(name).id], discipline: P }), model);
    expect(marks(given, `plan-${P}`, [P])).toEqual(["insulation", "proxy", "railing"]);
    expect(marks(given, `plan-${A}`, [A])).toEqual(inkOf(A).filter((name) => name !== "railing"));
  });

  it("goes by the same rule for a typical group's copies, a parent discipline and a category named as well", () => {
    let unit = run(model, { type: "create_group", groupId: "unit", name: "Unit" });
    unit = run(unit, { type: "assign_elements_to_group", ids: [el("railing").id], groupId: "unit" });
    unit = run(unit, { type: "set_group_typical", groupId: "unit", mark: "1", array: { count: 2, columns: 2, spacingMm: { x: 0, y: 1000 } } });
    const railings = (disciplines: readonly string[]) => {
      const m = run(unit, { type: "set_view_properties", viewId: `plan-${A}`, props: { partMarkFilter: { disciplines } } });
      return buildViewScene(m, `plan-${A}`, []).scene.primitives.filter((p) => p.kind === "text" && p.text === "railing").length;
    };
    expect([railings([A]), railings([S])]).toEqual([2, 0]);

    const alarm = run(model, { type: "set_part_discipline", elementIds: [el("proxy").id], discipline: "fire_alarm" });
    expect(marks(alarm, `plan-${F}`, [F])).toEqual(["proxy"]);

    expect(marks(model, `plan-${S}`, [S], ["gen.generic_model"])).toEqual(inkOf(S));
    expect(marks(model, `plan-${S}`, [S], ["equipment"])).toEqual([]);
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

  it("keeps its stored discipline, tone, sheets and legend when its class is set by hand", () => {
    const placed = place(model, "plain", {});
    const listed = (m: ModelState, discipline: string) => collectLegendData(m, { kind: "legend", discipline } as Parameters<typeof collectLegendData>[1]).parts.find((p) => p.typeId === type().id)?.count ?? 0;
    const own = el("railing").id;
    const classed = run(model, { type: "set_element_class", elementIds: [own], classId: "mep.mechanical_equipment" });
    // Its views draw it, so the architect's legend goes on listing it, beside the discipline its new class adds.
    expect([A, M, E].map((d) => [listed(model, d), listed(classed, d)])).toEqual([[1, 1], [0, 1], [0, 0]]);
    expect(sheetsShowingElements(classed, [own]).map((s) => s.sheetTitle)).toEqual(sheetsShowingElements(model, [own]).map((s) => s.sheetTitle));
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

  it.each([
    ["a subtype that isn't text", { kind: "ifc", entity: "IfcRailing", typeName: "x", predefinedType: 42 }],
    ["an exported subtype that isn't text", { kind: "ifc", entity: "IfcRailing", typeName: "x", exportClass: { occurrence: {}, type: "HANDRAIL" } }],
    ["no class", { kind: "ifc", typeName: "x" }],
    ["a class that is null", { kind: "ifc", entity: null, typeName: "x" }],
    ["a class that is a number", { kind: "ifc", entity: 7, typeName: "x" }],
    ["no source", undefined],
  ])("a part whose stored type is damaged: %s", (_what, source) => {
    const p = part("railing");
    const type = typeOf(model, p);
    const damaged: ModelState = { ...model, elements: { ...model.elements, [type.id]: { ...type, definition: { ...type.definition, source } as unknown as PartTypeElement["definition"] } } };
    only(damaged.elements, p);
    // Plan, section, printed 3D and live 3D all still draw, with this part grey and the rest as before.
    expect(drawnFor(damaged, p.id, "plan")).toEqual([]);
    expect(drawnFor(damaged, el("mullion").id, "plan")).toEqual([A]);
  });

  // No view can draw such a type yet (its category is read first), so this asks the rule itself.
  it("a part whose stored type has no definition", () => {
    const p = part("railing");
    const type = typeOf(model, p);
    const elements = { ...model.elements, [type.id]: { ...type, definition: undefined as unknown as PartTypeElement["definition"] } };
    expect([disciplineDraws(A, model.elements, p), disciplineDraws(A, elements, p)]).toEqual([true, false]);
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
  /** Two plans the change reaches, and four it doesn't: only grey objects of others, no discipline, general, and walls alone. */
  const PAGES = [
    ["page-arch", { ...PLAN, discipline: A }, WHOLE, true],
    ["page-elec", { ...PLAN, discipline: E }, WHOLE, true],
    ["page-elec-others", { ...PLAN, discipline: E }, { min: WHOLE.min, max: { x: 27500, y: 4000 } }, false],
    ["page-any", PLAN, WHOLE, false],
    ["page-general", { ...PLAN, discipline: "general" }, WHOLE, false],
    ["page-walls", { ...PLAN, discipline: A }, { min: { x: 0, y: 0 }, max: { x: 1900, y: 4000 } }, false],
  ] as const;
  const schedule = { name: "Where", source: { kind: "classes", classes: ["gen.generic_model"], includeSubclasses: true }, columns: [{ id: "sheet", kind: "field", path: "sheet" }], filters: [], sort: [], groups: [], grandTotals: false, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.5, emptyText: "NONE" } };
  const plans = PAGES.reduce((m, [id, props, crop], i) => {
    let next = run(m, { type: "create_view", viewId: `${id}-view`, name: id, viewType: "floor_plan", crop, props });
    next = run(next, { type: "create_sheet", sheetId: id, number: `R-${i + 1}`, name: id });
    return run(next, { type: "place_viewport", viewportId: `${id}-vp`, sheetId: id, viewId: `${id}-view`, center: { x: 300, y: 300 } });
  }, model);
  /** Two more pages it reaches with no plan on them: a discipline's legend, and a schedule that says which sheet shows each object. */
  const listed = [
    { type: "create_sheet", sheetId: "page-legend", number: "R-7", name: "Legend" },
    { type: "create_view", viewId: "page-where-view", name: "Where", viewType: "schedule", props: { scheduleV2: schedule } },
    { type: "create_sheet", sheetId: "page-where", number: "R-8", name: "Where" },
    { type: "place_viewport", viewportId: "page-where-vp", sheetId: "page-where", viewId: "page-where-view", center: { x: 300, y: 300 } },
  ].reduce(run, plans);
  const legend = { id: "legend", kind: "drawing_item", version: 1, authoredRev: {}, shape: "field_block", ownerId: "page-legend", points: [{ x: 50, y: 50 }], partition: { level: "*", zone: "documents", discipline: A }, block: { table: { kind: "legend", discipline: A } } } as unknown as BimElement;
  const now: ModelState = { ...listed, elements: { ...listed.elements, legend } };
  /** The same model as it printed before views read the class: every generic type names a class no discipline lists. */
  const old: ModelState = { ...now, elements: Object.fromEntries(Object.entries(now.elements).map(([id, e]) => [id, e.kind === "part_type" && e.definition.source.kind === "ifc" ? { ...e, definition: { ...e.definition, source: { ...e.definition.source, entity: "IfcNoSuchThing" } } } : e])) as ModelState["elements"] };
  const REACHED: readonly (readonly [string, boolean])[] = [...PAGES.map(([id, , , reached]) => [id, reached] as const), ["page-legend", true], ["page-where", true]];
  const sheets = REACHED.map(([id]) => id);
  const sha512 = (bytes: Uint8Array) => contentDigestOfSync(bytes, "sha512");

  it("prints as before in the copy that stands in for the old look", () => {
    for (const name of GENERIC) expect([name, inInk(old, "page-arch-view", el(name).id), inInk(old, "page-any-view", el(name).id)]).toEqual([name, false, true]);
  });

  withMlDsa("still verifies from its saved files, and lists only the pages that now print differently", async () => {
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
      const changed = REACHED.filter(([, reached]) => reached).map(([id]) => id);
      expect(recordSetChanges(now, manifest).map((s) => [s.sheetId, s.status])).toEqual(REACHED.map(([id, reached]) => [id, reached ? "changed" : "matches"]));
      expect(recordSetChanges(old, manifest).every((s) => s.status === "matches")).toBe(true);
      const reprint = await renderDrawingSet(now, { sheets, projectName: "x", title: "Record set", renderer: "test", noteFonts: nodeNoteFonts(), snapshotSha256: issued.snapshot.sha256 });
      expect(reprint.sheetPdfs.filter((p) => sha512(p.bytes) !== digests[p.sheetId]).map((p) => p.sheetId)).toEqual(changed);

      // The saved files alone still verify: the pages hash to what was signed, and nothing here redraws them.
      const measured = Object.fromEntries(await Promise.all(issued.sheetFiles.map(async (f) => [f.sheetId, sha512(await readFile(path.join(dir, f.name)))] as const)));
      const trustedKeys = [{ subject: signer.subject, keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) }];
      const read = async (name: string): Promise<unknown> => JSON.parse(await readFile(path.join(dir, name), "utf8"));
      expect(await verifyRecordSet(await read("manifest.json"), measured, await read("signature.json"), { trustedKeys })).toMatchObject({ status: "signed", changedPages: [] });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
