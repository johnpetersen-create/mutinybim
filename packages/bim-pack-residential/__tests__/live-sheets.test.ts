// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import {
  asElementId, asRevision, buildSheetSceneFor, elementsOfKind, executeCommand, findImpactedSheets,
  sceneToSvg, sheetProof, withUpgradePolicy, type BimElement, type Component, type ModelState, type UnitSystem,
} from "@permitzip/bim-kernel";
import { CALC_SHEET_POINT, type CalcSheetSpec } from "@permitzip/bim-kernel/calc-sheets";
import { BLOCK_DEPENDENCY_POINT, WHOLE_MODEL_READ_SCOPE, type PackRefusal } from "@permitzip/bim-pack/runtime";
import { installedFirstPartyPacks, PackSet, withPackSet } from "@permitzip/bim-pack";
import { createAddOnPreviewModel } from "@permitzip/bim-first-party/add-on-preview";
import {
  addOnPack, computeMasterTakeoff, ENERGY_REMODEL_CALC_ID, ENERGY_REMODEL_PARAM, energyUaDeterminationInputs,
  MASTER_TAKEOFF_READ, RESIDENTIAL_PARAM, RESIDENTIAL_SCREENING_SHEET, RESIDENTIAL_TAKEOFF_SHEET,
  residentialScreeningSheetSpec, residentialTakeoffSheetSpec,
} from "../src";

const packs = PackSet.create([...installedFirstPartyPacks(), addOnPack]);
const cottage = (unitSystem: UnitSystem = "imperial") =>
  createAddOnPreviewModel("residential-sheets", { optIn: [addOnPack], unitSystem });
const sheet = "res-sheet";
const draw = (model: ModelState) => sceneToSvg(buildSheetSceneFor(model, sheet, { projectName: "Cottage" }));
const spec = (result: CalcSheetSpec | PackRefusal) => {
  if ("refused" in result) throw new Error(result.refused);
  return result;
};
const sections = (result: CalcSheetSpec | PackRefusal) => spec(result).sections ?? [];
const screening = (model: ModelState) => sections(residentialScreeningSheetSpec(model));
const change = (model: ModelState, ...items: BimElement[]): ModelState => ({
  ...model, revision: asRevision(model.revision + 1),
  elements: { ...model.elements, ...Object.fromEntries(items.map((item) => [item.id, item])) },
});
function recordStudy(model: ModelState) {
  const applied = withUpgradePolicy(() => true, () => executeCommand(model, {
    type: "record_determination", determinationId: "study", subject: { kind: "model" }, key: ENERGY_REMODEL_CALC_ID, value: "pass",
    inputs: [...energyUaDeterminationInputs(model, { climateZone: "4C" })], reasoning: "Cottage envelope study.",
    decidedBy: "Modeler", confidence: "high",
  }));
  if (!applied.ok) throw new Error(applied.error.message);
  return applied.model;
}
const frame = (type: "floor" | "wall", host: string): Component => ({
  id: asElementId(type), kind: "component", classId: `struct.${type}_framing`, category: `${type}_framing`,
  version: 1, authoredRev: {}, typeName: type, position: { x: 0, y: 0 }, size: { x: 1, y: 1 }, rotationDeg: 0, height: 1,
  values: type === "floor" ? { "struct.floor_framing_floor_id": host, "struct.floor_joist_spacing_mm": 400 }
    : { "struct.framing_wall_id": host, "struct.framing_stud_spacing_mm": 400, "struct.framing_stud_size": "2x6",
      "struct.framing_top_plates": 2, "struct.framing_bearing": false },
});

it("does not report whole-house quantities or screening on a partial model, even with a complete scope", () => withPackSet(packs, () => {
  const partial: ModelState = { ...cottage(), partialRead: true };
  for (const answer of [
    MASTER_TAKEOFF_READ.run(partial, {}, WHOLE_MODEL_READ_SCOPE),
    RESIDENTIAL_TAKEOFF_SHEET.build(partial, {}),
    RESIDENTIAL_SCREENING_SHEET.build(partial, {}),
  ]) expect(answer).toMatchObject({ refused: expect.stringContaining("whole model") });
}));

it.each(["imperial", "metric"] as const)("prints both live blocks cleanly on %s RES-101", (units) => withPackSet(packs, () => {
  const model = cottage(units);
  const svg = draw(model);
  expect(svg).toMatch(/Lap siding planks/i);
  expect(svg).toMatch(/SHA-384 fingerprint/i);
  expect(sheetProof(model, sheet).findings).toEqual([]);
  if (units === "metric") {
    expect(screening(model).find((s) => s.title === "Total UA")?.rows).toEqual([["23.27", "25.02", "W/K", "Complete"]]);
    const rows = sections(residentialTakeoffSheetSpec(model)).flatMap((s) => s.rows);
    expect(rows).toContainEqual(["interiors", "Interior ceiling finish paint", "6.057", "7.571", "L"]);
  }
}));

it("refuses omitted and partial scopes and hands retained sets to Structural exactly once", () => withPackSet(packs, () => {
  const base = cottage("metric");
  const [south, east] = elementsOfKind(base.elements, "wall");
  if (!south || !east) throw new Error("Missing cottage walls");
  const model = change(base,
    { ...south, phaseCreated: "phase-existing" },
    { ...east, phaseCreated: "phase-existing", phaseDemolished: "phase-new", values: { [ENERGY_REMODEL_PARAM.existingYearBuilt]: 1965 } },
    frame("wall", "res-wall-w"), frame("floor", "res-deck-1"),
    { ...frame("wall", "res-wall-n"), id: asElementId("old"), phaseDemolished: "phase-new" },
  );
  for (const scope of [undefined, { complete: false, holdsAll: () => true }]) {
    expect(MASTER_TAKEOFF_READ.run(model, {}, scope)).toMatchObject({ refused: expect.stringContaining("whole model") });
  }
  const result = computeMasterTakeoff(model);
  expect(MASTER_TAKEOFF_READ.run(model, {}, WHOLE_MODEL_READ_SCOPE)).toEqual(result);
  const { ownedSets, lines, missing } = result.structuralHandoff;
  expect(ownedSets).toEqual([
    { id: "floor", classId: "struct.floor_framing", hostId: "res-deck-1" },
    { id: "wall", classId: "struct.wall_framing", hostId: "res-wall-w" },
  ]);
  expect(lines.filter((l) => l.group === "sheathing")).toHaveLength(2);
  expect(missing.length).toBeGreaterThan(0);
  expect(result.rows.some((r) => /joists_and_rim|beam_sticks|decks:posts|sheathing|trusses/.test(r.assemblyKey))).toBe(false);
  expect(result.rows.some((r) => r.assemblyKey === "decks:decking_boards")).toBe(true);
  const tables = sections(residentialTakeoffSheetSpec(model));
  expect(tables.filter((s) => s.rows.length).map((s) => s.title)).toEqual(expect.arrayContaining([
    "Demolition (demo)", "Tie-ins (tie_in)", "New residential materials (new)", "Structural wood framing & panels", "Hazmat notices",
  ]));
  expect(JSON.stringify(tables)).not.toMatch(/\b(?:ft2?|sf|lf|yd3|gal|lb)\b|\bin\./i);
  expect(JSON.stringify(tables)).toContain("m2");
}));

it("refuses a missing subject and unsafe dimensions", () => withPackSet(packs, () => {
  const model = cottage();
  expect(residentialTakeoffSheetSpec(model, { subjectId: asElementId("gone") })).toHaveProperty("refused");
  const [wall] = elementsOfKind(model.elements, "wall");
  if (!wall) throw new Error("Missing wall");
  const page = model.elements[sheet];
  if (page?.kind !== "sheet") throw new Error("Missing sheet");
  const deleted = change(model, { ...page, deleted: true });
  for (const build of [residentialTakeoffSheetSpec, residentialScreeningSheetSpec]) {
    expect(build(deleted, { subjectId: page.id })).toHaveProperty("refused");
  }
  const bad = change(model, { ...wall, values: { ...wall.values, [RESIDENTIAL_PARAM.claddingExposureMm]: 0.01 } });
  expect(residentialTakeoffSheetSpec(bad)).toMatchObject({ refused: expect.stringContaining("units") });
}));

it("shows all four rule outcomes and never passes an empty scope", () => withPackSet(packs, () => {
  const model = cottage();
  const report = spec(residentialScreeningSheetSpec(model));
  const rows = report.sections?.find((s) => s.headers[0] === "Rule")?.rows ?? [];
  expect(rows).toHaveLength(18);
  for (const input of report.inputs) {
    const matches = rows.filter((r) => r[1] === input.label.toLowerCase());
    expect(matches.length).toBeGreaterThan(0);
    expect(input.bind).toMatchObject({ value: matches.length });
  }
  const empty = screening({ ...model, elements: {} }).find((s) => s.headers[0] === "Rule");
  expect(empty?.rows.filter((row) => row[1] === "not checked")).toHaveLength(18);
}));

it("tracks a recorded UA fingerprint and a subsequent envelope change", () => withPackSet(packs, () => {
  const model = cottage();
  const state = (m: ModelState) => screening(m).flatMap((s) => s.rows).find((row) => row[0] === "SHA-384 fingerprint")?.[1];
  expect(state(model)).toBe("not recorded");
  const recorded = recordStudy(model);
  expect(state(recorded)).toBe("current");
  const [study] = elementsOfKind(recorded.elements, "determination");
  if (!study) throw new Error("Missing UA determination");
  const conflicting = change(recorded, {
    ...study, id: asElementId("fail"), determination: { ...study.determination, value: "fail" },
  });
  expect(state(conflicting)).toBe("current");
  expect(screening(conflicting).flatMap((s) => s.rows)).toContainEqual(["Recorded UA pass", "No"]);
  const [wall] = elementsOfKind(model.elements, "wall");
  if (!wall) throw new Error("Missing wall");
  const stale = change(recorded, { ...wall, values: { ...wall.values, "architecture.thermal_transmittance": 0.7 } });
  expect(state(stale)).toBe("stale");
  expect(JSON.stringify(screening(stale))).toContain("no longer match");
  expect(findImpactedSheets(recorded, stale).map((s) => s.sheetId)).toContain(sheet);
  expect(draw(stale)).not.toEqual(draw(recorded));
}));

it("registers both templates with matching dependencies", () => withPackSet(packs, () => {
  const model = cottage();
  for (const template of [RESIDENTIAL_TAKEOFF_SHEET, RESIDENTIAL_SCREENING_SHEET]) {
    expect(packs.items(CALC_SHEET_POINT)).toContain(template);
    const dep = packs.items(BLOCK_DEPENDENCY_POINT).find((d) => d.id === template.id);
    const out = new Set<ReturnType<typeof asElementId>>();
    const opts = { calc: template.id };
    expect(dep?.collect(model.elements, asElementId("L1"), out, opts)).toBe(true);
    expect(out).toEqual(new Set(spec(template.build(model, {})).reads));
    const candidate = frame("wall", "res-wall-w");
    expect(template.additionalReads?.(model, {})(candidate)).toBe(true);
    // A plain field on the same wall must not acquire every residential dependency.
    const field = new Set<ReturnType<typeof asElementId>>();
    expect(dep?.collect(model.elements, asElementId("res-wall-w"), field)).toBe(false);
    expect(field.size).toBe(0);
    expect(dep?.couldRead?.(model.elements, asElementId("res-wall-w"), candidate)).toBe(false);
    expect(dep?.couldRead?.(model.elements, asElementId("res-wall-w"), candidate, opts)).toBe(true);
    expect(dep?.couldRead?.(model.elements, asElementId(sheet), candidate)).toBe(false);
    expect(dep?.couldRead?.(model.elements, asElementId("L1"), candidate, opts)).toBe(true);
  }
}));

it("honors disabled and informational checks and retains real warnings about missing clear openings", () => withPackSet(packs, () => {
  const model = cottage();
  const saved = executeCommand(model, {
    type: "save_catalog_entry", entry: { type: "lint_settings", name: "Project", rules: {
      "residential.exterior_opening_bounds": { enabled: false },
      "residential.deck_ledger_flashing": { severity: "info" },
    } },
  });
  if (!saved.ok) throw new Error(saved.error.message);
  const windows = elementsOfKind(saved.model.elements, "opening").filter((el) => el.openingType === "window");
  const incomplete = change(saved.model, ...windows.map((op) => ({
    ...op, values: { [RESIDENTIAL_PARAM.isEgressOpening]: true, [RESIDENTIAL_PARAM.roomId]: "res-room-bed" },
  })));
  const rules = screening(incomplete).find((s) => s.headers[0] === "Rule")?.rows;
  const status = (id: string) => rules?.find((row) => row[0] === "residential." + id)?.[1];
  expect(status("exterior_opening_bounds")).toBe("not checked");
  expect(status("deck_ledger_flashing")).toBe("not checked");
  expect(status("egress_window")).toBe("warning");
  expect(status("crawlspace_ventilation")).toBe("not checked");
}));

it("redraws on addition, modification and deletion of every material or screening input", () => withPackSet(packs, () => {
  const model = cottage();
  const [wall] = elementsOfKind(model.elements, "wall");
  const [room] = elementsOfKind(model.elements, "room");
  const [opening] = elementsOfKind(model.elements, "opening");
  const [slab] = elementsOfKind(model.elements, "slab");
  const roof = model.elements["res-roof-1"];
  if (!wall || !room || !opening || !slab || !roof) throw new Error("Incomplete cottage");
  const ceiling: BimElement = {
    kind: "ceiling", id: asElementId("ceiling"), version: 1, authoredRev: {}, classId: "arch.ceiling",
    levelId: asElementId("L1"), outline: room.outline, form: "flat", heightMm: 2500, values: { "architecture.r_value": 10 },
  };
  const type: BimElement = { kind: "element_type", id: asElementId("type"), version: 1, authoredRev: {}, name: "Envelope",
    values: { [ENERGY_REMODEL_PARAM.climateZone]: "4C" } };
  const typed = change(model, { ...wall, typeId: type.id });
  const [record] = elementsOfKind(recordStudy(model).elements, "determination");
  if (!record) throw new Error("Missing study");
  const fixtures: [ModelState, BimElement, BimElement][] = [
    [model, wall, { ...wall, height: 3500 }],
    [model, opening, { ...opening, width: 780 }],
    [model, slab, { ...slab, values: { ...slab.values, "residential.ledger_flashing_specified": true } }],
    [model, roof, { ...roof, phaseDemolished: "phase-new" }],
    [model, ceiling, { ...ceiling, values: { "architecture.r_value": 14 } }],
    [model, room, { ...room, values: { [RESIDENTIAL_PARAM.isSleepingRoom]: false } }],
    [model, frame("wall", wall.id), frame("wall", "res-wall-e")],
    [typed, type, { ...type, values: { [ENERGY_REMODEL_PARAM.climateZone]: "5A" } }],
    [model, record, { ...record, determination: { ...record.determination, inputs: [] } }],
  ];
  for (const [base, item, edited] of fixtures) {
    const elements = { ...base.elements };
    delete elements[item.id];
    const absent = { ...base, elements };
    const added = change(absent, item);
    const modified = change(added, { ...edited, version: item.version + 1 });
    const removed = { ...absent, revision: asRevision(modified.revision + 1) };
    for (const template of [RESIDENTIAL_TAKEOFF_SHEET, RESIDENTIAL_SCREENING_SHEET]) {
      const dep = packs.items(BLOCK_DEPENDENCY_POINT).find((d) => d.id === template.id);
      const ids = new Set<ReturnType<typeof asElementId>>();
      dep?.collect(added.elements, wall.id, ids, { calc: template.id });
      expect(ids.has(item.id)).toBe(true);
      expect(template.additionalReads?.(absent, {})(item)).toBe(true);
      expect(dep?.couldRead?.(absent.elements, wall.id, item, { calc: template.id })).toBe(true);
    }
    for (const [before, after] of [[absent, added], [added, modified], [modified, removed]] as const) {
      const impacted = findImpactedSheets(before, after, undefined, { sheetId: sheet, verifyWithSceneDiff: true });
      expect({ kind: item.kind, sheets: impacted.map((s) => s.sheetId), changed: draw(before) !== draw(after) })
        .toEqual({ kind: item.kind, sheets: [sheet], changed: true });
    }
  }
}), 60_000);

it("does not pass a whole rule when one applicable exterior wall has no distance", () => withPackSet(packs, () => {
  const model = cottage();
  const walls = Object.values(model.elements).filter(w => w.kind === "wall");
  const checked = walls.map(w => ({ ...w, values: { ...w.values, [ENERGY_REMODEL_PARAM.fireSeparationDistanceMm]: 6500 } }));
  const complete = change(model, ...checked);
  const status = (m: ModelState) => screening(m).flatMap(s => s.rows).find(row => row[0] === "residential.property_line_separation");
  expect(status(complete)?.[1]).toBe("pass");
  const west = model.elements["res-wall-w"];
  if (!west || west.kind !== "wall") throw Error("Missing exterior wall");
  const values = { ...west.values };
  delete values[ENERGY_REMODEL_PARAM.fireSeparationDistanceMm];
  const mixed = change(complete, { ...west, values });
  expect(status(mixed)?.[1]).toBe("not checked");
  expect(status(mixed)?.[3]).toMatch(/1 unchecked/);
}));

it("counts only the replacement framing on a wall with a demolished set", () => withPackSet(packs, () => {
  const wall = frame("wall", "res-wall-w");
  const old = { ...wall, id: asElementId("old"), phaseDemolished: "phase-new" };
  const model = cottage();
  const single = computeMasterTakeoff(change(model, wall)).structuralHandoff;
  expect(single.lines.length).toBeGreaterThan(0);
  for (const items of [[old, wall], [wall, old]]) {
    expect(computeMasterTakeoff(change(model, ...items)).structuralHandoff).toEqual(single);
  }
}));
