// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- hot-water-loop-review
 * Measures the hot pipe to two sample lavatories, adds a return, measures again, then prints the result on a sheet.
 * The 25 ft limit is made up. Take yours from the code you use or from the owner.
 */
import { building, defineScript, documents, equipment, parts, plumbing, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const inch = units.in;
const TYPE = "example.loop-heater";
const LIMIT = { source: "Example limit only", maxLength: ft(25) };

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "P-136", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Draw a sample hot water main with two lavatories, add a return with a pump and a check valve, and measure the pipe to each lavatory." });
    const level = building.level(ctx, { name: "Hot water loop study", elevation: ft(400), buildingStory: false });

    const body = parts.part("Sample water heater", { category: "mechanical_equipment", type: "Top hot, side return" });
    body.param("heater_kind", { label: "Heater kind", value: "storage" });
    body.box({ length: inch(24), width: inch(24), height: inch(60) });
    body.connector("top", { id: "hw", label: "Hot out", domain: "pipe", systemKind: "domestic_hot_water", shape: "round", diameter: inch(0.75), flowDirection: "out" });
    body.connector("right", { id: "hwr", label: "Return", domain: "pipe", systemKind: "domestic_hot_water_return", shape: "round", diameter: inch(0.75), flowDirection: "in" });
    ctx.edit({ type: "save_part_types", label: "Sample water heater", types: [{ typeId: TYPE, definition: body.build() }] });
    const heater = equipment.place(ctx, { level, type: TYPE, at: { x: ft(0), y: ft(0) }, mark: "WH-L1" });

    const hot = { id: "loop-study-hot", kind: "domestic_hot_water", name: "Hot water (study)" } as const;
    const back = { id: "loop-study-return", kind: "domestic_hot_water_return", name: "Hot water return (study)" } as const;
    const main = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: hot, from: heater.connector("hw"), height: ft(9), points: [{ x: ft(0), y: ft(0), height: ft(9) }, { x: ft(50), y: ft(0), height: ft(9) }] });
    for (const [mark, x] of [["L-L1", 20], ["L-L2", 40]] as const) {
      const lav = equipment.place(ctx, { level, type: "builtin:plumbing-lavatory@1", at: { x: ft(x), y: ft(6) }, mark });
      routes.connectInto(ctx, { from: [{ elementId: lav.id, port: "hw" }], into: main.segment(2) });
    }
    const tell = (title: string) => {
      const r = plumbing.reviewHotWaterLoop(ctx, { heater: heater.id, ...LIMIT });
      ctx.report(title, {
        loop: r.loop,
        outlets: r.outlets.map((o) => ({ mark: o.mark, from: o.from, ft: Math.round(units.in_(o.length, "ft") * 10) / 10, gal: Math.round(units.in_(o.volume, "gal") * 100) / 100, status: o.status })),
        problems: r.problems.map((p) => p.problem),
      });
    };
    tell("No return");

    const pump = equipment.place(ctx, { level, type: "builtin:plumbing-recirc-pump@1", at: { x: ft(10), y: ft(-5) }, height: ft(9), rotationDeg: 180, mark: "RP-L1" });
    routes.branch(ctx, { trunk: main.segment(2), level, domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: back, height: ft(9), points: [{ x: ft(45), y: ft(0) }, { x: ft(45), y: ft(-5) }], to: pump.connector("in") });
    const home = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: back, from: pump.connector("out"), height: ft(9), points: [{ x: ft(0), y: ft(-5), height: ft(9) }, { x: ft(0), y: ft(-5), height: inch(30) }], to: heater.connector("hwr") });
    plumbing.placeAccessory(ctx, { segment: home.segment(1), at: ft(4), kind: "check_valve", mark: "CV-L1" });
    tell("With a return, a pump and a check valve");

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "HOT WATER LOOP" });
    documents.placeCalcBlock(ctx, sheet, "plumbing.hot_water_loop", { x: mm(20), y: mm(20) }, { subjectId: heater.id, title: "WH-L1: HOT WATER LOOP", options: { source: LIMIT.source, maxLengthFt: 25 } });
    ctx.label("Hot water return checked, with the pipe to each lavatory");
  },
});
