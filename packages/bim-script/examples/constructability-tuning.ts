// SPDX-License-Identifier: Apache-2.0
/**
 * Constructability support rules and firm/project tuning with checks.configureRules.
 * Builds a high-bay sample on a level of its own with an 18 ft horizontal supply
 * duct (no declared support yet) and a suspended luminaire 15 ft below the roof
 * slab above. Runs checks.constructability before tuning (flagging both under
 * "unsupported"), then applies firm and project rule settings (severity, span
 * and reach parameters, and turning a rule off with a note) and adds a declared
 * support with routes.setSupport so every change is visible in the review.
 *
 * These are coordination and buildability findings, not a code check.
 * Run locally with `npm run example -- constructability-tuning`.
 */
import { building, checks, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
const at = (x: number, y: number) => ({ x: ft(2900 + x), y: ft(2900 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Review unsupported runs and overhead structure reach, then tune constructability rules");
    ctx.note({ publicNote: "Demonstrate unsupported-run and ceiling-no-structure-above constructability rules and tune them with checks.configureRules." });

    const level = building.level(ctx, { name: "High bay sample", elevation: ft(650) });
    const roof = building.level(ctx, { name: "High bay roof", elevation: ft(674) });
    building.floor(ctx, { level: roof, points: rect(0, 0, 30, 20), thickness: inch(8), mark: "HIGH-ROOF" });

    // 18 ft horizontal duct (over default 10 ft / 3048 mm span) with no declared support.
    const duct = routes.along(ctx, {
      level, domain: "duct", size: routes.rect(inch(14), inch(10)),
      system: { id: "ct-supply", kind: "supply_air", name: "High-bay supply" },
      height: ft(9), points: [at(4, 10), at(22, 10)],
    });

    // Suspended pendant at 9 ft under a roof slab at 24 ft (~14'-4" gap > default 12 ft / 3658 mm reach).
    const pendantDef = parts.part("High-bay pendant", { type: "4 ft linear", category: "lighting_fixture", hosting: "suspended" });
    pendantDef.box({ length: inch(48), width: inch(6), height: inch(4) });
    const hangerDef = parts.part("Trapeze hanger", { type: "Unistrut channel", category: "generic" });
    hangerDef.box({ length: inch(2), width: inch(18), height: inch(2) });
    ctx.edit({
      type: "save_part_types",
      label: "Sample pendant and trapeze hanger",
      types: [
        { typeId: "example.constructability.pendant", definition: pendantDef.build() },
        { typeId: "example.constructability.hanger", definition: hangerDef.build() },
      ],
    });
    equipment.place(ctx, { level, type: "example.constructability.pendant", at: at(14, 14), height: ft(9), mark: "HB-L1" });

    // Inspect the constructability rules and their declared parameters.
    const constructabilityRuleList = checks.rules(ctx, { ruleset: "constructability" })
      .filter((r) => r.id === "unsupported-run" || r.id === "ceiling-no-structure-above")
      .map((r) => ({ id: r.id, severity: r.severity, parameters: r.parameters.map((p) => ({ name: p.name, default: p.default, unit: p.unit })) }));

    // Baseline review: both rules fire under "unsupported".
    const before = checks.constructability(ctx, { levels: [level], categories: ["unsupported"] });

    // Tune for a high-bay project: escalate unsupported-run to error, widen overhead structure reach to 16 ft (4877 mm).
    checks.configureRules(ctx, {
      layer: "project",
      rules: {
        "unsupported-run": { severity: "error" },
        "ceiling-no-structure-above": { params: { max_reach_mm: 4877 } },
      },
      note: "High-bay hanger and stem reach standard",
    });
    const afterTuning = checks.constructability(ctx, { levels: [level], categories: ["unsupported"] });

    // Declare a hanger on the duct segment with routes.setSupport to clear the unsupported-run finding.
    const hanger = equipment.place(ctx, { level, type: "example.constructability.hanger", at: at(13, 10), height: units.in(9 * 12 - 6), mark: "H-1" });
    routes.setSupport(ctx, hanger.id, duct.segment(1));
    const afterSupport = checks.constructability(ctx, { levels: [level], categories: ["unsupported"] });

    ctx.report("Constructability support rules", constructabilityRuleList);
    ctx.report("Before tuning", before.findings.map((f) => ({ rule: f.rule, severity: f.severity, message: f.message })));
    ctx.report("After project tuning", afterTuning.findings.map((f) => ({ rule: f.rule, severity: f.severity, severityFrom: f.severityFrom, setBy: f.setBy })));
    ctx.report("After declaring run support", { total: afterSupport.total, supportedRun: routes.supportedRun(ctx, hanger.id) });
  },
});
