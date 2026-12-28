// SPDX-License-Identifier: Apache-2.0
import { building, checks, defineScript, parts, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Review a temporary frame with a text-only duct reference." },
  run(ctx) {
    const levelId = ctx.model.levels().find(level => level.id === "L1")?.id ?? ctx.model.levels()[0]?.id
      ?? building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
    const partId = ctx.id("frame");
    const frame = parts.part("FSD frame", { type: "Coordination only", category: "duct_accessory" });
    frame.box({ length: units.in(18), width: units.in(6), height: units.in(12) });
    frame.instanceParam("duct_ref", { kind: "text", label: "Duct reference" });
    ctx.edit({ type: "place_part", partId, typeId: ctx.id("frame-type"), partType: frame.build(),
      position: { x: 320000, y: 0 }, levelId, values: { duct_ref: "m204-branch-s1" } });
    ctx.report("Frames for review", checks.clashes(ctx, { ids: [partId], onlyRules: ["duct-damper-placeholder"], includeLinked: false }));
  },
});
