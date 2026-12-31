// SPDX-License-Identifier: Apache-2.0
/**
 * Compare two revisions of one supplier submittal: which bill lines were
 * added, removed or changed, what each change means against the selection
 * and the catalog ratings, and whether each document is valid on the review
 * date.
 *
 * The script places two air handlers of one type and a pump, and logs
 * revision 0 of a submittal offered for the air handlers. Its bill names
 * AHU-2 as the compact variant, whose rating was not tested at the -7 °C
 * design condition, and a pump nobody selected. Revision 1 is a new record
 * that supersedes revision 0: AHU-2 is now the standard variant and the pump
 * line is gone. Its datasheet has a new validity date, and a test
 * certificate only becomes valid after the review date.
 *
 * documents.compareSubmittalRevisions reads both bills against the same
 * selection and catalog: line 1 is unchanged, line 2 changed its variant and
 * now meets its need, and removing line 3 clears a line that was not in the
 * selection. Revision 0's datasheet had expired by the review date; revision
 * 1's is valid (`renewed`), and the certificate is not valid yet. Optional
 * `pages` pin each page by its `sha384` digest so unchanged, changed, added,
 * removed and byte-identical pages across or within revisions are grouped
 * automatically. It reads only and never sets a review state. Sheet M-157
 * shows the same read for SUB-26-01 in the data hall.
 *
 * Products, variants, ratings, dates and the catalog are illustrative only.
 *
 * Run: npm run example -- submittal-revisions
 */
import { building, defineScript, documents, equipment, parts, units, type ComponentCatalog, type ComponentRatingQuery } from "@permitzip/bim-script";

// Clear of anything else in the model.
const at = (x: number, y: number) => ({ x: units.mm(790_000 + x), y: units.mm(670_000 + y) });
const source = { id: "synthetic-datasheet", revision: "01", digest: "sha384:" + "2".repeat(96) };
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
  notes: { publicNote: "Worked example: two revisions of one supplier submittal compared line by line." },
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

    const items = [{ id: "ahu", label: "Air handlers AHU-1 and AHU-2" }];
    const rev0 = documents.addSubmittal(ctx, { id: ctx.id("sub-23-75-r0"), title: "SUB 23-75 Air handlers", revision: "0", elementIds: [ahu1.id, ahu2.id], items });
    const rev1 = documents.addSubmittal(ctx, { id: ctx.id("sub-23-75-r1"), title: "SUB 23-75 Air handlers", revision: "1", elementIds: [ahu1.id, ahu2.id], items });
    documents.linkRecords(ctx, rev1, { target: { kind: "submittal", id: rev0 }, relation: "supersedes", note: "Revision 1 of SUB 23-75" });

    const need = { metric: "heating_output", atLeast: { value: 22, unit: "kW" } } as const;
    const coverR0 = "sha384:" + "a".repeat(96);
    const coverR1 = "sha384:" + "b".repeat(96);
    const datasheetP1 = "sha384:" + "c".repeat(96);
    const pumpPage = "sha384:" + "d".repeat(96);
    const certPage = "sha384:" + "e".repeat(96);
    const delta = documents.compareSubmittalRevisions(ctx, {
      reviewDate: "2027-02-01",
      previous: {
        submittalId: rev0,
        lines: [
          { id: "1", partIds: [ahu1.id], typeId: ahuType, variantId: "ahu-standard", quantity: 1, need },
          { id: "2", partIds: [ahu2.id], typeId: ahuType, variantId: "ahu-compact", quantity: 1, need },
          { id: "3", typeId: pumpType, quantity: 1 },
        ],
        documents: [{ id: "datasheet", label: "Air handler datasheet", validUntil: "2026-12-31" }],
        pages: [
          { documentId: "cover", page: 1, role: "cover", label: "Cover Rev 0", digest: coverR0 },
          { documentId: "datasheet", page: 1, role: "datasheet", label: "AHU performance table", digest: datasheetP1 },
          { documentId: "pump-cut-sheet", page: 1, role: "datasheet", label: "Pump cut sheet", digest: pumpPage },
        ],
      },
      current: {
        submittalId: rev1,
        lines: [
          { id: "1", partIds: [ahu1.id], typeId: ahuType, variantId: "ahu-standard", quantity: 1, need },
          { id: "2", partIds: [ahu2.id], typeId: ahuType, variantId: "ahu-standard", quantity: 1, need },
        ],
        documents: [
          { id: "datasheet", label: "Air handler datasheet", validUntil: "2027-06-30" },
          { id: "certificate", label: "Low-temperature test certificate", validFrom: "2027-03-01" },
        ],
        pages: [
          { documentId: "cover", page: 1, role: "cover", label: "Cover Rev 1", digest: coverR1 },
          { documentId: "datasheet", page: 1, role: "datasheet", label: "AHU performance table", digest: datasheetP1 },
          { documentId: "appendix", page: 1, role: "datasheet", label: "Duplicate AHU performance table", digest: datasheetP1 },
          { documentId: "certificate", page: 1, role: "certificate", label: "Low-temperature test certificate", digest: certPage },
        ],
      },
      catalog: { catalog, digest: documents.componentCatalogDigest(catalog) },
      condition: design,
    });
    ctx.report("Revisions", { previous: delta.previous.revision, current: delta.current.revision, link: delta.link });
    ctx.report("Changes", delta.totals);
    ctx.report("Lines", delta.lines.map((l) => ({ line: l.id, label: l.label, change: l.change, effect: l.effect, meaning: l.meaning })));
    ctx.report("Documents on the review date", delta.documents.map((d) => ({ id: d.id, change: d.change, transition: d.validityTransition, previous: d.previous?.atReviewDate ?? null, current: d.current?.atReviewDate ?? null })));
    if (delta.pageDigests) {
      ctx.report("Page digests", delta.pageDigests.totals);
      ctx.report("Identical page groups", delta.pageDigests.identicalGroups);
    }
  },
});
