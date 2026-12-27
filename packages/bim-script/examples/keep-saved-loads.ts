// SPDX-License-Identifier: Apache-2.0
/**
 * Save a quick estimate without losing an EnergyPlus or typed room load.
 *
 * `designDayLoads({ apply: true })` updates its own earlier estimates and
 * leaves a room with an EnergyPlus or typed load as it is. `keptLoads` lists
 * each of those rooms and why. Pass `replaceSavedLoads: true` only when the
 * person has said to replace them.
 *
 * On Showcase this types a sample cooling load for the operations center, then
 * estimates it with the rooms RTU-1 serves. The typed load stays. Run it
 * again with `replace_saved` on and the estimate takes its place.
 * Run it: `npm run example -- keep-saved-loads --showcase`.
 */
import { defineScript, mechanical } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Saved a quick estimate of room loads. Rooms with an EnergyPlus or typed load keep it unless replacing them was asked for." },
  reads: { all: true, calc: ["mech.thermal_design_day_loads"] },
  parameters: {
    typed_room: { type: "text", label: "Number of a room to type a load for", default: "218" },
    typed_btuh: { type: "number", label: "Its cooling load, Btu/h (a sample)", default: 24_000 },
    replace_saved: { type: "boolean", label: "Replace EnergyPlus and typed loads", default: false },
  },
  run(ctx, { typed_room, typed_btuh, replace_saved }) {
    ctx.label("Save a quick estimate and keep other loads");
    const room = ctx.model.ofKind("space").find((s) => s.number === typed_room);
    if (!room) {
      ctx.report("No such room", { note: `There is no room ${typed_room}. Name one of this model's rooms and run it again.` });
      return;
    }
    const hasLoad = ctx.model.ofKind("load_point").some((l) => l.anchor?.kind === "space" && l.anchor.id === room.id);
    if (!hasLoad) {
      ctx.edit({
        type: "create_load",
        loads: [{
          id: ctx.id("typed-load"),
          anchor: { kind: "space", id: room.id },
          mark: `TYPED-${typed_room}`,
          source: { kind: "engineer", ref: "Sample load" },
          values: { custom: [{ name: "hvac.cooling_total", value: typed_btuh, unit: "Btu/h", add: "sum" }] },
        }],
      });
    }

    const served = ctx.model.ofKind("zone").filter((z) => z.servedBy === "rtu-1").flatMap((z) => z.spaceIds ?? []);
    const loads = mechanical.designDayLoads(ctx, { spaceIds: [...new Set([...served, room.id])], apply: true, replaceSavedLoads: replace_saved });
    if (!loads.ok) {
      ctx.report("No load could be worked", loads.issues);
      return;
    }
    ctx.report("Quick estimate", { roomsSaved: loads.appliedLoadPoints, roomsKept: loads.keptLoads });
  },
});
