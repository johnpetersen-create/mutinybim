// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- combustion-air-review
 * Checks the air a sample gas water heater gets from its room, then from two louvers, and prints the result on a sheet.
 * The ratios are made up. Take yours from the fuel gas code you use.
 */
import { building, defineScript, documents, equipment, plumbing, units, type CombustionAirRule } from "@permitzip/bim-script";

const { ft, mm } = units;
const inch = units.in;
const per = units.of("flow_gas_energy", 1, "MBH");
const RULE: CombustionAirRule = {
  source: "Example ratios only",
  roomVolume: { volume: units.of("volume", 20, "ft3"), per },
  opening: { area: units.of("area", 1, "in2"), per, count: 2 },
};

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "P-130", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Draw a sample heater room with two louvers and check the combustion air of the gas water heater in it." });
    const level = building.level(ctx, { name: "Combustion air study", elevation: ft(440), buildingStory: false });
    const outline = [{ x: ft(0), y: ft(0) }, { x: ft(12), y: ft(0) }, { x: ft(12), y: ft(10) }, { x: ft(0), y: ft(10) }];
    const walls = building.walls(ctx, { level, height: ft(9), thickness: inch(6), points: outline, closed: true });
    const space = building.space(ctx, { level, number: "S1", name: "HEATER ROOM", outline, ceilingHeight: ft(9) });
    equipment.place(ctx, { level, type: "builtin:plumbing-water-heater-tank@1", at: { x: ft(6), y: ft(7) }, mark: "WH-S1" });
    const louvers = [3, 9].map((x) => building.wallOpening(ctx, { wall: walls.element(1), along: ft(x), width: inch(24), height: inch(18), sill: ft(x === 3 ? 0.5 : 7), mark: x === 3 ? "LV-1" : "LV-2" }));

    const tell = (title: string, openings: readonly string[]) => {
      const r = plumbing.reviewCombustionAir(ctx, { space, rule: RULE, openings: openings.map((id) => ({ id, freeArea: units.of("area", 220, "in2") })) });
      ctx.report(title, { status: r.status, byVolume: r.byVolume, byOpenings: r.byOpenings, problems: r.problems.map((p) => p.problem) });
    };
    tell("The room on its own", []);
    tell("With two louvers", louvers);

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "COMBUSTION AIR" });
    documents.placeCalcBlock(ctx, sheet, "plumbing.combustion_air", { x: mm(20), y: mm(20) }, {
      subjectId: space, title: "HEATER ROOM: COMBUSTION AIR",
      options: { source: RULE.source, roomFt3PerMbh: 20, openingIn2PerMbh: 1, openingCount: 2, openings: louvers.map((id) => `${id}:220`).join(", ") },
    });
    ctx.label("Combustion air for a gas water heater checked");
  },
});
