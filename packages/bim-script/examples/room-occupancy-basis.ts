// SPDX-License-Identifier: Apache-2.0
/**
 * Occupant counts beside the code table's. A room's use has a table density,
 * and the table count (area × density, rounded) is what it is designed for
 * until someone enters another number. This draws three rooms on one rooftop
 * unit and shows the three cases:
 *
 * - an office at the table's count, nothing entered;
 * - a classroom where the owner expects more people than the table;
 * - a gym where the owner limits classes to 12 people. The table gives
 *   5,000 sq ft × 7 per 1,000 sq ft = 35, so 12 needs approval.
 *
 * `building.occupancy` reads both counts, the reason and what still needs
 * approval; the ventilation table prints the same words as footnotes. The
 * gym's Ez for warm supply air and the unit's occupant diversity D are stored
 * with their reasons too, so the system outdoor air doesn't depend on numbers
 * typed into a calculation. D and a count below the table can both take off the
 * same absent people, so the result warns of it. The counts, reasons and D here
 * are made up.
 *
 * On a room of your own:
 * `building.editSpace(ctx, id, { occupants: 12, occupantsBasis: { source: "owner_count", justification: "..." } })`.
 */
import { building, defineScript, mechanical, parts, units } from "@permitzip/bim-script";

const UNIT = "occ-rtu-1";
const ROOMS = ["sp-occ-office", "sp-occ-class", "sp-occ-gym"];

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "space", "zone"], calc: ["mech.ventilation_multi_zone"] },
  notes: { publicNote: "Drew an office, a classroom and a gym on one rooftop unit, each occupant count with its reason." },
  parameters: {
    gym_people: { type: "number", label: "People the owner expects in the gym (the table gives 35)", default: 12 },
  },
  run(ctx, { gym_people }) {
    // Drawn once: a second run finds the rooms and only edits the gym's count.
    if (!ctx.model.find(UNIT)) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
      // Beside a building that is already there, not on top of it.
      const clear = ctx.model.ofKind("space").length > 0;
      const mmAt = (xFt: number, yFt: number) => ({ x: Math.round((clear ? 700_000 : 0) + xFt * 304.8), y: Math.round((clear ? 300_000 : 0) + yFt * 304.8) });
      const at = (xFt: number, yFt: number) => ({ x: units.mm(mmAt(xFt, yFt).x), y: units.mm(mmAt(xFt, yFt).y) });
      const outline = (x: number, w: number, d: number) => [at(x, 0), at(x + w, 0), at(x + w, d), at(x, d)];

      const office = building.space(ctx, { id: "sp-occ-office", level, number: "T101", name: "OFFICE", use: "office_space", outline: outline(0, 40, 25) });
      const classroom = building.space(ctx, {
        id: "sp-occ-class", level, number: "T102", name: "CLASSROOM", use: "classroom_9_plus", outline: outline(50, 30, 30),
        occupants: 36,
        occupantsBasis: { source: "owner_count", justification: "Two sections share the room for testing", reference: "Owner's program" },
      });
      const gym = building.space(ctx, { id: "sp-occ-gym", level, number: "T103", name: "GYM", use: "gym_play_area", outline: outline(90, 100, 50) });

      const box = parts.part("Occupancy example", { type: "Rooftop unit", category: "mechanical_equipment" });
      box.box({ length: units.mm(2000), width: units.mm(2000), height: units.mm(1000) });
      box.instanceParam("supply_cfm", { kind: "number", label: "Supply airflow", unit: "cfm", min: 0 });
      box.instanceParam("outdoor_cfm", { kind: "number", label: "Outdoor airflow", unit: "cfm", min: 0 });
      ctx.edit({ type: "place_part", partId: UNIT, typeId: "example.occupancy-rtu", partType: box.build(), levelId: level, position: mmAt(-12, 12), mark: "RTU-T1", values: { supply_cfm: 8000, outdoor_cfm: 2400 } });
      for (const [spaceId, name, supply_cfm] of [[office, "Office", 1000], [classroom, "Classroom", 2000], [gym, "Gym", 5000]] as const) {
        const zoneId = `zone-${spaceId}`;
        ctx.edit({ type: "create_zone", zoneId, name: `Occupancy · ${name}`, purpose: "ventilation", spaceIds: [spaceId], servedBy: UNIT });
        ctx.edit({ type: "set_element_values", elementIds: [zoneId], values: { supply_cfm } });
      }
    }

    building.editSpace(ctx, "sp-occ-gym", {
      occupants: gym_people,
      occupantsBasis: {
        source: "owner_count",
        justification: `Classes are limited to ${gym_people} people`,
        reference: "Owner's class schedule",
        approval: { status: "requested", by: "Building official" },
      },
    });

    ctx.report(
      "Occupant counts",
      building.occupancy(ctx, ROOMS).map((o) => ({
        room: o.label,
        category: o.category?.name ?? null,
        per1000Ft2: o.density?.per1000Ft2 ?? null,
        cite: o.density?.cite?.text ?? null,
        table: o.tablePeople,
        design: o.designPeople,
        relation: o.relation,
        needsApproval: o.needsApproval,
        statement: o.statement,
      })),
    );

    const system = (label: string) => {
      const r = mechanical.ventilationMultiZone(ctx, { unitId: UNIT, standard: "imc" });
      ctx.report(label, { ev: r.ev, vouCfm: r.vouCfm, votCfm: r.votCfm, diversity: r.occupantDiversity, supplyCases: r.supplyCases, warnings: r.issues.filter((i) => i.severity !== "info").map((i) => i.message) });
    };
    system("System outdoor air, Ez 1.0 and D 1.0");
    mechanical.setAirDistribution(ctx, "sp-occ-gym", {
      cooling: { value: 1, reason: "Ceiling supply of cool air" },
      heating: { value: 0.8, reason: "Ceiling supply of warm air with ceiling return" },
    });
    mechanical.setOccupantDiversity(ctx, UNIT, { value: 0.8, reason: "The gym classes come from the classroom, so both are never full at once" });
    system("System outdoor air with the stored Ez and D");
  },
});
