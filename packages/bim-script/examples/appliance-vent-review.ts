// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- appliance-vent-review
 * Checks the exhaust and combustion air pipes of two sample condensing water heaters, then prints one on a sheet.
 * The limits are made up. Take yours from the instructions of the heater you are using.
 */
import { building, defineScript, documents, equipment, parts, plumbing, routes, units, type ApplianceVentRule } from "@permitzip/bim-script";

const { ft, mm } = units;
const inch = units.in;
const RULE: ApplianceVentRule = {
  source: "Example only: heater instructions, vent table",
  maxLength: ft(40), diameter: inch(3), elbows: [{ angleDeg: 90, counts: ft(5) }],
  minRise: { rise: inch(0.25), per: ft(1) },
};

const TYPE = "example.condensing-heater";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "P-137", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Place two sample condensing water heaters, vent them, and check the pipes against example limits." });
    const level = building.level(ctx, { name: "Appliance vent study", elevation: ft(360), buildingStory: false });

    const heater = parts.part("Sample condensing heater", { category: "mechanical_equipment", type: "3 in. pipe collars" });
    heater.box({ length: inch(18), width: inch(12), height: inch(26) });
    for (const [id, label, x] of [["flue", "Exhaust", -4], ["intake", "Combustion air", 4]] as const) {
      heater.connector("top", { id, label, domain: "pipe", systemKind: "vent", offset: [inch(x), inch(0)], shape: "round", diameter: inch(3), flowDirection: id === "flue" ? "out" : "in" });
    }
    ctx.edit({ type: "save_part_types", label: "Sample condensing heater", types: [{ typeId: TYPE, definition: heater.build() }] });

    const vented = (mark: string, x: number, rises: boolean) => {
      const placed = equipment.place(ctx, { level, type: TYPE, at: { x: ft(x), y: ft(0) }, height: ft(4), mark });
      const pipe = (connector: "flue" | "intake", side: number, out: number, rise: boolean) => routes.along(ctx, {
        level, domain: "pipe", size: routes.pipe(inch(3), "pvc"), from: placed.connector(connector),
        system: { id: `${mark}-${connector}`, kind: "vent", name: `${mark} ${connector === "flue" ? "exhaust" : "combustion air"}` },
        height: ft(9), points: [{ x: ft(x + side / 12), y: ft(0), height: ft(9) }, { x: ft(x + side / 12), y: ft(out), height: ft(9) }],
        // It falls back toward the heater, so it rises on its way out.
        ...(rise ? { slope: { rise: inch(0.25), per: ft(1) }, flow: "against_points" as const } : {}),
      });
      pipe("flue", -4, 20, rises);
      pipe("intake", 4, 23, false);
      return placed.id;
    };
    const tell = (title: string, appliance: string) => {
      const r = plumbing.reviewApplianceVent(ctx, { appliance, rule: RULE, minSeparation: ft(3) });
      ctx.report(title, {
        runs: r.runs.map((x) => ({ kind: x.kind, countedFt: x.equivalentLength === null ? null : Math.round(units.in_(x.equivalentLength, "ft") * 10) / 10, status: x.status })),
        problems: r.problems.map((p) => p.problem),
      });
    };
    tell("Exhaust drawn level", vented("WH-V1", 0, false));
    const good = vented("WH-V2", 10, true);
    tell("Exhaust rising on its way out", good);

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "APPLIANCE VENT" });
    documents.placeCalcBlock(ctx, sheet, "plumbing.appliance_vent", { x: mm(20), y: mm(20) }, {
      subjectId: good, title: "WH-V2: VENT", options: { source: RULE.source, maxLengthFt: 40, diameterIn: 3, elbow90Ft: 5, minRiseInPerFt: 0.25, minSeparationFt: 3 },
    });
    ctx.label("Appliance vents checked against their limits");
  },
});
