/**
 * Synthetic wall, door and window for independent native/IFC comparison.
 * All dimensions and site coordinates are authored witness inputs.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["site", "organization"] },
  run(ctx) {
    ctx.note({ publicNote: "Authored a synthetic wall, opening and shared coordinate witness for IFC readback." });
    const level = building.level(ctx, { id: "exchange-level", name: "Synthetic upper storey", elevation: mm(3200) });
    ctx.edit({ type: "set_true_north", angleDeg: 90 });
    ctx.edit({ type: "set_survey_point", mode: "relocate_project", shared: { northSouth: 456000, eastWest: 123000, elevation: 7000 } });
    const wall = building.wall(ctx, {
      id: "exchange-wall", level, from: { x: mm(300), y: mm(200) }, to: { x: mm(300), y: mm(6200) },
      thickness: mm(200), height: mm(3000), label: "Synthetic interchange wall", values: { "architecture.is_external": true },
    });
    const door = building.door(ctx, {
      id: "exchange-door", wall, mark: "D-IFC-WITNESS", along: mm(1400), width: mm(900), height: mm(2100), operation: "SINGLE_SWING_RIGHT", external: true,
    });
    const window = building.window(ctx, {
      id: "exchange-window", wall, mark: "W-IFC-WITNESS", along: mm(4100), width: mm(1200), height: mm(1100), sill: mm(800), partitioning: "DOUBLE_PANEL_VERTICAL", external: true,
    });
    ctx.edit({ type: "set_element_phases", ids: [wall], phaseCreated: "phase-existing" });
    ctx.report("Native interchange witness", { level, wall, door, window });
  },
});
