/**
 * @jest-environment node
 *
 * #2346: one supplier submittal's bill lines against the selected parts and
 * types, and each line's stated catalog variant against its need at the
 * design condition. It reads only.
 */
import { commandSchema, componentCatalogDigest, executeCommand, submittalLineReview, withUpgradePolicy, type Actor, type BimElement, type Command, type ComponentCatalog, type ModelState, type SubmittalLineReviewInput } from "../src";
import { floor } from "./g7-fixtures";

const GC: Actor = { id: "user-gc", name: "Contractor PM", kind: "human" };

function run(m: ModelState, command: Record<string, unknown>): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, commandSchema.parse(command as Command), { actorId: GC.id, actor: GC, at: "2026-12-28T12:00:00.000Z" }));
  if (!r.ok) throw new Error(`${String(command.type)}: ${r.error.message}`);
  return r.model;
}

/** W-12 and W-13 are of type AH-1, W-14 of type PU-1. The submittal is offered for W-12 and W-13. */
function model(): ModelState {
  const m = floor("line-review");
  const elements: Record<string, BimElement> = { ...m.elements };
  const type = (id: string, name: string) => ({ id, kind: "element_type", version: 1, authoredRev: {}, name }) as unknown as BimElement;
  elements["AH-1"] = type("AH-1", "Air handler");
  elements["PU-1"] = type("PU-1", "Pump");
  for (const [wall, typeId] of [["W-12", "AH-1"], ["W-13", "AH-1"], ["W-14", "PU-1"]] as const) {
    const el = elements[wall];
    if (!el) throw new Error(`fixture ${wall} missing`);
    elements[wall] = { ...el, typeId } as unknown as BimElement;
  }
  return run({ ...m, elements }, {
    type: "add_submittal", submittalId: "SUB-1", title: "SUB-1 Air handlers", revision: "0",
    offeredFor: { elementIds: ["W-12", "W-13"] }, items: [{ id: "ahu", label: "Air handlers" }],
  });
}

const source = { id: "sheet", revision: "01", digest: "sha384:" + "1".repeat(96) };
const design = { mode: "heating", ambient: { value: -7, unit: "degC" }, inletTemperature: null, pressure: null } as const;
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "cat", revision: "01", variants: [
  { id: "std", componentId: "c", modelVariant: "standard", family: "air_treatment", ratings: [
    { id: "std-h", source: { ...source, sourceLine: "T2" }, metric: "heating_output", basis: "test", conditions: design, range: { unit: "kW", minimum: 24, typical: 25, maximum: 26 } },
  ] },
  { id: "compact", componentId: "c", modelVariant: "compact", family: "air_treatment", ratings: [
    { id: "cmp-h", source: { ...source, sourceLine: "T3" }, metric: "heating_output", basis: "test", conditions: { ...design, ambient: { value: 2, unit: "degC" } },
      range: { unit: "kW", minimum: 21, typical: 22, maximum: 23 }, testedExtent: { ambient: { lower: { value: -2, unit: "degC" }, upper: { value: 7, unit: "degC" } } } },
  ] },
  { id: "small", componentId: "c", modelVariant: "small", family: "air_treatment", ratings: [
    { id: "sm-h", source: { ...source, sourceLine: "T4" }, metric: "heating_output", basis: "test", conditions: design, range: { unit: "kW", minimum: 18, typical: 19, maximum: 20 } },
  ] },
] };
const pinned = { catalog, digest: componentCatalogDigest(catalog) };
const need = { metric: "heating_output", atLeast: { value: 22000, unit: "W" } } as const;

const review = (m: ModelState, extra: Partial<SubmittalLineReviewInput> & Pick<SubmittalLineReviewInput, "lines">) =>
  submittalLineReview(m.elements, { submittalId: "SUB-1", catalog: pinned, condition: design, ...extra });

describe("submittal line review (#2346)", () => {
  const m = model();

  it("reads each line against the selection the submittal record is offered for", () => {
    const r = review(m, { lines: [
      { id: "1", partIds: ["W-12"], typeId: "AH-1", variantId: "std", quantity: 1 },
      { id: "2", typeId: "PU-1", quantity: 1 },
      { id: "3", partIds: ["W-14"] },
    ] });
    expect(r.selection).toEqual({ partIds: ["W-12", "W-13"], typeIds: [], from: "submittal" });
    expect(r.lines.map((l) => [l.id, l.selection])).toEqual([["1", "matches_selection"], ["2", "not_in_selection"], ["3", "not_in_selection"]]);
    // W-13 is selected and no line names it.
    expect(r.selectionNotInBill).toEqual([{ selection: "selection_not_in_bill", ref: { partId: "W-13" }, label: expect.any(String) }]);
    expect(r.totals).toMatchObject({ lines: 3, matchesSelection: 1, notInSelection: 2, selectionNotInBill: 1 });
  });

  it("flags a part whose model type differs, an id the model doesn't have and a quantity that disagrees", () => {
    const r = review(m, { lines: [
      { id: "1", partIds: ["W-12", "W-13"], typeId: "PU-1", quantity: 3 },
      { id: "2", partIds: ["gone"] },
    ] });
    expect(r.lines[0]?.selection).toBe("not_in_selection");
    expect(r.lines[0]?.notes.join(" | ")).toMatch(/is AH-1 in the model, the line says PU-1/);
    expect(r.lines[0]?.notes).toContain("Quantity 3 for 2 named parts");
    expect(r.lines[1]?.notes).toEqual(["gone is not in the model"]);
  });

  it("a type-only line covers the selected parts of that type; a script may give its own selection", () => {
    const r = review(m, { lines: [{ id: "1", typeId: "AH-1" }] });
    expect(r.lines[0]?.selection).toBe("matches_selection");
    expect(r.selectionNotInBill).toEqual([]);
    const own = review(m, { selection: { typeIds: ["PU-1"] }, lines: [{ id: "1", typeId: "AH-1" }] });
    expect(own.selection.from).toBe("script");
    expect(own.lines[0]?.selection).toBe("not_in_selection");
    expect(own.selectionNotInBill).toEqual([{ selection: "selection_not_in_bill", ref: { typeId: "PU-1" }, label: "Pump" }]);
  });

  it("rates each stated variant at the design condition: meets, does not meet, outside the tested range, no rating", () => {
    const r = review(m, { lines: [
      { id: "meets", partIds: ["W-12"], variantId: "std", need },
      { id: "short", partIds: ["W-13"], variantId: "small", need },
      { id: "outside", partIds: ["W-13"], variantId: "compact", need },
      { id: "unknown", partIds: ["W-12"], variantId: "not-listed", need },
      { id: "no-need", partIds: ["W-12"], variantId: "std" },
      { id: "no-variant", partIds: ["W-12"], need },
    ] });
    const by = Object.fromEntries(r.lines.map((l) => [l.id, l.rating]));
    expect(by.meets).toMatchObject({ status: "meets", need: { atLeast: 22, atMost: null, unit: "kW" }, rated: { minimum: 24 } });
    expect(by.short).toMatchObject({ status: "does_not_meet", words: "rated 18 kW, needs at least 22 kW" });
    expect(by.outside).toMatchObject({ status: "outside_tested_range", catalogStatus: "outside_tested_extent" });
    expect(by.unknown).toMatchObject({ status: "no_rating", catalogStatus: "variant_not_in_catalog" });
    expect(by["no-need"]?.status).toBe("not_checked");
    expect(by["no-variant"]?.status).toBe("not_checked");
    expect(r.totals).toMatchObject({ meets: 1, doesNotMeet: 1, outsideTestedRange: 1, noRating: 1, notChecked: 2 });
  });

  it("reads no rating when the catalog has none at the design condition, and not_checked without a catalog", () => {
    const warm = review(m, { condition: { ...design, ambient: { value: 10, unit: "degC" } }, lines: [{ id: "1", partIds: ["W-12"], variantId: "std", need }] });
    expect(warm.lines[0]?.rating).toMatchObject({ status: "no_rating", catalogStatus: "conditions_differ" });
    const none = submittalLineReview(m.elements, { submittalId: "SUB-1", lines: [{ id: "1", partIds: ["W-12"], variantId: "std", need }] });
    expect(none.lines[0]?.rating.status).toBe("not_checked");
  });

  it("lists a cover that disagrees with the bill with both values and no winner", () => {
    const r = review(m, {
      lines: [{ id: "1", partIds: ["W-12"], variantId: "std", quantity: 1 }, { id: "2", partIds: ["W-13"], variantId: "compact", quantity: 1 }, { id: "3", partIds: ["W-13"] }],
      cover: { summary: "Two standard units", lines: [{ lineId: "1", variantId: "std" }, { lineId: "2", variantId: "std", quantity: 2 }, { lineId: "9" }] },
    });
    expect(r.coverSummary).toBe("Two standard units");
    expect(r.lines.map((l) => l.cover)).toEqual(["agrees", "disagrees", "not_on_cover"]);
    expect(r.coverDisagrees).toEqual([
      { lineId: "9", field: "line", cover: "listed", bill: "absent" },
      { lineId: "2", field: "variantId", cover: "std", bill: "compact" },
      { lineId: "2", field: "quantity", cover: "2", bill: "1" },
    ]);
    expect(r.totals.coverDisagrees).toBe(3);
  });

  it("refuses an unknown submittal, repeated line ids, a line naming nothing, and a changed catalog", () => {
    expect(() => submittalLineReview(m.elements, { submittalId: "nope", lines: [{ id: "1", typeId: "AH-1" }] })).toThrow(/No submittal nope/);
    expect(() => review(m, { lines: [{ id: "1", typeId: "AH-1" }, { id: "1", typeId: "AH-1" }] })).toThrow(/Two bill lines are both 1/);
    expect(() => review(m, { lines: [{ id: "1" }] })).toThrow(/names no part and no type/);
    expect(() => review(m, { catalog: { catalog, digest: "sha384:" + "2".repeat(96) }, lines: [{ id: "1", partIds: ["W-12"], variantId: "std", need }] })).toThrow(/exact retained revision/);
  });

  it("never substitutes the opposite endpoint or a typical rating for a missing bound", () => {
    const line = { id: "1", partIds: ["W-12"], variantId: "std" };
    const withBounds = (minimum: number | null, maximum: number | null) => {
      const variant = catalog.variants[0]!;
      const copy = { ...catalog, variants: [{ ...variant, ratings: [{ ...variant.ratings[0]!, range: { unit: "kW" as const, minimum, typical: 25, maximum } }] }] };
      return { catalog: { catalog: copy, digest: componentCatalogDigest(copy) } };
    };
    const ceiling = { metric: "heating_output", atMost: { value: 26, unit: "kW" } } as const;
    for (const [min, max, requirement] of [[null, 26, need], [24, null, ceiling], [null, null, need]] as const) {
      const r = review(m, { ...withBounds(min, max), lines: [{ ...line, need: requirement }] });
      expect(r.lines[0]?.rating).toMatchObject({ status: "no_rating", rated: { minimum: min, maximum: max } });
    }
    expect(review(m, { ...withBounds(null, 26), lines: [{ ...line, need: ceiling }] }).lines[0]?.rating.status).toBe("meets");
    expect(review(m, { ...withBounds(24, null), lines: [{ ...line, need }] }).lines[0]?.rating.status).toBe("meets");
    const target = { ...need, atMost: { value: 23, unit: "kW" } };
    expect(review(m, { ...withBounds(null, 26), lines: [{ ...line, need: target }] }).lines[0]?.rating.status).toBe("does_not_meet");
  });

  it("normalizes both sides of an inclusive pressure limit in the same units", () => {
    const condition = { ...design, mode: "delivery" as const, pressure: { value: 8.2, unit: "MPa" as const } };
    const variant = catalog.variants[0]!;
    const copy: ComponentCatalog = { ...catalog, variants: [{ ...variant, ratings: [{ ...variant.ratings[0]!, conditions: condition, metric: "pressure_drop", range: { unit: "MPa", minimum: null, typical: null, maximum: 8.2 } }] }] };
    const values = [{ value: 8.2, unit: "MPa" }, { value: 8200000, unit: "Pa" }, { value: 8199999.999999999, unit: "Pa" }];
    const r = review(m, {
      condition, catalog: { catalog: copy, digest: componentCatalogDigest(copy) },
      lines: values.map((atMost, i) => ({ id: String(i), typeId: "AH-1", variantId: "std", need: { metric: "pressure_drop", atMost } })),
    });
    expect(r.lines.map(l => l.rating.status)).toEqual(["meets", "meets", "does_not_meet"]);
  });

  it("checks the pinned catalog even when a variant has disappeared", () => {
    const removed = { ...catalog, variants: catalog.variants.slice(1) };
    expect(() => review(m, { catalog: { ...pinned, catalog: removed }, lines: [{ id: "1", typeId: "AH-1", variantId: "std", need }] })).toThrow(/exact retained revision/);
  });

  it("never claims a selection match for a short bill or overwrites conflicting covers", () => {
    const line = { id: "1", partIds: ["W-12", "W-13"], quantity: 1 };
    expect(review(m, { lines: [line] }).totals).toMatchObject({ matchesSelection: 0, notInSelection: 1 });
    expect(review(m, { lines: [{ id: "1", typeId: "AH-1", quantity: 1 }] }).totals).toMatchObject({ matchesSelection: 0, notInSelection: 1 });
    expect(review(m, { lines: [{ id: "1", typeId: "AH-1", quantity: 2 }] }).totals.matchesSelection).toBe(1);
    expect(() => review(m, { lines: [line], cover: { lines: [{ lineId: "1", quantity: 3 }, { lineId: "1", quantity: 1 }] } })).toThrow(/cover.*1/i);
    expect(() => review(m, { lines: [line], cover: { lines: [{ lineId: "1", quantity: -1 }] } })).toThrow(/quantity/);
  });

  it("keeps the known quantity when a split bill omits another quantity", () => {
    const extra = { id: "1", typeId: "AH-1", quantity: 3 };
    const missing = { id: "2", typeId: "AH-1" };
    for (const lines of [[extra, missing], [missing, extra]]) {
      expect(review(m, { lines }).totals.notInSelection).toBe(2);
    }
    expect(review(m, { lines: [{ ...extra, quantity: 1 }, missing] }).totals.notInSelection).toBe(0);
  });

  it("combines type-only quantities and accounts for selected units named separately", () => {
    const line = { id: "1", typeId: "AH-1", quantity: 1 };
    const other = { ...line, id: "2" };
    expect(review(m, { lines: [line, other] }).totals.matchesSelection).toBe(2);
    expect(review(m, { lines: [line, { ...other, partIds: ["W-12"] }] }).totals.matchesSelection).toBe(2);
    expect(review(m, { lines: [line, { ...other, quantity: 2 }] }).totals.notInSelection).toBe(2);
  });

  it("pins optional page digests and groups byte-identical pages within a single package", () => {
    const plain = review(m, { lines: [{ id: "1", partIds: ["W-12"], variantId: "std", need }] });
    expect(plain.pageDigests).toBeUndefined();

    const dCover = "sha384:" + "1".repeat(96);
    const dCurve = "sha512:" + "2".repeat(128);
    const withPages = review(m, {
      lines: [{ id: "1", partIds: ["W-12"], variantId: "std", need }],
      pages: [
        { documentId: "cover", page: 1, role: "cover", label: "Cover", digest: dCover },
        { documentId: "datasheet", page: 1, role: "datasheet", label: "Curve", digest: dCurve },
        { documentId: "appendix", page: 1, role: "datasheet", label: "Duplicate curve", digest: dCurve },
      ],
    });
    expect(withPages.pageDigests?.totals).toEqual({ pages: 3, uniqueDigests: 2, duplicatePages: 1, identicalGroups: 1 });
    expect(withPages.pageDigests?.identicalGroups).toEqual([
      {
        digest: dCurve,
        count: 2,
        pages: [
          { documentId: "datasheet", page: 1, label: "Curve", role: "datasheet" },
          { documentId: "appendix", page: 1, label: "Duplicate curve", role: "datasheet" },
        ],
      },
    ]);
    expect(() => review(m, {
      lines: [{ id: "1", partIds: ["W-12"], variantId: "std", need }],
      pages: [{ page: 1, digest: "sha1:" + "0".repeat(40) }],
    })).toThrow(/sha384, sha512 or sha256/);
  });

  it("never changes the model", () => {
    const before = JSON.stringify(m.elements);
    review(m, { lines: [{ id: "1", partIds: ["W-12"], variantId: "std", need }] });
    expect(JSON.stringify(m.elements)).toBe(before);
  });
});
