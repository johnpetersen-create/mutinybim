// SPDX-License-Identifier: Apache-2.0
/**
 * Set what a room's people, lights and equipment give off, and when.
 *
 * EnergyPlus works out the room's cooling load from these inputs hour by hour:
 * the radiant share warms the floor and furniture first and reaches the air
 * later. The built-in quick estimate reads the same inputs, and counts them in
 * the hour they occur.
 *
 * Defaults come from the room's use and are for adults. For children or a mixed
 * group, state the heat per person: no child factor is built in, and the value
 * below is a sample. On Showcase this sets the conference room and vents the
 * print room's copier, then reads the EnergyPlus objects back.
 * Run it: `npm run example -- room-heat-gains`.
 */
import { defineScript, mechanical, thermal, units } from "@permitzip/bim-script";

const CONFERENCE = "sp-201";
const PRINT_ROOM = "sp-105";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Set the heat of people, lights and equipment in the conference and print rooms." },
  reads: { all: true },
  parameters: {
    watts_per_person: { type: "number", label: "Heat of one person (W)", default: 95 },
  },
  run(ctx, { watts_per_person }) {
    ctx.label("Set the heat gains of two rooms");
    const rooms = new Set(thermal.compileEpJson(ctx, { includeEpJson: false }).summary.designOutdoorAir.map((z) => z.spaceId));
    if (![CONFERENCE, PRINT_ROOM].every((id) => rooms.has(id))) {
      ctx.report("Not the Showcase", { note: "Name your own rooms at the top of this script, then run it again." });
      return;
    }
    mechanical.setSpaceThermalLoads(ctx, {
      spaceId: CONFERENCE,
      people: { activity: "seated_quiet", heatPerPerson: units.of("thermal_power", watts_per_person, "W") },
      lights: { mounting: "pendant" },
    });
    mechanical.setSpaceThermalLoads(ctx, { spaceId: PRINT_ROOM, equipment: { ventedPct: 20 } });
    // The copier stays on. The room's people and lights keep the unit's hours.
    thermal.roomGainSchedule(ctx, { rooms: [PRINT_ROOM], schedule: "always_on", only: "equipment" });

    const { epJson } = thermal.compileEpJson(ctx, {});
    const read = (type: string, room: string) =>
      Object.entries((epJson?.[type] ?? {}) as Record<string, Record<string, unknown>>).find(([name]) => name.endsWith(`_${room}`))?.[1];
    const people = read("People", CONFERENCE);
    const equipment = read("ElectricEquipment", PRINT_ROOM);
    ctx.report("In the EnergyPlus model", { people, lights: read("Lights", CONFERENCE), equipment });
    if (people?.activity_level_schedule_name !== `Activity_${watts_per_person}W` || equipment?.fraction_lost !== 0.2) throw new Error("The EnergyPlus model doesn't hold the stated heat.");
  },
});
