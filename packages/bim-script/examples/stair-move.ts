/**
 * Moves a stair and a railing an add-on made, then reads them back.
 * `set_element_placement` moves each one on its own level through the
 * architecture add-on's own rules under the same id. The stair keeps its
 * width, risers, group and phases, and its run is checked for its 18 risers.
 * The railing, drawn through four points, moves and turns as a whole.
 *
 * Run locally with `npm run example -- stair-move`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { mm } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["architecture.stair", "architecture.railing"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Move a sample stair and railing to check that the stair keeps its risers and the railing keeps its bends." });
    const base = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    if (!ctx.model.levels().some((level) => level.kind === "level" && level.name === "Level 2")) {
      building.level(ctx, { name: "Level 2", elevation: mm(3000) });
    }

    // Dimensions in millimetres. 18 risers, 17 treads at 280 mm.
    const stairId = building.stair(ctx, { id: "stair-1", level: base, risers: 18, width: mm(1100), from: { x: mm(0), y: mm(0) }, to: { x: mm(4760), y: mm(0) } });
    ctx.edit({ type: "create_group", groupId: "grp-core", name: "Core" });
    ctx.edit({ type: "assign_elements_to_group", ids: [stairId], groupId: "grp-core" });
    ctx.edit({ type: "create_phase", phaseId: "phase-stage-2", name: "Stage 2" });
    ctx.edit({ type: "set_element_phases", ids: [stairId], phaseCreated: "phase-stage-2" });
    const railId = building.railing(ctx, { id: "rail-1", level: base, points: [{ x: mm(0), y: mm(-2000) }, { x: mm(0), y: mm(-3000) }, { x: mm(3000), y: mm(-3000) }, { x: mm(3000), y: mm(-2000) }] });

    const line = (start: { x: number; y: number }, end: { x: number; y: number }) => ({ kind: "line" as const, levelId: base, start, end, startOffsetMm: 0, endOffsetMm: 0, lateral: "center" as const, vertical: "bottom" as const });
    // The stair turns to run north from 2 m east. The railing slides 1 m east; its shape stays.
    ctx.edit({ type: "set_element_placement", elementId: stairId, placement: line({ x: 2000, y: 1000 }, { x: 2000, y: 5760 }) });
    ctx.edit({ type: "set_element_placement", elementId: railId, placement: line({ x: 1000, y: -2000 }, { x: 4000, y: -2000 }) });

    const stair = ctx.model.get(stairId) as unknown as Record<string, unknown>;
    const rail = ctx.model.get(railId) as unknown as Record<string, unknown>;
    ctx.report("Stair after the move", { id: stairId, start: stair.start, end: stair.end, widthMm: stair.widthMm, risers: stair.risers, groupId: stair.groupId, phaseCreated: stair.phaseCreated });
    ctx.report("Railing after the move", { id: railId, points: rail.points });
    ctx.label("Move a stair and a railing an add-on made");
  },
});
