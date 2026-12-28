// SPDX-License-Identifier: Apache-2.0
import { building, defineScript, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Check whether a reached route actually reaches its requested point." },
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const mm = units.mm;
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    const level = building.level(ctx, { name: "Endpoint example", elevation: mm(0) });
    const walls = building.walls(ctx, { level, points: [at(3150, -2000), at(3150, 2000)], thickness: mm(300), height: mm(3000) });
    const base = { level, width: mm(800), grid: mm(50), area: { min: at(-1000, -2000), max: at(4000, 2000) } };
    const from = { at: at(0, 0), label: "Start" };
    const near = { at: at(2950, 0), label: "Near wall" };
    const exact = { at: at(2450, 0), label: "Exact point" };
    ctx.report("Vicinity route", building.pathOfTravel(ctx, { ...base, from: [from], to: [{ at: at(3150, 0), label: "Inside wall" }, near] }).routes[0]);
    ctx.report("Exact route", building.pathOfTravel(ctx, { ...base, from: [from], to: [exact] }).routes[0]);
    ctx.report("Fixed phase checkpoint", building.pathOfTravelInPhases(ctx, { ...base, from, to: near, phaseIds: ["phase-new"] }).phases[0]);
    building.door(ctx, { wall: walls.element(1), along: mm(2000), width: mm(914), height: mm(2134), mark: "D1" });
    ctx.report("Fixed door", building.pathOfTravel(ctx, { ...base, from: [from], to: ["D1"] }).routes[0]);
    ctx.report("Blocked door", building.pathOfTravel(ctx, { ...base, from: [from], to: ["D1"], keepOut: [{ label: "Obstruction", outline: [at(3075, -100), at(3225, -100), at(3225, 100), at(3075, 100)] }] }).routes[0]);
  },
});
