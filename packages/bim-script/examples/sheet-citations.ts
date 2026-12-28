// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, documents, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Demonstrate a sheet renumber and its part note in one preview." },
  run(ctx) {
    const levelId = ctx.model.levels().find(level => level.id === "L1")?.id ?? ctx.model.levels()[0]?.id
      ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const sheet = documents.sheet(ctx, { number: "DEMO-102", name: "Reference notes" });
    const partId = ctx.id("sample");
    const sample = parts.part("Sample", { type: "Reference", category: "duct_accessory" });
    sample.box({ length: units.in(12), width: units.in(6), height: units.in(10) });
    sample.instanceParam("basis", { kind: "text", label: "Basis" });
    ctx.edit({ type: "place_part", partId, typeId: ctx.id("sample-type"), partType: sample.build(),
      position: { x: 330000, y: 0 }, levelId, values: { basis: "See DEMO-102 note 03." } });
    documents.setSheet(ctx, sheet, { number: "DEMO-201" });
    ctx.report("Inspect updated citation", { partId, sheet });
  },
});
