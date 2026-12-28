// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- dwelling-ventilation
 * Works out the continuous outdoor airflow ASHRAE 62.2-2022 Section 4.1.1 asks of a two-bedroom apartment and a studio.
 * The apartment is read from its spaces. It is drawn as one space split into two rooms, and listing all three counts the
 * floor once. This is one airflow, not a compliance check. Kitchen and bathroom exhaust are separate.
 */
import { building, defineScript, mechanical, units, type DwellingVentilationSpec } from "@permitzip/bim-script";

const { ft } = units;
// An isolated area, away from the building and other Showcase demos.
const at = (x: number, y: number) => ({ x: ft(2200 + x), y: ft(1400 + y) });
// The split_space command takes model millimeters: convert at the command boundary.
const mm = (x: number, y: number) => ({ x: units.in_(ft(2200 + x), "mm"), y: units.in_(ft(1400 + y), "mm") });

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Draw an apartment as one space with two rooms inside it and work out its ventilation airflow." },
  reads: { levels: true, kinds: ["wall", "opening", "room", "space", "space_separator"], calc: ["mech.dwelling_ventilation"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.walls(ctx, { level, points: [at(0, 0), at(40, 0), at(40, 26), at(0, 26)], closed: true, thickness: units.in(6), height: ft(9) });
    const home = building.spaceInWalls(ctx, { level, inside: at(10, 10), number: "2A", name: "Apartment", id: "example-dwelling" });
    const rooms = ["example-dwelling-west", "example-dwelling-east"];
    ctx.edit({ type: "split_space", spaceId: home, childIds: rooms, separatorId: "example-dwelling-line", line: { start: mm(22, -1), end: mm(22, 27) } });

    const check = (label: string, spec: DwellingVentilationSpec) => {
      const answer = mechanical.dwellingVentilation(ctx, spec);
      if (!answer.ok) throw new Error(answer.reason);
      ctx.report(label, { ...Object.fromEntries(answer.run.values.map((v) => [v.key, v.value])), issues: answer.run.issues.map((i) => i.message) });
    };
    const twoBedroom = { edition: "2022", unitSystem: "ip", bedrooms: 2 } as const;
    check("Two bedrooms, from the outer space", { ...twoBedroom, spaces: [home] });
    check("Two bedrooms, with its rooms listed too", { ...twoBedroom, spaces: [home, ...rooms] });
    check("Studio, 450 ft²", { ...twoBedroom, bedrooms: 0, floorArea: units.of("area", 450, "ft2") });
    check("Two bedrooms, metric equation", { ...twoBedroom, unitSystem: "si", spaces: [home] });
    // Nobody has said how many bedrooms there are.
    check("Bedrooms not given", { edition: "2022", unitSystem: "ip", spaces: [home] });
    check("Infiltration credit asked for", { ...twoBedroom, spaces: [home], adjustments: ["infiltration_credit"] });
    ctx.label("Apartment ventilation airflow");
  },
});
