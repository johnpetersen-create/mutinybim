/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import type { DuctInsulation } from "@permitzip/bim-kernel";
import { withPackSet } from "@permitzip/bim-kernel/packs";
import { checkRouteLegs, checkRouteSpan, routeFinishPlan } from "@permitzip/bim-kernel/rated-routes";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DUCT_CEILING_CLEARANCE_RULE_ID, routeCrossingRules } from "../src/lint/route-crossings";
import { M14_SET, ratedWalls, routeSupply, withDamperType } from "./m14-fixtures";

const wrap = { kind: "wrap", thicknessMm: 25.4 } as const;

function sample(insulation: DuctInsulation | null, height = 254, elevationMm = 3048) {
  const m = new Log(withDamperType(ratedWalls("wrap").head, "t-fsd", "fire_smoke"));
  m.ok({ type: "create_ceiling", ceilings: [{
    ceilingId: "soffit", levelId: "L1", heightMm: 3235,
    outline: [{ x: 500, y: -1000 }, { x: 2500, y: -1000 }, { x: 2500, y: 1000 }, { x: 500, y: 1000 }],
  }] });
  const route = routeSupply("air");
  m.ok({ ...route, size: { ...route.size, height }, elevationMm, insulation });
  return m;
}

it("checks the wrapped top against the 50.8 mm clearance and preserves the liner's bare outside", () => {
  withPackSet(M14_SET, () => {
    const findings = (m: Log) => {
      const engine = new LintEngine(routeCrossingRules);
      engine.build(m.head);
      return engine.check({ config: DEFAULT_LINT_CONFIG }).filter(f => f.rule === DUCT_CEILING_CLEARANCE_RULE_ID);
    };
    // At 3048 mm, 3235 - (3048 + 254 / 2) = 60 mm bare, 34.6 mm with wrap.
    expect(findings(sample(null))).toEqual([]);
    expect(findings(sample({ kind: "liner", thicknessMm: 25.4 }))).toEqual([]);
    const wrapped = sample(wrap);
    const clearance = findings(wrapped);
    expect(clearance.map(f => f.elementIds)).toEqual([["air-s1", "soffit"]]);
    expect(clearance[0]?.message).toContain("1 3/8");
    expect(findings(sample(null, 304.8))).toHaveLength(1);
    const leg = checkRouteLegs(wrapped.head, ["air-s1"])[0];
    expect(leg?.hits.find(h => h.hostId === "soffit")?.message).toContain(`wrapped top to 10'-5 5/16"`);
    // 3235 - 50.8 = 3184.2 mm max outside top. Centre at 3184.2 - (127 + 25.4) = 3031.8 mm.
    expect(clearance[0]?.message).toContain(`wrapped top to 10'-5 5/16"`);
    expect(findings(sample(wrap, 254, 3031.8))).toEqual([]);
    expect(findings(sample(wrap, 254, 3032))).toHaveLength(1);
  });
});

it("flags a ceiling through the wrap, but a damper in the wrap cannot serve the crossing", () => {
  withPackSet(M14_SET, () => {
    const m = sample(wrap, 254, 3090);
    // The damper is 140 mm above centre, between the bare and wrapped faces.
    m.ok({ type: "place_part", partId: "above", typeId: "t-fsd", levelId: "L1", position: { x: 3000, y: 0 }, offsetMm: 3230 });
    const plan = routeFinishPlan(m.head, ["air-s1"], "check");
    expect(plan.placed.map(hit => hit.hostId)).toEqual(["corridor", "smoke"]);
    expect(plan.left.find(row => row.hit.hostId === "soffit")?.hit.message).toContain("through");
  });
});

it("previews the outside bottom and rejects invalid thicknesses without a stored run", () => {
  withPackSet(M14_SET, () => {
    const m = sample(null);
    // A different, unsaved span above the soffit. The bottom of the wrap just touches it at 25 mm.
    const span = { kind: "run_segment", serviceId: "supply_air", levelId: "L1", start: { x: 500, y: 0 }, end: { x: 2000, y: 0 },
      bottomMm: 3260, topMm: 3514, widthMm: 355.6 };
    const preview = (wrapMm: number) => checkRouteSpan(m.head, { ...span, wrapMm });
    expect(preview(25)).toEqual([]);
    expect(preview(25.4)).toMatchObject([{ hostId: "soffit" }]);
    expect(preview(-1)).toHaveProperty("refused");
    expect(preview(NaN)).toHaveProperty("refused");
  });
});
