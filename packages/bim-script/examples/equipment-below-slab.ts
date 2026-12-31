// SPDX-License-Identifier: Apache-2.0
/**
 * A sump under the slab on its own level's plan.
 *
 * A plan with no `viewBottom` draws everything on its level. With one, on the
 * plan or its template, equipment wholly below it is left off.
 * `documents.planVisibility` names each one, how far down it is and what to set.
 *
 * `equipmentBelowBottom: true` shows this level's equipment under the bottom.
 * Raising `viewDepth` would too, but it also shows pipes and the floor below.
 *
 * Run it: `npm run example -- equipment-below-slab`.
 */
import { building, defineScript, documents, equipment, units } from "@permitzip/bim-script";

const { ft } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(2160 + x), y: ft(1600 + y) });
const FT = 304.8;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Show a sump under the slab on its level's plan without lowering the plan's bottom." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    ctx.edit({
      type: "save_part_types",
      label: "Synthetic sump",
      types: [{
        typeId: "example.sump",
        definition: {
          familyName: "Synthetic sump", typeName: "3 ft square", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
          geometry: [{ kind: "box", center: [0, 0, -2 * FT], size: [3 * FT, 3 * FT, 4 * FT] }], symbol: [{ kind: "rect", center: [0, 0], size: [3 * FT, 3 * FT] }],
          tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "example" },
        },
      }],
    } as never);
    const sump = equipment.place(ctx, { id: "below-slab-sump", type: "example.sump", level, at: at(5, 5), height: ft(-1), mark: "SP-1" });

    const plan = documents.planView(ctx, { id: "below-slab-plan", level, name: "Equipment Below Slab Example", scale: 48, viewBottom: ft(0), crop: { from: at(0, 0), to: at(10, 10) } });
    const drawn = () => documents.planVisibility(ctx, plan).elements.find((e) => e.id === sump.id)?.drawn;
    const before = drawn();
    const why = documents.planVisibility(ctx, plan).findings.find((f) => f.code === "equipment_below_bottom");
    ctx.report("why it is missing", why?.message);
    ctx.report("what to set", why?.fix);

    documents.setView(ctx, plan, { equipmentBelowBottom: true });
    ctx.report("on the plan", { before, after: drawn(), viewRange: documents.viewSettings(ctx, plan).viewRange });
  },
});
