// SPDX-License-Identifier: Apache-2.0
/**
 * A part's clearance zones turn with the part.
 *
 * A part type's zones name the faces of the part as it is drawn. Placed turned
 * over (`mount: "turned_over"`) or on its side (`mount: "on_side"`), the part
 * takes its zones with it: a zone drawn over it is then below it, or beside it.
 * Plans and the clash check read the zone where it ends up.
 *
 * This script defines a shallow panel, 24 x 12 in. and 4 in. deep, that needs
 * 6 in. clear off its top face, and places it three ways. Each panel gets two
 * pipes 3 in. off a face:
 *
 * - "in the space": off the face the zone is on now. The clearance check reports it.
 * - "over it as drawn": where the zone would be had the panel not been turned.
 *   Nothing is reported for the two turned panels.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- turned-part-clearance`.
 */
import { building, checks, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const { mm, in: inch } = units;
// Far from the Showcase campus and the other examples.
const X0 = 916_000;
const Y0 = 640_000;
/** The panels' points stand this high above the level. */
const BASE = 1500;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { id: "turned-panel-level", name: "Turned panel example level", elevation: mm(0) });
    const b = parts.part("Sample shallow panel", { type: "24 x 12 x 4", category: "generic" });
    b.box({ length: inch(24), width: inch(12), height: inch(4) });
    b.clearance({ id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: inch(6) });
    const definition = b.build();

    /** Whether a pipe running across the panel at `x` and `z` mm from its point is reported in its wiring space. */
    const reported = (panel: string, name: string, point: { x: number; y: number }, x: number, z: number) => {
      const pipe = routes.along(ctx, {
        level, domain: "pipe", size: routes.pipe(inch(1), "copper"), height: mm(BASE + z),
        system: { id: `turned-panel-${name}`, kind: "domestic_cold_water", name },
        points: [{ x: mm(point.x + x), y: mm(point.y - 600) }, { x: mm(point.x + x), y: mm(point.y + 600) }],
      }).segment(1);
      return checks.clashes(ctx, { ids: [pipe], types: ["clearance"], involving: true }).some((f) => f.elementIds.includes(panel));
    };

    // 3 in. past the 4 in. housing, in mm from the panel's point.
    const off = 7 * 25.4;
    const placements = [
      { mark: "CP-1", mount: undefined, inSpace: [0, off] },
      { mark: "CP-2", mount: "turned_over", inSpace: [0, -off] },
      { mark: "CP-3", mount: "on_side", inSpace: [-off, 0] },
    ] as const;
    placements.forEach(({ mark, mount, inSpace: [x, z] }, i) => {
      const point = { x: X0 + i * 2000, y: Y0 };
      const panel = equipment.place(ctx, { level, type: "example.shallow-panel", definition, at: { x: mm(point.x), y: mm(point.y) }, height: mm(BASE), mark, ...(mount ? { mount } : {}) });
      ctx.report(`${mark}, ${mount ?? "as drawn"}`, {
        "pipe in the space is reported": reported(panel.id, `${mark}-A`, point, x, z),
        ...(mount ? { "pipe over it as drawn is reported": reported(panel.id, `${mark}-B`, point, off, off) } : {}),
      });
    });
    ctx.note({ publicNote: "Place a panel as drawn, turned over and on its side, and check that the space it needs kept clear turned with it." });
    ctx.label("A panel placed three ways, its clearance space turned with it");
  },
});
