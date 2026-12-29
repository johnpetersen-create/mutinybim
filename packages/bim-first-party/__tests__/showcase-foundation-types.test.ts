/**
 * @jest-environment node
 *
 * Showcase S-527: foundation types read from the model. Each schedule row is a type, the plan marks are the
 * type marks, the quantity summary adds every placed instance, and the sheet prints it all in the
 * engineer's own words (reinforcement as typed, pier notes line for line).
 */
import { drawingCaps, buildSheetSceneFor, evaluateScheduleV2, executeCommand, fieldProviderRegistry, measureElement, sceneToSvg, sheetProof, type ModelState, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { buildRowSet } from "@permitzip/bim-kernel/schedules";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { CONCRETE_QUANTITY_SUMMARY, PAD_FOOTING_SCHEDULE, PIER_SCHEDULE, foundationDisplayMark } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { FOUNDATION_TYPES_ELEMENTS as E, onlyDemonstrationTypes, FOUNDATION_TYPES_GROUP, FOUNDATION_TYPES_PIER_NOTES, FOUNDATION_TYPES_SHEET } from "../src/seed/showcase-foundation-types";
import { installFirstPartyAddOns } from "../src";

beforeAll(() => installFirstPartyAddOns());

const model: ModelState = createShowcaseDemoModel("showcase-s527");
const tag = (id: string) => foundationDisplayMark(model.elements, model.elements[id]!);
const rows = (def: ScheduleDefinitionV2) =>
  withModelStatePacks(model, () => {
    const set = buildRowSet(model, def, { viewId: "v", revision: model.revision, registry: fieldProviderRegistry() });
    return { set, result: evaluateScheduleV2(set, def) };
  });
const vol = (ids: readonly string[]) => ids.reduce((s, id) => s + (measureElement(model.elements, model.elements[id]!)?.values["qto.volume"] ?? 0), 0);

describe("Showcase S-527", () => {
  it("tags every footing with its type's mark", () => {
    for (const id of E.pads) expect(tag(id)).toBe("F5.0");
    expect(tag(E.alternate)).toBe("F5.0A");
    expect(tag(E.strip)).toBe("CF3.0-1.5");
    expect(tag(E.pedestal)).toBe("PD1");
    for (const id of E.piers) expect(tag(id)).toBe("P1");
  });

  it("shows one pad row per type: four pads, two rows", () => {
    expect(rows(onlyDemonstrationTypes(PAD_FOOTING_SCHEDULE)).result.elementIds).toHaveLength(2);
  });

  it("adds every instance in the quantity summary, checked against independent arithmetic", () => {
    const FT = 304.8;
    const IN = 25.4;
    const pads = (3 * 5 * FT * 5 * FT * 18 * IN + 5 * FT * 5 * FT * 24 * IN) / 1e9;
    expect(vol([...E.pads, E.alternate])).toBeCloseTo(pads, 6);
    const piers = (2 * Math.PI * (12 * IN) ** 2 * 36 * IN) / 1e9;
    expect(vol(E.piers)).toBeCloseTo(piers, 6);
    expect(vol([E.pedestal])).toBeCloseTo((24 * IN) ** 2 * 30 * IN / 1e9, 6);
    const scoped = { ...CONCRETE_QUANTITY_SUMMARY, filters: [...CONCRETE_QUANTITY_SUMMARY.filters, { path: "group_id", op: "equals" as const, value: FOUNDATION_TYPES_GROUP }] };
    const summary = rows(scoped);
    // One row per concrete type (pads, continuous, pedestals, piers) and the empty grand-total row.
    expect(summary.result.elementIds.map((ids) => ids.length).sort()).toEqual([0, 1, 1, 1, 2, 4]);
    const text = JSON.stringify(summary.result);
    for (const g of ["PAD FOOTINGS", "CONTINUOUS FOOTINGS", "PILE CAPS", "PEDESTALS", "PIERS"]) expect(text).toContain(g);
  });

  it("prints the schedules, the typed reinforcement and the pier notes on the sheet", () => {
    const svg = sceneToSvg(buildSheetSceneFor(model, FOUNDATION_TYPES_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(sheetProof(model, FOUNDATION_TYPES_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
    for (const s of ["PAD FOOTING SCHEDULE", "PIER SCHEDULE", "CONCRETE QUANTITY SUMMARY", "T&amp;B EW", "OC EW", "PIER DIAMETER", "PENTR", "5'-0\" X 5'-0\"".replace(/"/g, "&quot;"), ...FOUNDATION_TYPES_PIER_NOTES.map((n) => n.replace("&", "&amp;"))]) expect(svg).toContain(s);
  });

  it("prints in metric after switching units", () => {
    const metric = executeCommand(model, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
    if (!metric.ok) throw new Error(metric.error.message);
    const svg = sceneToSvg(buildSheetSceneFor(metric.model, FOUNDATION_TYPES_SHEET, { projectName: "Showcase" })).replace(/\u00a0/g, " ");
    expect(svg).toContain(drawingCaps("mm"));
    for (const row of ["#6 @ 304.8 mm OC EW", "#7 @ 304.8 mm OC EW", "#6 @ 304.8 mm T&amp;B EW", "#3 AT 304.8 mm OC"]) expect(svg).toContain(row);
    expect(sheetProof(metric.model, FOUNDATION_TYPES_SHEET, { projectName: "Showcase" }).findings).toEqual([]);
  });
});

describe("the pier schedule", () => {
  it("lists the pier type and reads its typed penetration and ties", () => {
    const r = rows(onlyDemonstrationTypes(PIER_SCHEDULE));
    expect(r.result.elementIds).toHaveLength(1);
    expect(JSON.stringify(r.set.values.get("ties"))).toContain("#3 AT 12");
  });
});
