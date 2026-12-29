// SPDX-License-Identifier: Apache-2.0
/**
 * A step-by-step install sheet for one assembly (#2288, Showcase M-730).
 *
 * The script places a rooftop unit on its curb with a supply duct dropping
 * out of it, a disconnect beside it and a condensate trap, then writes the
 * order a crew follows: three steps, each naming the elements it installs and
 * a short instruction. The order is the person's: nothing proposes it.
 *
 * - `documents.installSequence` reads the steps against the model: each
 *   step's parts list (parts by type with a count, duct by size with its
 *   length, fittings by name) and what doesn't add up.
 * - `documents.installSheet` puts it on one new sheet: a live block with
 *   each step's parts list and instruction, and one isometric per step
 *   showing the assembly once that step is done: what earlier steps put in
 *   is greyed, the step's own elements are in ink and hatched (so the step
 *   reads on a black and white print) and later steps are hidden.
 *   `documents.viewSettings` reads each picture's greyed and hatched lists
 *   back (`halftoneElementIds`, `hatchedElementIds`);
 *   `documents.setView(ctx, view, { halftoneElements, hatchedElements })`
 *   greys or hatches elements the same way in any view.
 *
 * The trap is a member of the assembly that no step names, on purpose: the
 * read lists it as unassigned and the sheet's CHECK rows print it. Add it to
 * a step and the row goes. The block stores the steps only, so resizing the
 * duct or retyping the unit changes the printed parts list.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- install-sheet`.
 */
import { building, defineScript, documents, equipment, parts, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Clear of the Showcase campus.
const originFt = { x: 2300, y: 1900 };
const at = (x: number, y: number) => ({ x: ft(originFt.x + x), y: ft(originFt.y + y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: a rooftop unit's install steps as data, read against the model and put on a live install sheet." },
  run(ctx) {
    const level = ctx.model.levels().find((l) => l.name === "Level 1")?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });

    const box = (name: string, type: string, category: "mechanical_equipment" | "electrical_equipment" | "pipe_accessory" | "generic", l: number, w: number, h: number) => {
      const p = parts.part(name, { type, category });
      p.box({ length: inch(l), width: inch(w), height: inch(h) });
      return p;
    };
    const unitType = box("Rooftop unit", "6 ton", "mechanical_equipment", 90, 50, 40);
    unitType.connector("bottom", { id: "supply", label: "Supply", domain: "duct", systemKind: "supply_air", shape: "rect", width: inch(20), height: inch(10), flowDirection: "out" });
    ctx.edit({
      type: "save_part_types",
      label: "Rooftop unit install parts",
      types: [
        { typeId: "example.install.rtu", definition: unitType.build() },
        { typeId: "example.install.curb", definition: box("Roof curb", "14 in insulated", "generic", 94, 54, 14).build() },
        { typeId: "example.install.disconnect", definition: box("Disconnect switch", "30 A non-fused", "electrical_equipment", 6, 10, 14).build() },
        { typeId: "example.install.trap", definition: box("Condensate trap", "3/4 in", "pipe_accessory", 8, 4, 6).build() },
      ],
    });
    const curb = equipment.place(ctx, { level, type: "example.install.curb", at: at(10, 8), height: ft(14), mark: "RC-1" });
    const unit = equipment.place(ctx, { level, type: "example.install.rtu", at: at(10, 8), height: inch(14 * 12 + 14), mark: "RTU-1" });
    const disconnect = equipment.place(ctx, { level, type: "example.install.disconnect", at: at(4, 9), height: ft(16), mark: "DS-1" });
    const trap = equipment.place(ctx, { level, type: "example.install.trap", at: at(13, 6), height: ft(14), mark: "CT-1" });
    // The supply drops out of the unit's base and turns east under the roof.
    const supply = routes.along(ctx, {
      id: "install-sa", level, domain: "duct", size: routes.rect(inch(20), inch(10)), height: ft(11),
      system: { id: "install-sa-sys", kind: "supply_air", name: "Supply Air (install example)" },
      from: unit.connector("supply"), points: [at(18, 8)], capEnd: true,
    });
    const duct = [1, 2].map((n) => supply.segment(n)).filter((id) => ctx.model.find(id) !== undefined);
    const elbow = ctx.model.find(`${supply.prefix}-f1`) !== undefined ? [`${supply.prefix}-f1`] : [];

    const sequence = {
      assembly: "RTU-1",
      members: [curb.id, unit.id, ...duct, ...elbow, disconnect.id, trap.id],
      steps: [
        { title: "Set and fix the curb", elements: [curb.id], note: "Level the curb and fix it to the deck at each corner." },
        { title: "Set the unit, connect the supply", elements: [unit.id, ...duct, ...elbow], note: "Lift the unit onto the curb and check the gasket. Seal the supply joint and support the duct at the elbow." },
        { title: "Mount the disconnect", elements: [disconnect.id], note: "Within sight of the unit. Keep 3 ft clear in front." },
      ],
    };
    const read = documents.installSequence(ctx, sequence);
    const sheet = documents.installSheet(ctx, { ...sequence, number: "M-731", name: "INSTALL SHEET: RTU-1 ON CURB (EXAMPLE)" });

    ctx.report("Install sequence", {
      steps: read.steps.map((s) => ({ step: s.number, title: s.title, parts: s.parts.map((p) => `${p.item}${p.size ? ` ${p.size}` : ""}: ${p.quantity}`) })),
      unassigned: read.unassigned,
      unknown: read.unknown,
      missing: read.missing,
      complete: read.complete,
    });
    ctx.report("Install sheet", {
      sheet: sheet.sheetId, block: sheet.blockId, pictures: sheet.viewIds.length,
      // Step 1 greys nothing; each later picture greys what the steps before it put in and hatches the step's own elements.
      greyed: sheet.viewIds.map((view, i) => {
        const settings = documents.viewSettings(ctx, view);
        return { step: i + 1, greyed: settings.halftoneElementIds.length, hatched: settings.hatchedElementIds.length };
      }),
    });
    ctx.label(`Install sheet M-731 for RTU-1: ${read.steps.length} steps, ${read.unassigned.length} member${read.unassigned.length === 1 ? "" : "s"} in no step`);
  },
});
