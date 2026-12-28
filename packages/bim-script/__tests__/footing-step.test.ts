/**
 * @jest-environment node
 *
 * The typical footing step. Before: nothing in the model knew a step in a continuous footing. A top of footing that
 * changed was two plain footings at different heights, nothing made the higher one's bottom step down to meet the lower
 * one's, and nothing said when a step was abrupt, too deep, too tight or off the masonry courses.
 *
 * Fails on the code before it: building.footingStep and the struct.footing_step rule did not exist.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE, executeCommand, withUpgradePolicy, type BimElement, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installedFirstPartyPacks, PackSet, runPackLint, withPackSet } from "@permitzip/bim-pack";
import { FOOTING_STEP_RULE_ID, findFootingSteps, footingStepProblems, planFootingStep, readFootingSteps } from "@permitzip/bim-pack-structural";
import { building, checks, defineScript, runScript, sliceModel, units } from "../src";

const SET = PackSet.create([...installedFirstPartyPacks()]);
withPackSet(SET, () => installFirstPartyAddOns());

const IN = 25.4;
type Ctx = Parameters<typeof building.footingStep>[0];

async function batches(model: ModelState, run: (ctx: Ctx) => void): Promise<Command[]> {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [ELEMENTS_CORE_FEATURE, ELEMENTS_CREATE_FEATURE]), values: {}, scriptHash: "sha256:footing-step" });
  if (out.kind !== "edits") throw new Error(`Expected edits, got ${out.kind}`);
  return out.batches as Command[];
}
const applyAll = (model: ModelState, commands: readonly Command[]): ModelState =>
  withUpgradePolicy(
    () => true,
    () => {
      let m = model;
      for (const c of commands) {
        const r = executeCommand(m, c);
        if (!r.ok) throw new Error(r.error.message);
        m = { ...r.model, revision: (m.revision + 1) as Revision };
      }
      return m;
    },
  );
const apply = async (model: ModelState, run: (ctx: Ctx) => void) => applyAll(model, await batches(model, run));
const empty = (): ModelState => ({ modelId: "fs", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const p = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
const stepFindings = (m: ModelState, config?: Parameters<typeof runPackLint>[2]) => runPackLint(m, SET, config).filter((f) => f.rule === FOOTING_STEP_RULE_ID);

/** The footing step the kit builds: a 2 ft strip, 12 in. thick, top 12 in. below the level, dropping `riseIn` at x = 20 ft. */
const kitStep = (riseIn: number, extra: Partial<Parameters<typeof building.footingStep>[1]> = {}) =>
  apply(empty(), (ctx) => {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
    building.footingStep(ctx, { level, at: p(20, 0), towardLowDeg: 0, width: units.ft(2), thickness: units.in(12), highTop: units.in(-12), rise: units.in(riseIn), mark: "WF1", lowMark: "WF2", ...extra });
  });

/** Two plain footings, 20 ft each, meeting at x = 20 ft, the second `riseIn` lower: the same change with no stepped bottom. */
const abrupt = (riseIn: number) =>
  apply(empty(), (ctx) => {
    const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
    building.footing(ctx, { id: "HI", level, at: p(10, 0), width: units.ft(20), depth: units.ft(2), thickness: units.in(12), baseOffset: units.in(-12), mark: "HI" });
    building.footing(ctx, { id: "LO", level, at: p(30, 0), width: units.ft(20), depth: units.ft(2), thickness: units.in(12), baseOffset: units.in(-12 - riseIn), mark: "LO" });
  });

describe("planning a step", () => {
  it("splits a 16 in. rise into two 8 in. drops, 16 in. apart, the last 8 in. back from the riser", () => {
    const r = planFootingStep({ riseMm: 16 * IN });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    r.plan.dropsMm.forEach((d) => expect(d / IN).toBeCloseTo(8, 6));
    expect(r.plan.dropsMm).toHaveLength(2);
    expect(r.plan.stationsMm.map((s) => s / IN)[0]).toBeCloseTo(24, 6);
    expect(r.plan.stationsMm.map((s) => s / IN)[1]).toBeCloseTo(8, 6);
    // The top steps down in the same two stages, the risers 16 in. apart too.
    expect(r.plan.topRunsMm.map((d) => d / IN)).toEqual([16]);
  });

  it("splits a 24 in. rise into three 8 in. stages, not two 12 in. ones, so every riser aligns with the courses", () => {
    const r = planFootingStep({ riseMm: 24 * IN });
    expect(r.ok && r.plan.dropsMm.map((d) => Math.round(d / IN))).toEqual([8, 8, 8]);
    expect(r.ok && r.plan.topRunsMm).toHaveLength(2);
  });

  it("uses one stage for a one-course rise", () => {
    const r = planFootingStep({ riseMm: 8 * IN });
    expect(r.ok && r.plan.dropsMm).toHaveLength(1);
    expect(r.ok && r.plan.topRunsMm).toEqual([]);
  });

  it("uses as many drops as the rise needs when each is at most 24 in.", () => {
    const r = planFootingStep({ riseMm: 72 * IN });
    expect(r.ok && r.plan.dropsMm.length).toBe(3);
    expect(r.ok && r.plan.dropsMm.every((d) => d <= 24 * IN + 1e-6)).toBe(true);
    // The run between two drops is twice the larger drop, and the plan meets every limit it is held to.
    if (r.ok) expect(footingStepProblems({ riseMm: r.plan.riseMm, drops: r.plan.dropsMm.map((dropMm, i) => ({ dropMm, stationMm: r.plan.stationsMm[i]! })) })).toEqual([]);
  });

  it.each([
    ["a rise off the masonry courses", { riseMm: 10 * IN }, /whole number of 8 in\. courses/],
    ["a rise with fewer drops than it needs", { riseMm: 40 * IN, stages: 1 }, /needs at least 2 drops/],
    ["a last drop closer than 8 in. to the riser", { riseMm: 16 * IN, riserOffsetMm: 4 * IN }, /at least 8 in\. back from the riser/],
    ["a rise that no equal stages split into whole courses", { riseMm: 56 * IN }, /cannot be split into/],
    ["stages that fall off the courses", { riseMm: 24 * IN, stages: 2 }, /not a whole number of 8 in\. courses; each riser must align/],
    ["no rise", { riseMm: 0 }, /positive length/],
  ])("refuses %s", (_what, input, words) => {
    const r = planFootingStep(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(words);
  });
});

describe("building.footingStep", () => {
  it("builds a higher footing with a stepped bottom that meets the lower footing's bottom", async () => {
    const m = await kitStep(16);
    const feet = Object.values(m.elements).filter((e) => e.kind === "component");
    // The higher footing, the one between the two risers and the lowest: the bottom pieces are joined into the higher one.
    expect(feet).toHaveLength(3);
    const high = feet.find((e) => e.kind === "component" && e.values?.["mark"] === "WF1");
    const low = feet.find((e) => e.kind === "component" && e.values?.["mark"] === "WF2");
    const mid = feet.find((e) => e.kind === "component" && e.values?.["mark"] === "WF1-1");
    if (high?.kind !== "component" || low?.kind !== "component" || mid?.kind !== "component") throw new Error("missing a footing");
    const steps = readFootingSteps(high.values);
    expect(steps.kind).toBe("ok");
    if (steps.kind !== "ok") return;
    [12, 20, 28].forEach((inches, i) => expect((steps.steps[i]?.thicknessMm ?? 0) / IN).toBeCloseTo(inches, 6));
    expect(steps.steps).toHaveLength(3);
    // The tops differ by the rise and the bottoms meet at the riser: high top - 28 in. = low top - 12 in.
    const top = (e: Extract<BimElement, { kind: "component" }>) => (e.placement?.kind === "point" ? e.placement.offsetMm : NaN);
    expect(top(high) - top(low)).toBeCloseTo(16 * IN, 6);
    expect(top(high) - 28 * IN).toBeCloseTo(top(low) - 12 * IN, 6);
    // The footing between the risers has its top one drop lower and is thicker than T by the drop still to come, so its bottom meets both.
    expect(top(high) - top(mid)).toBeCloseTo(8 * IN, 6);
    expect((mid.values?.["struct.footing_thickness_mm"] as number) / IN).toBeCloseTo(20, 6);
    expect(top(mid) - 20 * IN).toBeCloseTo(top(low) - 12 * IN, 6);
  });

  it("raises no footing-step finding on the step it builds, from one course to the two-drop maximum", async () => {
    for (const rise of [8, 16, 32, 48]) {
      const m = await kitStep(rise);
      expect(stepFindings(m)).toEqual([]);
      expect(findFootingSteps(m.elements)).toHaveLength(rise === 8 ? 1 : 2);
    }
  });

  it("builds the same step in any direction", async () => {
    const m = await kitStep(16, { towardLowDeg: 135, at: p(20, 30) });
    expect(findFootingSteps(m.elements)).toHaveLength(2);
    expect(stepFindings(m)).toEqual([]);
  });

  it.each([0, 37])("uses the stepped bottom when both runs are short at %d degrees", async (towardLowDeg) => {
    const m = await kitStep(8, { width: units.ft(3), highLength: units.in(16), lowLength: units.in(16), towardLowDeg });
    const joints = findFootingSteps(m.elements);
    expect(joints).toHaveLength(1);
    expect(stepFindings(m)).toEqual([]);
    const low = m.elements[joints[0]!.lowId];
    if (low?.kind !== "component" || low.placement?.kind !== "point") throw new Error("Missing low run");
    const edited = { ...low, placement: { ...low.placement, offsetMm: low.placement.offsetMm + IN } };
    const changed = { ...m, elements: { ...m.elements, [low.id]: edited } };
    expect(stepFindings(changed).some(f => /not a whole number of/.test(f.message))).toBe(true);
  });

  it.each([0, 37])("checks both joints through a 16-inch run in a 36-inch footing turned %d degrees", async (towardLowDeg) => {
    const m = await kitStep(16, { width: units.ft(3), towardLowDeg });
    const joints = findFootingSteps(m.elements);
    expect(joints).toHaveLength(2);
    expect(stepFindings(m)).toEqual([]);
    const middleId = joints.find((a) => joints.some((b) => b.highId === a.lowId))?.lowId;
    const middle = middleId && m.elements[middleId];
    if (!middle || middle.kind !== "component" || middle.placement?.kind !== "point") throw new Error("Missing intermediate run");
    const edited = { ...middle, placement: { ...middle.placement, offsetMm: middle.placement.offsetMm + IN } };
    const offCourse = { ...m, elements: { ...m.elements, [middle.id]: edited } };
    expect(findFootingSteps(offCourse.elements)).toHaveLength(2);
    expect(stepFindings(offCourse).some((finding) => /not a whole number of/.test(finding.message))).toBe(true);
  });

  it("builds a real last layer even when the project sets no minimum setback", async () => {
    const build = (offset?: number) => apply(empty(), (ctx) => {
      checks.configureRules(ctx, { layer: "project", rules: { [FOOTING_STEP_RULE_ID]: {
        params: { course_in: 0, min_riser_offset_in: 0, max_drop_in: 7 },
      } }, note: "Cast in place" });
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      building.footingStep(ctx, {
        level, at: p(20, 0), towardLowDeg: 0, width: units.ft(2), thickness: units.in(12), highTop: units.in(-12), rise: units.in(18),
        ...(offset === undefined ? {} : { riserOffset: units.in(offset) }),
      });
    });
    for (const [offset, expected] of [[undefined, 8], [4, 4]] as const) {
      const drops = findFootingSteps((await build(offset)).elements).flatMap((s) => s.profile.drops);
      expect(drops).toHaveLength(3);
      expect(Math.min(...drops.map((d) => d.stationMm)) / IN).toBeCloseTo(expected);
    }
    await expect(build(0)).rejects.toThrow(/positive setback/);
  });

  it("uses the project's course, maximum drop and setback when planning the step", async () => {
    const m = await apply(empty(), (ctx) => {
      checks.configureRules(ctx, { layer: "project", rules: { [FOOTING_STEP_RULE_ID]: {
        params: { course_in: 0, min_riser_offset_in: 12, max_drop_in: 7 },
      } }, note: "Cast in place" });
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      building.footingStep(ctx, { level, at: p(20, 0), towardLowDeg: 0, width: units.ft(2), thickness: units.in(12), highTop: units.in(-12), rise: units.in(18) });
    });
    const steps = findFootingSteps(m.elements);
    expect(steps).toHaveLength(3);
    for (const { profile } of steps) {
      expect(profile.riseMm / IN).toBeCloseTo(6);
    }
    const drops = steps.flatMap(s => s.profile.drops);
    expect(drops).toHaveLength(3);
    expect(Math.min(...drops.map(d => d.stationMm)) / IN).toBeCloseTo(12);
  });

  it("holds a step it builds to the limits when they are tightened", async () => {
    const m = await kitStep(16);
    // A project that allows only 6 in. a drop is told about the two 8 in. drops.
    const findings = stepFindings(m, { config: { rule_overrides: { [FOOTING_STEP_RULE_ID]: { params: { max_drop_in: 6 } } } } as never });
    expect(findings.length).toBeGreaterThan(0);
    expect(findings.every((f) => /over the .* maximum/.test(f.message))).toBe(true);
  });

  it.each([
    ["a rise off the masonry courses", { rise: units.in(10) }, /whole number of 8 in\. courses/],
    ["too few drops for the rise", { rise: units.in(40), stages: 1 }, /needs at least 2 drops/],
    ["a last drop too close to the riser", { riserOffset: units.in(4) }, /at least 8 in\. back from the riser/],
    ["a rise whose stepped bottom is more text than a footing stores", { rise: units.in(32), stages: 4 }, /can't be stored yet/],
    ["a higher footing that stops before its first drop", { highLength: units.in(20) }, /does not reach past its first drop/],
    ["a rise that is not a length", { rise: units.of("angle", 5, "deg" as never) }, /is a length/],
    ["an option it doesn't take", { stand: units.in(4) } as never, /stand/],
  ])("refuses %s", async (_what, extra, words) => {
    await expect(kitStep(16, extra as never)).rejects.toThrow(words);
  });
});

describe("the struct.footing_step rule", () => {
  it("reads a leg under a flush strip as buried only with full plan and elevation contact", async () => {
    const m = await abrupt(12);
    const cover = (width: number, depth: number, thickness: number) => apply(m, (ctx) => {
      building.footing(ctx, { id: "CAP", level: "L1", at: p(20 + width / 2, 0), width: units.ft(width), depth: units.ft(depth), thickness: units.in(thickness), baseOffset: units.in(-12), mark: "CAP" });
    });
    expect(findFootingSteps((await cover(20, 2, 12)).elements)).toEqual([]);
    for (const candidate of [await cover(19, 2, 12), await cover(20, 1.98, 12), await cover(20, 2, 11)]) {
      expect(findFootingSteps(candidate.elements)).toEqual([expect.objectContaining({ highId: "HI", lowId: "LO" })]);
    }
  });

  it("says an abrupt step has its bottom dropping right at the riser", async () => {
    const findings = stepFindings(await abrupt(16));
    expect(findings).toHaveLength(1);
    expect(findings[0]?.elementIds).toEqual(["HI", "LO"]);
    expect(findings[0]?.severity).toBe("warning");
    expect(findings[0]?.message).toMatch(/drops right at the riser/);
    expect(findings[0]?.message.length).toBeLessThanOrEqual(160);
  });

  it("says a drop over 24 in. is too deep, and a step off the courses is off the courses", async () => {
    const deep = stepFindings(await abrupt(40));
    expect(deep.some((f) => /over the .* maximum/.test(f.message))).toBe(true);
    const off = stepFindings(await abrupt(10));
    expect(off.some((f) => /not a whole number of/.test(f.message))).toBe(true);
  });

  it("says two drops closer than twice the drop are too close", async () => {
    // A hand-made stepped bottom: 8 in. drops 12 in. apart, the last 8 in. from the riser. The detail wants 16 in.
    const m = await apply(empty(), (ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      const common = { level, width: units.ft(20), depth: units.ft(2), baseOffset: units.in(-12) } as const;
      building.footing(ctx, { id: "A0", ...common, at: p(10, 0), thickness: units.in(12), mark: "HI" });
      building.footing(ctx, { id: "A1", level, width: units.in(20), depth: units.ft(2), baseOffset: units.in(-12), at: { x: units.in(240 - 10), y: units.ft(0) }, thickness: units.in(20) });
      building.footing(ctx, { id: "A2", level, width: units.in(8), depth: units.ft(2), baseOffset: units.in(-12), at: { x: units.in(240 - 4), y: units.ft(0) }, thickness: units.in(28) });
      building.joinFootings(ctx, { footings: ["A0", "A1", "A2"], survivor: "A0" });
      building.footing(ctx, { id: "LO", ...common, at: p(30, 0), thickness: units.in(12), baseOffset: units.in(-28), mark: "LO" });
    });
    const findings = stepFindings(m);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.message).toMatch(/two drops are .* apart, under the .* minimum/);
  });

  it("reads footings that do not meet, or meet at a different width, as no step", async () => {
    const apart = await apply(empty(), (ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      building.footing(ctx, { id: "HI", level, at: p(10, 0), width: units.ft(20), depth: units.ft(2), thickness: units.in(12), baseOffset: units.in(-12), mark: "HI" });
      // 3 ft clear of the first: a separate footing, not a step.
      building.footing(ctx, { id: "LO", level, at: p(33, 0), width: units.ft(20), depth: units.ft(2), thickness: units.in(12), baseOffset: units.in(-28), mark: "LO" });
    });
    expect(findFootingSteps(apart.elements)).toEqual([]);
    const narrower = await apply(empty(), (ctx) => {
      const level = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.ft(0) });
      building.footing(ctx, { id: "HI", level, at: p(10, 0), width: units.ft(20), depth: units.ft(2), thickness: units.in(12), baseOffset: units.in(-12), mark: "HI" });
      building.footing(ctx, { id: "LO", level, at: p(30, 0), width: units.ft(20), depth: units.ft(3), thickness: units.in(12), baseOffset: units.in(-28), mark: "LO" });
    });
    expect(findFootingSteps(narrower.elements)).toEqual([]);
    expect(stepFindings(apart)).toEqual([]);
  });

  it("raises nothing where two footings meet at the same top", async () => {
    expect(stepFindings(await abrupt(0))).toEqual([]);
  });
});
