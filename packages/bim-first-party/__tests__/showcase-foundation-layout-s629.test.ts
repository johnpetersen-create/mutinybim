/**
 * @jest-environment node
 *
 * Showcase S-629: a house foundation laid out from named bearing walls and
 * posts. What the model measures is what the plan says, the partition has
 * nothing under it, and the sheet prints clean.
 */
import { createShowcaseDemoModel } from "../src/seed/showcase";
import { FOUNDATION_LAYOUT_DESIGN, FOUNDATION_LAYOUT_IDS, FOUNDATION_LAYOUT_INPUTS, FOUNDATION_LAYOUT_SHEET, FOUNDATION_LAYOUT_VIEWS } from "../src/seed/showcase-foundation-layout";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { buildSheetSceneFor, sceneToSvg, scheduleV2Paper, sheetProof, type ModelState } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { FOUNDATION_CHECK_KEY, foundationCheckStale, storedFoundationCheck, foundationForOf, footingButt, planFoundation, wallSupportStatus } from "@permitzip/bim-pack-structural";

const model = createShowcaseDemoModel("showcase-s617");
const ids = FOUNDATION_LAYOUT_IDS;
const plan = planFoundation(FOUNDATION_LAYOUT_INPUTS);
const FT3 = 304.8 ** 3;

describe("Showcase S-629", () => {
  it("prints clean", () => {
    expect(withModelStatePacks(model, () => sheetProof(model, FOUNDATION_LAYOUT_SHEET).findings)).toEqual([]);
  });

  it("marks the strips that run into others beside them, not on the wall they meet", () => {
    const text = withModelStatePacks(model, () => sceneToSvg(buildSheetSceneFor(model, FOUNDATION_LAYOUT_SHEET, { projectName: "Showcase" })));
    for (const mark of ["F2", "F3", "F4", "F5", "F8", "F10", "L1", "L2"]) {
      expect(text).toContain(`>S629-${mark}<`);
      expect(text).not.toContain(`S629-${mark} (`);
    }
  });

  it("identifies the actual laid strips and step pieces in the footing schedule", () => {
    const view = model.elements[FOUNDATION_LAYOUT_VIEWS.footings];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("no schedule");
    const def = view.props.scheduleV2;
    const paper = withModelStatePacks(model, () => scheduleV2Paper(model, def));
    if (paper.kind !== "list") throw new Error("not a list");
    const rows = paper.table.evaluated.rows;
    expect(rows.map((r) => r[1])).toEqual(expect.arrayContaining(["Continuous", "Pad", "Step leg", "Step infill"]));
    expect(rows.some((r) => r[1] === "Unspecified")).toBe(false);
    expect(rows.some((r) => r[1] === "Continuous" && r[2] === "Curved")).toBe(true);
  });

  it("schedules the concrete the plan worked out, by a separate measure", () => {
    const view = model.elements[FOUNDATION_LAYOUT_VIEWS.concrete];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("no schedule");
    const def = view.props.scheduleV2;
    const paper = withModelStatePacks(model, () => scheduleV2Paper(model, def));
    if (paper.kind !== "list") throw new Error("not a list");
    const row = (name: string) => paper.table.evaluated.rows.find((r) => r[0] === name)!;
    expect(row("Continuous Footings")[2]).toContain(((plan.concreteMm3.strips + plan.concreteMm3.legs) / FT3).toFixed(1));
    expect(row("Pad Footings")[2]).toContain((plan.concreteMm3.pads / FT3).toFixed(1));
    expect(row("Pedestals")[2]).toContain((plan.concreteMm3.pedestals / FT3).toFixed(1));
  });

  it("has a footing under every named wall and post, none under the partition, and every butt working", () => {
    withModelStatePacks(model, () => {
      const hosts = [...ids.footings, ...ids.pedestals].map((id) => foundationForOf(model.elements[id]));
      expect(new Set(hosts)).toEqual(new Set([...ids.walls, ...ids.posts]));
      expect(Object.values(model.elements).some((e) => foundationForOf(e) === ids.partition)).toBe(false);
      for (const s of plan.strips.filter((x) => x.buttsTo.length > 0)) {
        const butt = footingButt(model.elements, model.elements[s.hostId.replace("-w-", "-f-")]!);
        expect(butt?.inactive).toEqual([]);
        expect((butt?.volumeMm3 ?? 0) / s.volumeMm3).toBeCloseTo(1, 5);
      }
      for (const id of ids.stems) expect(wallSupportStatus(model.elements, model.elements[id]!, "imperial").state).toBe("ok");
    });
  });

  it("keeps a check on every footing but a step's own pieces and on each stem wall with stated fill, met but for the one left failing", () => {
    withModelStatePacks(model, () => {
      const held = Object.keys(FOUNDATION_LAYOUT_DESIGN.stems ?? {}).map((id) => id.replace("s617-w-", "s617-s-"));
      expect(held).toHaveLength(6);
      for (const id of [...ids.strips, ...ids.pads, ...held]) {
        expect({ id, kept: storedFoundationCheck(model.elements[id]!) }).toMatchObject({ kept: { status: id === "s617-f-lower" ? "over" : "ok" } });
        expect(foundationCheckStale(model, model.elements[id]!)).toBeNull();
      }
    });
    expect(ids.legs.every((id) => !(FOUNDATION_CHECK_KEY in ((model.elements[id] as { values?: object }).values ?? {})))).toBe(true);
  });

  it("has nothing against it but the lower garden wall's slide and step, left failing on purpose", () => {
    const own = new Set<string>([...ids.walls, ids.partition, ...ids.posts, ...ids.footings, ...ids.stems, ...ids.pedestals]);
    const alone: ModelState = { ...model, elements: Object.fromEntries(Object.entries(model.elements).filter(([id, e]) => id.startsWith("s617-") || e.kind === "level")) };
    const found = withModelStatePacks(alone, () => { const e = new LintEngine(); e.build(alone, []); return e.check({ config: DEFAULT_LINT_CONFIG }).filter((f) => f.rule.startsWith("struct.") && f.elementIds.some((id) => own.has(id))); });
    expect(found.map((f) => `${f.elementIds[0]}: ${f.message}`)).toEqual([
      's617-f-garden: Footing step S629-F6 to S629-F7: the step is 6", not a whole number of 8" courses.',
      's617-f-garden: Footing step S629-F6 to S629-F7: the bottom drops right at the riser; keep the last drop 8" back.',
      "s617-f-garden: This footing was laid with bars at a junction that don't carry its own on.",
      "s617-f-lower: This footing was laid with a check that isn't met.",
    ]);
  });
});
