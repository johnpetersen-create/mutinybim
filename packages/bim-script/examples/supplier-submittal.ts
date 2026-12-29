// SPDX-License-Identifier: Apache-2.0
/**
 * Check one supplier submittal's lines against what the design selected and
 * against the catalog ratings at the design condition.
 *
 * The script places two air handlers of one type and a pump of another, and
 * logs a submittal offered for the two air handlers. The supplier's bill has
 * three lines: air handler AHU-1 as the standard variant, AHU-2 as the
 * compact variant, and a pump nobody selected for this submittal. The cover
 * calls AHU-2 the standard variant, so the cover and the bill disagree.
 *
 * documents.submittalLineReview reads it: AHU-1 matches the selection and
 * its tested heating output meets the need at -7 °C; AHU-2 matches but -7 °C
 * is outside the range its rating was tested over; the pump line is not in
 * the selection. Both cover and bill values are listed, with no winner. It
 * reads only and never sets a review state. Sheet M-156 shows the same read
 * for SUB-26-01 in the data hall.
 *
 * Products, variants, ratings and the catalog are illustrative only.
 *
 * Run: npm run example -- supplier-submittal
 */
import { building, defineScript, documents, equipment, parts, units, type ComponentCatalog, type ComponentRatingQuery } from "@permitzip/bim-script";

// Clear of anything else in the model.
const at = (x: number, y: number) => ({ x: units.mm(780_000 + x), y: units.mm(660_000 + y) });
const source = { id: "synthetic-datasheet", revision: "01", digest: "sha384:" + "1".repeat(96) };
const installation = { environment: "exterior", orientation: "horizontal", mounting: "freestanding" } as const;
const design: ComponentRatingQuery["conditions"] = { mode: "heating", ambient: { value: -7, unit: "degC" }, inletTemperature: null, pressure: null, installation };
const catalog: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "synthetic-air-handlers", revision: "01", variants: [
  { id: "ahu-standard", componentId: "example-ahu", modelVariant: "standard", family: "air_treatment", ratings: [
    { id: "standard-heating", source: { ...source, sourceLine: "Table 2!4" }, metric: "heating_output", basis: "test", conditions: design,
      range: { unit: "kW", minimum: 24, typical: 25, maximum: 26 } },
  ] },
  { id: "ahu-compact", componentId: "example-ahu", modelVariant: "compact", family: "air_treatment", ratings: [
    { id: "compact-heating", source: { ...source, sourceLine: "Table 3!4" }, metric: "heating_output", basis: "test",
      conditions: { ...design, ambient: { value: 2, unit: "degC" } }, range: { unit: "kW", minimum: 21, typical: 22, maximum: 23 },
      testedExtent: { ambient: { lower: { value: -2, unit: "degC" }, upper: { value: 7, unit: "degC" } } } },
  ] },
] };

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: one supplier submittal's lines against the selected parts and the catalog ratings." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const box = (name: string, type: string) => {
      const p = parts.part(name, { category: "mechanical_equipment", type });
      p.box({ length: units.mm(1800), width: units.mm(900), height: units.mm(1200) });
      return p.build();
    };
    const ahuType = ctx.id("example-air-handler");
    const pumpType = ctx.id("example-pump");
    ctx.edit({ type: "save_part_types", types: [
      { typeId: ahuType, definition: box("Air handler", "Packaged, illustrative") },
      { typeId: pumpType, definition: box("Circulating pump", "Inline, illustrative") },
    ] });
    const ahu1 = equipment.place(ctx, { level, type: ahuType, at: at(0, 0), mark: "AHU-1" });
    const ahu2 = equipment.place(ctx, { level, type: ahuType, at: at(4000, 0), mark: "AHU-2" });
    equipment.place(ctx, { level, type: pumpType, at: at(8000, 0), mark: "P-1" });

    const submittalId = documents.addSubmittal(ctx, {
      id: ctx.id("sub-23-74"), title: "SUB 23-74 Air handlers", revision: "0", elementIds: [ahu1.id, ahu2.id],
      items: [{ id: "ahu", label: "Air handlers AHU-1 and AHU-2" }],
    });

    const need = { metric: "heating_output", atLeast: { value: 22, unit: "kW" } } as const;
    const review = documents.submittalLineReview(ctx, {
      submittalId,
      lines: [
        { id: "1", partIds: [ahu1.id], typeId: ahuType, variantId: "ahu-standard", quantity: 1, need },
        { id: "2", partIds: [ahu2.id], typeId: ahuType, variantId: "ahu-compact", quantity: 1, need },
        { id: "3", typeId: pumpType, quantity: 1 },
      ],
      cover: { summary: "Two standard air handlers and one pump", lines: [{ lineId: "1", variantId: "ahu-standard" }, { lineId: "2", variantId: "ahu-standard" }] },
      catalog: { catalog, digest: documents.componentCatalogDigest(catalog) },
      condition: design,
    });
    ctx.report("Submittal lines", review.totals);
    ctx.report("Lines", review.lines.map((l) => ({ line: l.id, label: l.label, selection: l.selection, rating: l.rating.status, why: l.rating.words, notes: l.notes })));
    ctx.report("Cover and bill disagree", review.coverDisagrees.map((d) => `Line ${d.lineId}: cover says ${d.cover}, bill says ${d.bill}`));
  },
});
