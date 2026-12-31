// SPDX-License-Identifier: Apache-2.0
/**
 * A fall-hazard design review of slab and roof edges. A 30 x 20 ft upper floor
 * 12 ft over the ground: a 42 in glass railing south, a 3 ft parapet east, a
 * full-height wall west, nothing north, an open 4 x 4 ft floor opening and a
 * rooftop unit 3 ft in from the open edge. checks.fallHazards reports the open
 * north edge (with the unit near it), the low parapet, the opening and — with
 * `byStage: true` — the edges open at each 4D construction stage in turn.
 *
 * The floor and walls go in a "frame" construction stage and the railing in a
 * later "guards" stage, so the south edge is open during the frame stage and
 * guarded once the guards stage is erected.
 *
 * In non-showcase mode it also configures the `architecture.fall_hazard` lint
 * rule in the `constructability` rule set (`checks.constructability`) and
 * generates a tagged per-level fall-hazard plan sheet with
 * `documents.fallHazardSheet`.
 *
 * The guard height and the drop are the script's to supply: none is assumed.
 * This is a design review of what is modelled, not a code compliance check or
 * a safety certification.
 *
 * With `showcase` on, it builds nothing and reads the Showcase main building's
 * Level 2 floor, south terrace and east roof instead (including per-stage 4D
 * exposure).
 * Run locally with `npm run example -- fall-hazards`.
 */
import { building, checks, defineScript, documents, equipment, schedule, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
// Plan in feet, clear of anything else in the model.
const at = (x: number, y: number) => ({ x: ft(2600 + x), y: ft(2600 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {
    showcase: { type: "boolean", label: "Read the Showcase main building instead of building a sample floor", default: false },
  },
  run(ctx, { showcase }) {
    // The project's numbers: a 42 in guard wherever the drop is more than 30 in.
    const spec = { guardHeight: inch(42), minDrop: inch(30), nearEquipment: ft(10), minOpening: inch(12) };
    let ids: string[];
    let upperLevelName = "Fall review deck";
    if (showcase) {
      ctx.label("Review fall hazards on the Showcase main building");
      ids = ["slab-l2-main", "slab-l2-terrace", "deck-roof-east", "roof-east-flat"];
    } else {
      ctx.label("Build a sample upper floor, review fall hazards by 4D stage, run constructability and make a plan sheet");
      ctx.note({ publicNote: "Add a sample upper floor with a staged railing, low parapet, open edge, opening and rooftop unit; report 4D stage exposure, constructability findings and a per-level fall-hazard plan sheet." });
      const levels = ctx.model.levels();
      const ground = levels.find((l) => l.name === "Level 1")?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const upper = building.level(ctx, { name: upperLevelName, elevation: ft(12) });
      building.floor(ctx, { level: ground, points: rect(-10, -10, 40, 30), thickness: inch(6), mark: "FALL REVIEW GROUND" });
      const floor = building.floor(ctx, { level: upper, points: rect(0, 0, 30, 20), holes: [rect(20, 6, 24, 10)], thickness: inch(8), mark: "FALL REVIEW DECK" });
      const rail = building.railing(ctx, { level: upper, from: at(0, 0.25), to: at(30, 0.25), height: inch(42), style: "glass" });
      const parapet = building.wall(ctx, { level: upper, from: at(30, 0), to: at(30, 20), thickness: inch(8), height: ft(3) });
      const wall = building.wall(ctx, { level: upper, from: at(0, 0), to: at(0, 20), thickness: inch(8), height: ft(10) });
      // The railing goes up after the frame: its edge is open until then.
      const stages = schedule.stages(ctx);
      const next = stages.length === 0 ? 0 : Math.max(...stages.map((s) => s.order)) + 1;
      schedule.addStage(ctx, { name: "Fall review: frame", order: next, elementIds: [floor, parapet, wall] });
      schedule.addStage(ctx, { name: "Fall review: guards", order: next + 1, elementIds: [rail] });
      equipment.place(ctx, {
        id: "fall-rtu-1", type: "example.fall.rtu", level: upper, at: at(10, 15), height: ft(0), mark: "RTU-1",
        definition: {
          familyName: "Rooftop unit", typeName: "6 x 4 x 4 ft", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
          geometry: [{ kind: "box", center: [0, 0, 610], size: [1829, 1219, 1219] }], symbol: [{ kind: "rect", center: [0, 0], size: [1829, 1219] }],
          source: { kind: "builtin", libraryVersion: "example" },
        },
      });
      ids = [floor];
    }

    const review = checks.fallHazards(ctx, { ...spec, ids, byStage: true });
    const inches = (mm: number) => Math.round(mm / 25.4);
    const feet = (mm: number) => Math.round((mm / 304.8) * 10) / 10;
    ctx.report("Fall hazards: unguarded edges", {
      basis: `Guard ${inches(review.basis.guardHeightMm)} in where the drop is over ${inches(review.basis.minDropMm)} in`,
      summary: review.summary,
      edges: review.edges.map((e) => `${e.tag} ${e.surfaceId} edge ${e.edge}: ${feet(e.lengthMm)} ft, drop ${feet(e.dropMm)} ft, ${e.guard === "low" ? `guard ${inches(e.guardMm ?? 0)} in (${e.guardIds.join(", ")})` : "no guard"}${e.nearby.length ? `; near ${e.nearby.map((n) => `${n.id} ${feet(n.distanceMm)} ft`).join(", ")}` : ""}; ${e.openWhile ? `open during construction, from ${e.openWhile.from.name} until ${e.openWhile.until.name} (${e.openWhile.laterIds.join(", ")})` : "permanent"}`),
      note: review.note,
    });
    ctx.report("Fall hazards: openings", review.openings.map((o) => ({
      tag: o.tag, surface: o.surfaceId, size_ft: `${feet(o.widthMm)} x ${feet(o.depthMm)}`, drop_ft: feet(o.dropMm), covered: o.covered, guarded: o.guarded, hazard: o.hazard, timing: o.timing ?? "never open",
    })));
    ctx.report("Fall hazards: 4D stage exposure", (review.stages ?? []).filter((s) => s.checked.length > 0).map((s) => ({
      stage: s.stage.name,
      openRuns: s.summary.runs,
      unguarded_ft: feet(s.summary.unguardedMm),
      temporaryRuns: s.summary.constructionOnlyRuns,
      openingHazards: s.summary.openingHazards,
    })));
    ctx.report("Fall hazards: guarded length per surface", review.surfaces.map((s) => ({ surface: s.id, kind: s.kind, guarded_ft: feet(s.guardedMm), unguarded_ft: feet(s.unguardedMm), guards: s.guardIds.join(", ") })));
    if (review.skipped.length > 0) ctx.report("Fall hazards: left out", review.skipped);
    if (review.unstaged.length > 0) ctx.report("Fall hazards: surfaces in no construction stage", review.unstaged);

    if (!showcase) {
      // Configure the constructability lint rule with the project's heights (no height is assumed by default).
      checks.configureRules(ctx, {
        layer: "project",
        rules: { "architecture.fall_hazard": { params: { guard_height_in: 42, min_drop_in: 30, near_equipment_ft: 10, min_opening_in: 12 } } },
      });
      const constructability = checks.constructability(ctx, { levels: [upperLevelName], categories: ["fall hazard"] });
      ctx.report("Fall hazards: constructability lint findings", constructability.findings.map((f) => `${f.rule} | ${f.elementIds.join(", ")} | ${f.message}`));
      const planSheets = documents.fallHazardSheet(ctx, { ...spec, number: "FH-101", level: upperLevelName, ids });
      ctx.report("Fall hazards: plan sheets", planSheets.sheets.map((s) => ({ number: s.number, level: s.levelName, sheetId: s.sheetId, viewId: s.viewId })));
    }
  },
});
