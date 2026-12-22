// SPDX-License-Identifier: Apache-2.0
/**
 * How much supply air each room needs, and what a unit's real supply air does
 * to it.
 *
 * A room's airflow comes from the room's own load: its sensible cooling or
 * heat loss over the supply air difference, and never less than its outdoor
 * air. The outdoor air's load is on the coil. It is in `coolingSensibleBtuh`
 * and not in `roomCoolingSensibleBtuh`, so it adds to the unit's size and not
 * to the room's airflow. Each is at its own peak: the coil when its total load
 * is highest, the room when its sensible load is. So a room with little outdoor
 * air can read a little higher than its coil.
 *
 * `mechanical.designDayLoads` assumes 55 °F supply air into a 75 °F room
 * unless told otherwise. Packaged units often deliver air at 60 to 62 °F,
 * which needs more of it for the same room. The script works both, then runs
 * the ASHRAE 62.1 multiple-zone check with each set of airflows.
 *
 * The script reads the model it runs on and changes nothing. On Showcase it
 * works the rooms of sheet M-301. To save the loads, add `apply: true`.
 * Run it: `npm run example -- room-airflow --showcase`.
 */
import { defineScript, mechanical, type DesignDayLoadsResult } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  notes: { publicNote: "Compared each room's supply airflow at the assumed supply air temperature and at the unit's own, and the outdoor air the system needs with each." },
  reads: { all: true, calc: ["mech.thermal_design_day_loads", "mech.ventilation_multi_zone"] },
  parameters: {
    room_f: { type: "number", label: "Room temperature in cooling, °F", default: 75 },
    supply_f: { type: "number", label: "The unit's supply air temperature in cooling, °F", default: 60 },
  },
  run(ctx, { room_f, supply_f }) {
    ctx.label("Room airflow from room loads");
    // On Showcase, the seven rooms RTU-1 serves; elsewhere, every conditioned room.
    const served = ctx.model.ofKind("zone").filter((z) => z.servedBy === "rtu-1").flatMap((z) => z.spaceIds ?? []);
    const rooms = { indoorCoolingF: room_f, ...(served.length > 0 ? { spaceIds: served } : {}) };

    const assumed = mechanical.designDayLoads(ctx, rooms);
    if (!assumed.ok || assumed.spaces.length === 0) {
      ctx.report("No rooms with a load", { note: "Add rooms with walls, a floor and a ceiling or roof, then run this again.", issues: assumed.issues });
      return;
    }
    const selected = mechanical.designDayLoads(ctx, { ...rooms, supplyDeltaTF: room_f - supply_f });

    const systemOutdoorAir = (label: string, loads: DesignDayLoadsResult) => {
      const zones = loads.spaces
        .filter((s) => Number(s.oaCfm) > 0)
        .map((s) => ({ zoneId: String(s.spaceId), name: `${s.number} ${s.name}`, voz: Number(s.oaCfm), primaryAirflow: Number(s.supplyCfm) }));
      const system = mechanical.ventilationMultiZone(ctx, { systemLabel: label, zones });
      return { supplyCfm: Math.round(loads.supplyCfm), ev: system.ev, outdoorAirIntakeCfm: system.votCfm === null ? null : Math.round(system.votCfm), criticalRoom: system.criticalZoneName };
    };

    ctx.report(
      "Room airflow",
      assumed.spaces.map((s, i) => ({
        room: `${s.number} ${s.name}`,
        coilSensibleBtuh: Math.round(Number(s.coolingSensibleBtuh)),
        roomSensibleBtuh: Math.round(Number(s.roomCoolingSensibleBtuh)),
        roomHeatLossBtuh: Math.round(Number(s.roomHeatingBtuh)),
        outdoorAirCfm: Math.round(Number(s.oaCfm)),
        setBy: s.airflowGovernedBy,
        cfmAssumed: Math.round(Number(s.supplyCfm)),
        cfmSelected: Math.round(Number(selected.spaces[i]?.supplyCfm)),
      })),
    );
    ctx.report("System", {
      assumed: { supplyAirF: room_f - assumed.supplyDeltaTF, ...systemOutdoorAir("Assumed supply air", assumed) },
      selected: { supplyAirF: supply_f, ...systemOutdoorAir("Unit's supply air", selected) },
      note: "The coil load is the same in both. Only the airflow moves.",
    });
  },
});
