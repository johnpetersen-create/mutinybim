/**
 * @jest-environment node
 *
 * Every foundation is drawn with a type, so it prints a type mark and is a row of a type schedule from the moment it
 * exists: a footing, a pile cap, a pedestal, a pier and a pile. Nothing below grade is modeled with no type.
 *
 * Fails on the code before it: a footing drawn with no type named none, so it printed no type mark and no schedule row.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildRowSet } from "@permitzip/bim-kernel/schedules";
import { PackSet, withModelStatePacks, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK } from "@permitzip/bim-pack-architecture";
import { evaluateScheduleV2, fieldProviderRegistry, scheduleTemplatesOf, tagLines, tagStyleCategoryOf, type BimElement, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { STRUCTURAL_PACK } from "../src/pack";
import { Log, twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { CONCRETE_QUANTITY_SUMMARY, CONTINUOUS_FOOTING_SCHEDULE, FND_KEYS as K, PAD_FOOTING_SCHEDULE, PILE_CAP_SCHEDULE, PIER_SCHEDULE, foundationDisplayMark, foundationFamilyOf, foundationMarkOf, foundationTypeOf, foundationTypes, proposeFoundationTypes } from "../src/foundation-types";
import { FOOTING_SCHEDULE, PEDESTAL_SCHEDULE, STRUCTURAL_SCHEDULE_TEMPLATES } from "../src";

installFirstPartyAddOns();

/** The pack set a host binds to a model: drawing runs inside it, so what the structural pack finishes on a drawn element applies. */
const inPack = <T,>(fn: () => T): T => withPackSet(PackSet.create([ARCHITECTURE_PACK, STRUCTURAL_PACK]), fn);
const test = (name: string, fn: () => void) => it(name, () => inPack(fn));

const FT = 304.8;
const IN = 25.4;

function draw(m: Log, id: string, classId: string, category: string, size: { widthMm: number; depthMm?: number }, values: Record<string, string | number> = {}, extra: Record<string, unknown> = {}) {
  m.ok({
    type: "create_element",
    elementId: id,
    levelId: "L1",
    kind: "component",
    category,
    classId,
    placement: { kind: "point", position: { x: 0, y: 0 } },
    size,
    values,
    ...extra,
  } as never);
}
const pad = (m: Log, id: string, side: number, values: Record<string, string | number> = {}) => draw(m, id, "struct.footing_pad", "footing", { widthMm: side, depthMm: side }, values);
const el = (m: Log, id: string): BimElement => m.head.elements[id] as BimElement;
const typeOf = (m: Log, id: string) => foundationTypeOf(m.head.elements, el(m, id));
const marks = (m: Log) => foundationTypes(m.head.elements).map((t) => foundationMarkOf(t)).sort();
const rows = (m: Log, def: ScheduleDefinitionV2) =>
  withModelStatePacks(m.head, () => {
    const set = buildRowSet(m.head, def, { viewId: "v", revision: m.head.revision, registry: fieldProviderRegistry() });
    return { set, result: evaluateScheduleV2(set, def) };
  });

describe("a footing drawn with no type names one", () => {
  test("gets the type its size gives it, in the same edit", () => {
    const m = twoLevels("auto-pad");
    pad(m, "f1", 5 * FT, { "struct.footing_thickness_mm": 18 * IN });
    expect(typeOf(m, "f1")).not.toBeNull();
    expect(foundationMarkOf(typeOf(m, "f1") as BimElement)).toBe("F5.0");
    expect(foundationFamilyOf(typeOf(m, "f1") as BimElement)).toBe("pad");
    expect(foundationDisplayMark(m.head.elements, el(m, "f1"))).toBe("F5.0");
  });

  test("a generated type never occupies the id reserved for the new instance", () => {
    const m = twoLevels("auto-id-collision");
    pad(m, "fnd-type-f5-0", 5 * FT);
    const t = typeOf(m, "fnd-type-f5-0");
    expect(t?.kind).toBe("element_type");
    expect(t?.id).not.toBe("fnd-type-f5-0");
    expect(marks(m)).toEqual(["F5.0"]);
  });

  it.each(["manual", "design", "model"])("size alone cannot assign a %s type's reinforcement", (source) => inPack(() => {
    const m = twoLevels("auto-rebar");
    m.ok({ type: "create_element_type", typeId: "reinforced", name: "Engineered", classId: "struct.foundation_type", forKinds: ["component"], values: {
      [K.family]: "pad", [K.mark]: "F5.0", [K.widthMm]: 5 * FT, [K.depthMm]: 5 * FT, [K.source]: source,
      "struct.footing_thickness_mm": 18 * IN, [K.bottomReinf]: "#6 @ 8 in",
    } });
    pad(m, "new", 5 * FT, { "struct.footing_thickness_mm": 18 * IN });
    const t = typeOf(m, "new");
    expect(t).not.toBeNull();
    expect(t?.id).not.toBe("reinforced");
    expect(t?.values?.[K.bottomReinf]).toBeUndefined();
    pad(m, "deeper", 5 * FT, { "struct.footing_thickness_mm": 24 * IN, [K.mark]: "F5.0" });
    expect(typeOf(m, "deeper")?.id).not.toBe("reinforced");
    expect(typeOf(m, "deeper")?.values?.[K.bottomReinf]).toBeUndefined();
    draw(m, "explicit", "struct.footing_pad", "footing", { widthMm: 5 * FT, depthMm: 5 * FT }, {}, { typeId: "reinforced" });
    expect(typeOf(m, "explicit")?.id).toBe("reinforced");
  }));

  test("is one undo: the type goes with the footing", () => {
    const m = twoLevels("auto-undo");
    pad(m, "f1", 5 * FT);
    expect(foundationTypes(m.head.elements)).toHaveLength(1);
    m.ok({ type: "undo", revision: m.log[m.log.length - 1]?.revision ?? 0 });
    expect(foundationTypes(m.head.elements)).toHaveLength(0);
    expect(m.head.elements["f1"]).toBeUndefined();
  });

  test("shares one type among footings of the same size, and makes a new one for another thickness", () => {
    const m = twoLevels("auto-share");
    for (let i = 0; i < 6; i++) pad(m, `a${i}`, 5 * FT, { "struct.footing_thickness_mm": 18 * IN });
    pad(m, "thick", 5 * FT, { "struct.footing_thickness_mm": 24 * IN });
    pad(m, "big", 6 * FT, { "struct.footing_thickness_mm": 24 * IN });
    expect(marks(m)).toEqual(["F5.0", "F5.0A", "F6.0"]);
    expect(typeOf(m, "a0")?.id).toBe(typeOf(m, "a5")?.id);
    expect(typeOf(m, "thick")?.id).not.toBe(typeOf(m, "a0")?.id);
    expect(rows(m, PAD_FOOTING_SCHEDULE).result.elementIds).toHaveLength(3);
  });

  test("changes nothing about the footing it names: the type states what is already drawn", () => {
    const m = twoLevels("auto-geometry");
    pad(m, "f1", 5 * FT, { "struct.footing_thickness_mm": 20 * IN });
    const t = typeOf(m, "f1") as BimElement;
    expect((t as { values: Record<string, unknown> }).values["struct.footing_thickness_mm"]).toBe(20 * IN);
    expect((el(m, "f1") as { size: { x: number } }).size.x).toBe(5 * FT);
    // The migration preview has nothing left to propose for it.
    expect(proposeFoundationTypes(m.head.elements)).toEqual([]);
  });

  test("takes its mark from its size, not from one typed on the element, and never writes reinforcement", () => {
    const m = twoLevels("auto-own-mark");
    pad(m, "f1", 5 * FT, { mark: "FV-S2", "struct.footing_thickness_mm": 18 * IN });
    const t = typeOf(m, "f1") as BimElement;
    expect(foundationMarkOf(t)).toBe("F5.0");
    expect(foundationDisplayMark(m.head.elements, el(m, "f1"))).toBe("F5.0");
    expect((t as { values: Record<string, unknown> }).values[K.topReinf]).toBeUndefined();
    expect((t as { values: Record<string, unknown> }).values[K.bottomReinf]).toBeUndefined();
  });

  test("two sizes given one mark still read as two sizes", () => {
    const m = twoLevels("auto-dup-mark");
    pad(m, "f1", 5 * FT, { mark: "F1", "struct.footing_thickness_mm": 18 * IN });
    pad(m, "f2", 6 * FT, { mark: "F1", "struct.footing_thickness_mm": 18 * IN });
    expect(marks(m)).toEqual(["F5.0", "F6.0"]);
  });

  test("leaves a type the drawing named alone", () => {
    const m = twoLevels("auto-explicit");
    m.ok({ type: "create_element_type", typeId: "mine", name: "Mine", classId: "struct.foundation_type", forKinds: ["component"], values: { [K.family]: "pad", [K.mark]: "MINE" } });
    draw(m, "f1", "struct.footing_pad", "footing", { widthMm: 5 * FT, depthMm: 5 * FT }, {}, { typeId: "mine" });
    expect(typeOf(m, "f1")?.id).toBe("mine");
    expect(marks(m)).toEqual(["MINE"]);
  });

  test("a strip footing takes a continuous type; with no stated thickness it counts up and invents no size", () => {
    const m = twoLevels("auto-strip");
    draw(m, "s1", "struct.footing", "footing", { widthMm: 30 * FT, depthMm: 2 * FT }, { "struct.footing_thickness_mm": 12 * IN });
    draw(m, "s2", "struct.footing", "footing", { widthMm: 40 * FT, depthMm: 3 * FT });
    expect(foundationFamilyOf(typeOf(m, "s1") as BimElement)).toBe("continuous");
    expect(foundationMarkOf(typeOf(m, "s1") as BimElement)).toBe("CF2.0-1.0");
    expect(foundationMarkOf(typeOf(m, "s2") as BimElement)).toBe("CF1");
    expect(rows(m, CONTINUOUS_FOOTING_SCHEDULE).result.elementIds).toHaveLength(2);
  });
});

describe("pile caps, pedestals, piers and piles", () => {
  test("a pile cap has its own family, a PC mark and its own schedule", () => {
    const m = twoLevels("auto-cap");
    draw(m, "pc1", "struct.pile_cap", "footing", { widthMm: 7 * FT, depthMm: 7 * FT }, { "struct.footing_thickness_mm": 36 * IN });
    draw(m, "pc2", "struct.pile_cap", "footing", { widthMm: 7 * FT, depthMm: 7 * FT }, { "struct.footing_thickness_mm": 36 * IN });
    draw(m, "pc3", "struct.pile_cap", "footing", { widthMm: 9 * FT, depthMm: 5 * FT }, { "struct.footing_thickness_mm": 48 * IN });
    expect(foundationFamilyOf(typeOf(m, "pc1") as BimElement)).toBe("pile_cap");
    expect(marks(m)).toEqual(["PC1", "PC2"]);
    expect(typeOf(m, "pc1")?.id).toBe(typeOf(m, "pc2")?.id);
    const r = rows(m, PILE_CAP_SCHEDULE);
    expect(r.result.elementIds).toHaveLength(2);
    expect(PILE_CAP_SCHEDULE.columns.map((c) => c.heading)).toEqual(["MARK", "L × B", "THICKNESS", "TOP REINF.", "BOTTOM REINF.", "NOTES"]);
    // Not a pad: a pad schedule lists none of them.
    expect(rows(m, PAD_FOOTING_SCHEDULE).result.elementIds).toHaveLength(0);
  });

  test("a pedestal and a round pier are typed; a pile is a pier with its length", () => {
    const m = twoLevels("auto-pier");
    draw(m, "pd", "struct.pedestal", "pedestal", { widthMm: 24 * IN, depthMm: 24 * IN }, { "struct.pedestal_height_mm": 36 * IN });
    draw(m, "pier", "struct.pedestal", "pedestal", { widthMm: 24 * IN, depthMm: 24 * IN }, { "struct.pedestal_height_mm": 36 * IN, "struct.pedestal_shape": "round" });
    draw(m, "pile", "struct.pile", "pile", { widthMm: 16 * IN, depthMm: 16 * IN }, { "struct.pile_length_mm": 40 * FT });
    expect(foundationFamilyOf(typeOf(m, "pd") as BimElement)).toBe("pedestal");
    expect(foundationFamilyOf(typeOf(m, "pier") as BimElement)).toBe("pier");
    expect(foundationFamilyOf(typeOf(m, "pile") as BimElement)).toBe("pier");
    const pileType = typeOf(m, "pile") as { values: Record<string, unknown> };
    expect(pileType.values[K.penetrationMm]).toBe(40 * FT);
    expect(pileType.values["struct.pile_length_mm"]).toBe(40 * FT);
    expect(rows(m, PIER_SCHEDULE).result.elementIds).toHaveLength(2);
    expect(PIER_SCHEDULE.name).toBe("PIER SCHEDULE");
  });

  test("the concrete quantity summary counts pile caps and piles in their own rows", () => {
    const m = twoLevels("auto-concrete");
    draw(m, "pc1", "struct.pile_cap", "footing", { widthMm: 7 * FT, depthMm: 7 * FT }, { "struct.footing_thickness_mm": 36 * IN });
    const text = JSON.stringify(rows(m, CONCRETE_QUANTITY_SUMMARY).set.values.get("type"));
    expect(text).toContain("PILE CAPS");
  });
});

describe("foundation schedules", () => {
  test("defaults to type schedules and the concrete summary", () => {
    const keys = STRUCTURAL_SCHEDULE_TEMPLATES.filter((row) => !row.item.deprecated).map((t) => t.item.key);
    for (const k of ["pad_footing_schedule", "continuous_footing_schedule", "pile_cap_schedule", "foundation_pedestal_schedule", "pier_schedule", "concrete_quantity_summary"]) expect(keys).toContain(k);
    expect(keys).not.toContain("footing_schedule");
    expect(keys).not.toContain("pedestal_schedule");
  });

  test("the published detail templates still resolve by ID and list each instance once", () => {
    const m = twoLevels("foundation-details");
    pad(m, "a", 5 * FT, { mark: "A" });
    pad(m, "b", 5 * FT, { mark: "B" });
    draw(m, "strip", "struct.footing_pad", "footing", { widthMm: 2 * FT, depthMm: 10 * FT });
    draw(m, "cap", "struct.pile_cap", "footing", { widthMm: 7 * FT, depthMm: 7 * FT }, { "struct.footing_thickness_mm": 36 * IN });
    draw(m, "pedestal", "struct.pedestal", "pedestal", { widthMm: 24 * IN, depthMm: 24 * IN }, { "struct.pedestal_height_mm": 36 * IN });
    draw(m, "pier", "struct.pedestal", "pedestal", { widthMm: 24 * IN, depthMm: 24 * IN }, { "struct.pedestal_height_mm": 36 * IN, "struct.pedestal_shape": "round" });
    draw(m, "pile", "struct.pile", "pile", { widthMm: 16 * IN, depthMm: 16 * IN }, { "struct.pile_length_mm": 40 * FT });

    expect(rows(m, PAD_FOOTING_SCHEDULE).result.elementIds).toEqual([[typeOf(m, "a")?.id]]);
    const templates = scheduleTemplatesOf();
    for (const [key, revision, definition, ids] of [
      ["footing_schedule", 4, FOOTING_SCHEDULE, ["a", "b", "cap", "strip"]],
      ["pedestal_schedule", 2, PEDESTAL_SCHEDULE, ["pedestal", "pier"]],
    ] as const) {
      const id = `struct:schedule_template:${key}`;
      expect(STRUCTURAL_SCHEDULE_TEMPLATES.find((row) => row.item.id === id)?.item).toMatchObject({ revision, deprecated: true, definition });
      const matches = templates.filter((template) => template.id === id);
      expect(matches).toHaveLength(1);
      const rowIds = rows(m, matches[0]!.definition).result.elementIds;
      expect(rowIds).toHaveLength(ids.length);
      for (const instance of ids) expect(rowIds).toContainEqual([instance]);
    }
  });

  test("keeps dimensions and reinforcement apart from concrete volume", () => {
    for (const d of [PAD_FOOTING_SCHEDULE, CONTINUOUS_FOOTING_SCHEDULE, PILE_CAP_SCHEDULE, PIER_SCHEDULE]) expect(d.columns.some((c) => c.kind === "field" && c.path.startsWith("qto."))).toBe(false);
    expect(CONCRETE_QUANTITY_SUMMARY.columns.some((c) => c.kind === "field" && c.path === "fnd.sum_volume")).toBe(true);
  });
});

describe("tagging", () => {
  test("a pile is tagged with the foundations and prints its type mark", () => {
    const m = twoLevels("auto-pile-tag");
    draw(m, "pl", "struct.pile", "pile", { widthMm: 400, depthMm: 400 }, { "struct.pile_length_mm": 40 * FT });
    const pile = m.head.elements["pl"]!;
    expect(tagStyleCategoryOf(m.head, pile)).toBe("footing");
    expect(tagLines(m.head, { elementId: "pl", template: "auto", leader: false })).toEqual(["P1"]);
  });
});
