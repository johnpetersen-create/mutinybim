/**
 * @jest-environment node
 *
 * Showcase S-611: a two-story wood house's gravity load path from the roof to its footings, under stated synthetic
 * area loads, with reactions that balance the loads applied and the two gable ridge posts reported.
 */
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { buildViewScene, commandSchema, executeCommand, sheetProof, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { gravityTransferOf, gravityTransferSheetSpec } from "@permitzip/bim-pack-structural";
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { GRAVITY_TRANSFER_GROUP, GRAVITY_TRANSFER_IDS, GRAVITY_TRANSFER_SHEET } from "../src/seed/showcase-gravity-transfer";

const model = createShowcaseDemoModel("showcase-s611");
const ids = GRAVITY_TRANSFER_IDS;
const LB = 4.4482216152605;
const el = (m: ModelState, id: string): BimElement => {
  const e = m.elements[id];
  if (!e) throw new Error(`${id} missing`);
  return e;
};
const read = (m: ModelState) => withModelStatePacks(m, () => gravityTransferOf(m.elements, el(m, ids.transfer)));
const findings = (m: ModelState) => withModelStatePacks(m, () => {
  const engine = new LintEngine();
  engine.build(m, []);
  return engine.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.elementIds.includes(ids.transfer));
});
const lb = (n: number | undefined) => (n ?? 0) / LB;

describe("Showcase S-611: gravity load path", () => {
  it("carries every stated load to the footings, and balances: 548 ft² of floor and 624 ft² of roof", () => {
    const r = read(model);
    if (!r) throw new Error("no read");
    expect(r.result.missing).toEqual([]);
    // Floor 24 x 24 ft less the 4 x 7 ft hole; roof 24 x 26 ft on plan.
    // Within 0.1%: the Showcase places its corners on whole millimetres.
    const near = (got: number, want: number) => expect(Math.abs(got / want - 1)).toBeLessThan(0.001);
    near(lb(r.result.equilibrium.applied.floor_live), 548 * 40);
    near(lb(r.result.equilibrium.applied.roof_live), 624 * 20);
    near(lb(r.result.equilibrium.applied.snow), 624 * 25);
    near(lb(r.result.equilibrium.applied.dead), 548 * 10 + 624 * 15);
    for (const c of ["dead", "floor_live", "roof_live", "snow"] as const) expect(Math.abs(lb(r.result.equilibrium.residual[c]))).toBeLessThan(0.01);
    expect(r.result.foundations.map((f) => f.id).sort()).toEqual([...ids.footings].sort());
  });

  it("the checks find no error, and warn of the two gable ridge posts on walls and that nothing is reviewed", () => {
    const f = findings(model);
    expect(f.filter((x) => x.severity === "error").map((x) => x.message)).toEqual([]);
    expect(f.filter((x) => /concentrated load on wall/.test(x.message))).toHaveLength(2);
    expect(f.some((x) => x.rule === "struct.gravity_transfer_coordination")).toBe(false);
  });

  it("prints the schedule with its stated loads and sources, every bearing geometric", () => {
    withModelStatePacks(model, () => {
      const s = gravityTransferSheetSpec(model, { subjectId: ids.transfer as never, options: {} });
      if ("refused" in s) throw new Error(s.refused);
      const titles = (s.sections ?? []).map((x) => x.title).join(" | ");
      for (const t of ["Stated loads", "Foundation reactions", "Equilibrium", "Review"]) expect(titles).toContain(t);
      expect(s.citations.map((c) => c.section)).toContain("Not for construction");
    });
  });

  it("draws the path on the Level 1 plan: every footing's reaction, the girder posts, and the ridge posts above in halftone", () => {
    const prims = withModelStatePacks(model, () => buildViewScene(model, ids.planL1).scene.primitives);
    const texts = prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    for (const f of ids.footings) expect(texts.some((t) => t.startsWith(`R ${f}:`))).toBe(true);
    expect(texts.filter((t) => /^G1-post-\d: D /.test(t))).toHaveLength(3);
    expect(texts.filter((t) => /^RB1-post-\d above: D /.test(t))).toHaveLength(3);
    // Under the two ridge posts at the gables, and under the upper window's two jambs.
    expect(texts.filter((t) => t === "POST NEEDED?")).toHaveLength(4);
    // The four lower walls with their line loads; the upper walls only in halftone, unlabelled.
    expect(texts.filter((t) => /^s611-w1-\w+: D \S+ [pk]lf/.test(t))).toHaveLength(4);
    expect(texts.some((t) => t.startsWith("s611-w2-"))).toBe(false);
  });

  it("is hidden outside its sheet and kept out of the building's wall and footing schedules", () => {
    expect(model.elements[GRAVITY_TRANSFER_GROUP]).toMatchObject({ entry: { type: "group", defaultVisibility: "hide" } });
    const rowsOf = (viewId: string) => {
      const v = model.elements[viewId];
      if (v?.kind !== "view" || !v.props?.scheduleV2) throw new Error(`${viewId} missing`);
      return openScheduleWithFallback(model, v.props.scheduleV2, { viewId: v.id, revision: model.revision }).rows().rowElementIds?.flat() ?? [];
    };
    const walls = rowsOf("view-sched-walls");
    for (const w of [...ids.lowerWalls, ...ids.upperWalls]) expect(walls).not.toContain(w);
    const footings = rowsOf("view-sched-footings");
    for (const f of ids.footings) expect(footings).not.toContain(f);
  });

  it("prints with nothing overlapping or cut off", () => {
    const proof = sheetProof(model, GRAVITY_TRANSFER_SHEET, { projectName: "Showcase" });
    expect(proof.counts).toMatchObject({ collision: 0, unit_leak: 0, note_overhang: 0, viewport_overlap: 0, viewport_overhang: 0 });
  });

  it("prints no generated feet, inches or pounds once the model is metric", () => {
    const r = executeCommand(model, commandSchema.parse({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" }));
    if (!r.ok) throw new Error(r.error.message);
    const proof = sheetProof(r.model, GRAVITY_TRANSFER_SHEET, { projectName: "Showcase" });
    expect(proof.findings.filter((f) => f.kind === "unit_leak" && f.source === "generated").map((f) => f.message)).toEqual([]);
  });
});
