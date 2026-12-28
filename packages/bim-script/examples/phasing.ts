/**
 * Phase a renovation: existing conditions, demolition in Phase 1, new work in Phase 2.
 *
 * A parcel is site context: the civil add-on marks it as existing conditions, so it
 * is created in Existing, the first phase, without being told, and every later phase
 * still draws the property line. The existing walls are moved to Existing with
 * `building.setPhases`. Phase 1 and Phase 2 go after Existing with
 * `building.createPhase`; when a new phase lands before phases that already hold
 * work, the preview reports what its views won't draw. One existing wall is
 * demolished in Phase 1, the addition and a door through the existing south wall are
 * built in Phase 2, and a plan per phase shows each step. `building.phaseStatus` reads
 * what each plan draws. Walls join, and doors cut them, only where both stand in the
 * plan's phase: the Existing plan has no gap where the addition will meet, and no hole
 * for the new door. The door first appears on the completed-work schedule in Phase 2.
 *
 * Run: npm run example -- phasing
 */
import { building, civil, defineScript, documents, units } from "@permitzip/bim-script";

const ft = units.ft;
const xy = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Phase a renovation: existing, demolition in Phase 1, addition in Phase 2");
    ctx.note({ publicNote: "Put the site and existing walls in Existing, demolish one wall in Phase 1, build an addition and a new door in Phase 2, and add a plan per phase." });
    const level = building.level(ctx, { name: "Renovation L1", elevation: ft(0) });

    // Site context: created in Existing (the first phase) by the civil add-on's existing-conditions row.
    const parcel = civil.siteZone(ctx, { name: "Renovation parcel", purpose: "civil.parcel", level, outline: [xy(-20, -20), xy(80, -20), xy(80, 60), xy(-20, 60)] });

    // The building as found: four walls and a partition, moved to Existing.
    const wall = (id: string, from: { x: number; y: number }, to: { x: number; y: number }) =>
      building.wall(ctx, { id, level, from: xy(from.x, from.y), to: xy(to.x, to.y), thickness: units.in(8), height: ft(10) });
    const south = wall("reno-south", { x: 0, y: 0 }, { x: 40, y: 0 });
    const partition = wall("reno-partition", { x: 20, y: 0 }, { x: 20, y: 30 });
    const existing = [
      south,
      wall("reno-east", { x: 40, y: 0 }, { x: 40, y: 30 }),
      wall("reno-north", { x: 40, y: 30 }, { x: 0, y: 30 }),
      wall("reno-west", { x: 0, y: 30 }, { x: 0, y: 0 }),
      partition,
    ];
    building.setPhases(ctx, existing, { created: "Existing" });

    // Two construction phases between Existing and New construction.
    const phase1 = building.createPhase(ctx, { name: "Phase 1", after: "Existing" });
    const phase2 = building.createPhase(ctx, { name: "Phase 2", after: phase1 });

    // Phase 1 takes the partition out; Phase 2 adds a room to the east.
    building.setPhases(ctx, [partition], { demolished: phase1 });
    const addEast = wall("reno-add-east", { x: 60, y: 0 }, { x: 60, y: 30 });
    const addition = [wall("reno-add-south", { x: 40, y: 0 }, { x: 60, y: 0 }), addEast, wall("reno-add-north", { x: 60, y: 30 }, { x: 40, y: 30 })];
    // A new door in an existing wall: the wall is drawn whole until Phase 2.
    const newDoor = building.door(ctx, { id: "reno-new-door", mark: "RENO-2", wall: south, along: ft(8), width: ft(3), height: ft(7) });
    building.setPhases(ctx, [...addition, newDoor], { created: phase2 });

    // A plan per phase: Existing shows the building as found, Phase 1 the demolition dashed, Phase 2 the addition and door.
    for (const [phase, name] of [["phase-existing", "Existing"], [phase1, "Phase 1 - demolition"], [phase2, "Phase 2 - addition"]] as const) {
      const view = documents.planView(ctx, { level, name: `Renovation plan - ${name}`, scale: 96 });
      ctx.edit({ type: "set_view_properties", viewId: view, props: { phaseId: phase, phaseFilterId: "pf-all" } });
    }

    // An unphased schedule counts all work. Limit each list to what stands at the end of its phase.
    for (const [phaseId, name, expected] of [[phase1, "Phase 1", 0], [phase2, "Phase 2", 1]] as const) {
      const viewId = documents.schedule(ctx, {
        name: `Renovation doors - ${name}`, classes: ["arch.door"], columns: ["mark"],
        filters: [{ path: "mark", op: "equals", value: "RENO-2" }],
      });
      ctx.edit({ type: "set_view_properties", viewId, props: { phaseId, phaseFilterId: "pf-complete" } });
      const { totalRows } = documents.scheduleRows(ctx, viewId);
      if (totalRows !== expected) throw new Error(`${name} should show ${expected} renovation doors, found ${totalRows}`);
      ctx.report(`Doors after ${name}`, totalRows);
    }

    const ids = [parcel, south, partition, addEast, newDoor];
    const byPhase = {
      existing: building.phaseStatus(ctx, ids, "Existing"),
      phase1: building.phaseStatus(ctx, ids, phase1),
      phase2: building.phaseStatus(ctx, ids, phase2),
    };
    if (byPhase.phase2[parcel] !== "existing" || byPhase.phase1[partition] !== "demolished" || byPhase.phase2[partition] !== "gone" || byPhase.phase1[addEast] !== "future" || byPhase.phase2[addEast] !== "new" || byPhase.phase1[newDoor] !== "future") {
      throw new Error(`Unexpected phase statuses: ${JSON.stringify(byPhase)}`);
    }
    ctx.report("What each phase's plan draws", byPhase);
  },
});
