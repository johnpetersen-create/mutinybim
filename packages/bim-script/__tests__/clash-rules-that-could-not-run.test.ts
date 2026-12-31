// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A rule asked for by name that can't run on this model says so, in the words the editor's Check coverage panel uses
 * (`LintEngine.availability`). Before, `no-host` on a model with no ceilings listed only the light whose type says
 * nothing, so the ceiling sensor beside it looked checked and clean.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { builtinPartType, withUpgradePolicy, type LinkedSurfaceSource, type ModelState } from "@permitzip/bim-kernel";
import { LINT_RULE_POINT, LintEngine, linkedIndexesFromSources, readLintConfig, type RuleDef } from "@permitzip/bim-lint";
import { PACK_CONTRACT_VERSION, PackSet, contribute, definePack, withPackSet } from "@permitzip/bim-pack";
import { LAYER_THICKNESS_RULE } from "@permitzip/bim-pack-architecture";
import { checks, defineScript, runScript, sliceModel } from "@permitzip/bim-script";
import { Model } from "../../bim-lint/__tests__/fixtures";
import { evaluateClashReport, type ClashType } from "../src/kit-checks";

installFirstPartyAddOns();

const SENSOR = builtinPartType("builtin:occupancy-sensor-ceiling@1")!.definition;
const { hosting: _says, ...SAYS_NOTHING } = SENSOR;
const NAMED = { onlyRules: ["no-host"] };
const WHY = "No ceilings in this model or its linked models to check against";
const NOT_RUN = [{ rule: "no-host", title: expect.stringContaining("made for a ceiling"), reason: WHY }];

/** A ceiling sensor and a light whose type says nothing, in mid-air, with no ceiling anywhere. */
function bare(): Model {
  const m = new Model();
  m.ok({ type: "place_part", partId: "sensor", typeId: "test:sensor", partType: SENSOR, levelId: "lvl-1", position: { x: 1000, y: 1000 }, offsetMm: 1500, mark: "OS-1" });
  m.ok({ type: "place_part", partId: "light", typeId: "test:light", partType: { ...SAYS_NOTHING, category: "lighting_fixture" }, levelId: "lvl-1", position: { x: 3000, y: 1000 }, offsetMm: 1500, mark: "L-1" });
  return m;
}

/** The architect's linked model: one ceiling, far from both. */
const LINKED: readonly LinkedSurfaceSource[] = [{
  modelId: "arch", label: "Architecture", discipline: "architecture", storeys: [],
  elements: [{ globalId: "clg", name: "Ceiling", ifcClass: "IFCCOVERING", kind: "covering", storey: null, box: [50_000, 50_000, 2600, 60_000, 60_000, 2620] }],
}];

function engineSays(model: ModelState, linked: readonly LinkedSurfaceSource[], includeLinked: boolean) {
  const engine = new LintEngine();
  engine.build(model, linkedIndexesFromSources(linked));
  return engine.availability(readLintConfig({ ruleset: "issue", include_linked: includeLinked })).find((r) => r.rule === "no-host");
}

describe("a rule asked for by name that can't run", () => {
  it("is listed with why, in the editor's words, and counts nothing as merely skipped", () => {
    const report = evaluateClashReport(bare().head, NAMED);
    expect(report).toMatchObject({ total: 0, not_run: NOT_RUN });
    expect(report.not_checked).toBeUndefined();
    expect(engineSays(bare().head, [], false)).toMatchObject({ available: false, reason: WHY });
  });

  it.each([["ids", { ids: ["sensor"] }], ["another id", { ids: ["light"], involving: true }], ["level", { level: "Level 1" }], ["summary", { detail: "summary" as const }]])("is listed when the check is narrowed (%s)", (_, narrowed) => {
    expect(evaluateClashReport(bare().head, { ...NAMED, ...narrowed }).not_run).toEqual(NOT_RUN);
  });

  it("runs once a linked model has a ceiling, and not when linked models are left out", () => {
    const { head } = bare();
    const linked = evaluateClashReport(head, NAMED, [], undefined, LINKED);
    expect(linked.not_run).toBeUndefined();
    expect(linked.findings).toEqual([expect.objectContaining({ rule: "no-host", elementIds: ["sensor"] })]);
    expect(linked.not_checked).toEqual([expect.objectContaining({ rule: "no-host", elementIds: ["light"] })]);
    expect(engineSays(head, LINKED, true)).toMatchObject({ available: true, notChecked: { count: 1 } });

    expect(evaluateClashReport(head, { ...NAMED, includeLinked: false }, [], undefined, LINKED).not_run).toEqual(NOT_RUN);
    expect(engineSays(head, LINKED, false)).toMatchObject({ available: false, reason: WHY });
    // A scope with only the light: nothing wrong found, and the light is still counted.
    expect(evaluateClashReport(head, { ...NAMED, ids: ["light"], involving: true }, [], undefined, LINKED)).toMatchObject({ total: 0, not_checked: [{ elementIds: ["light"] }] });
    expect(evaluateClashReport(head, { ...NAMED, ids: ["sensor"], involving: true }, [], undefined, LINKED).not_checked).toBeUndefined();
  });

  it("does not count losing the last ceiling as resolving a sensor or adding it as introducing a clash", () => {
    const m = bare();
    const before = m.head;
    withUpgradePolicy(() => true, () => m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "board", levelId: "lvl-1", heightMm: 2600, outline: [{ x: 5000, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 5000, y: 4000 }] }] }));
    const options = { ...NAMED, compare: true };
    const lost = evaluateClashReport(before, options, [], m.head);
    expect(lost).toMatchObject({ total: 0, not_run: NOT_RUN });
    expect(lost.changes).toBeUndefined();
    expect(lost.warning).toContain("no-host did not run on the edited model");
    const placement = evaluateClashReport(before, { types: ["placement"], ruleset: "issue", compare: true }, [], m.head);
    expect(placement.warning).toContain("no-host did not run on the edited model");
    expect(placement.changes).toBeUndefined();
    const added = evaluateClashReport(m.head, options, [], before);
    expect(added).toMatchObject({ total: 1, not_checked: [{ elementIds: ["light"] }] });
    expect(added.changes).toBeUndefined();
    expect(added.warning).toContain("no-host did not run on the input model");
    expect(evaluateClashReport(m.head, options, [], m.head).changes).toMatchObject({ retained: 1 });
  });

  it("stays out of an ordinary report, which would list every rule the model has nothing for", () => {
    const report = evaluateClashReport(bare().head);
    expect(report.not_run).toBeUndefined();
    expect(report.not_checked).toBeUndefined();
  });

  it("doesn't call the model bare when the script left its ceiling out", async () => {
    const m = bare();
    withUpgradePolicy(() => true, () => m.ok({ type: "create_ceiling", ceilings: [{ ceilingId: "board", levelId: "lvl-1", heightMm: 2600, outline: [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }] }] }));
    const script = defineScript({
      kind: "report", reads: { levels: true, kinds: ["part", "part_type"] }, parameters: {},
      run(ctx) { ctx.report("report", checks.clashReport(ctx, NAMED)); },
    });
    const output = await runScript(script, { slice: sliceModel(m.head, script.manifest.reads), values: {}, scriptHash: "sha256:not-run" });
    expect(output.report?.find((r) => r.label === "report")?.value).toMatchObject({ not_run: [{ rule: "no-host", reason: `${WHY} (in what this script read)` }] });
  });

  it("keeps a named rule's reason when the script changes an earlier report", async () => {
    const script = defineScript({
      kind: "report", reads: { all: true }, parameters: {},
      run(ctx) {
        const first = checks.clashReport(ctx, NAMED);
        Object.assign(first.not_run![0]!, { reason: "Edited by script" });
        ctx.report("second", checks.clashReport(ctx, NAMED));
      },
    });
    const output = await runScript(script, { slice: sliceModel(bare().head, script.manifest.reads), values: {}, scriptHash: "sha256:repeat" });
    expect(output.report?.find((r) => r.label === "second")?.value).toMatchObject({ not_run: NOT_RUN });
  });

  it("says when the types asked for leave the rule out, and lists no other rule they leave out", () => {
    const { head } = bare();
    const leftOut = [{ rule: "no-host", title: expect.stringContaining("made for a ceiling"), reason: "The types asked for (hard) leave it out" }];
    expect(evaluateClashReport(head, { ...NAMED, types: ["hard"] })).toMatchObject({ total: 0, not_run: leftOut });
    // The same answer with a ceiling to check against: there it is the types, and only the types, that stop it.
    expect(evaluateClashReport(head, { ...NAMED, types: ["hard"] }, [], undefined, LINKED).not_run).toEqual(leftOut);
    // Asked for by both, it is the missing ceiling.
    expect(evaluateClashReport(head, { ...NAMED, types: ["placement"] }).not_run).toEqual(NOT_RUN);
    expect(evaluateClashReport(head, { types: ["hard"] }).not_run).toBeUndefined();
    expect(evaluateClashReport(head, { types: ["hard"], onlyRules: ["clash-hard"] }).not_run).toBeUndefined();
  });

  it.each(["duplicates", "nearby_family"] as const)("is still listed when the types asked for are a proximity review (%s)", (type) => {
    expect(evaluateClashReport(bare().head, { ...NAMED, types: [type] }).not_run).toEqual([{ rule: "no-host", title: expect.stringContaining("made for a ceiling"), reason: `The types asked for (${type}) leave it out` }]);
  });

  it("withholds a before and after comparison of a rule the types leave out, and says why", () => {
    const { head } = bare();
    const compared = (types: readonly ClashType[]) => evaluateClashReport(head, { ...NAMED, types, compare: true }, [], head, LINKED);
    expect(compared(["duplicates"]).changes).toBeUndefined();
    expect(compared(["duplicates"]).warning).toContain("Could not compare clashes. no-host did not run on the edited model. The types asked for (duplicates) leave it out");
    expect(compared(["placement"]).changes).toMatchObject({ introduced: 0, resolved: 0 });
  });

  it.each(["duplicate-run", LAYER_THICKNESS_RULE])("lists a review that runs only on request, named without its type (%s)", (rule) => {
    expect(evaluateClashReport(bare().head, { onlyRules: [rule], types: ["hard"] }).not_run).toEqual([{ rule, title: expect.any(String), reason: "The types asked for (hard) leave it out" }]);
  });

  it("runs a proximity review named alone", () => {
    expect(evaluateClashReport(bare().head, { onlyRules: ["duplicate-run"] }).not_run).toBeUndefined();
  });

  it("files what a rule skipped under that rule's own type, or under none", () => {
    const rule = (id: string, group?: "junctions"): RuleDef => ({
      id, title: "Skips every light", pack: "fixture", version: 1, severity: "info", scope: "element", kinds: ["part"], run: () => undefined,
      ...(group ? { coordinationGroup: group } : {}),
      notChecked: { skips: (_, el) => el.id === "light", words: (count) => `skipped ${count}` },
    });
    const pack = definePack({ id: "fixture", name: "Fixture", version: "1.0.0", kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(LINT_RULE_POINT, [rule("fixture.junction", "junctions"), rule("fixture.other")])]);
    withPackSet(PackSet.create([pack]), () => {
      const typeOf = (id: string) => evaluateClashReport(bare().head, { onlyRules: [id] }).not_checked;
      expect(typeOf("fixture.junction")).toEqual([{ type: "junctions", rule: "fixture.junction", count: 1, message: "skipped 1", elementIds: ["light"] }]);
      expect(typeOf("fixture.other")).toEqual([{ rule: "fixture.other", count: 1, message: "skipped 1", elementIds: ["light"] }]);
      expect(evaluateClashReport(bare().head, NAMED, [], undefined, LINKED).not_checked).toEqual([expect.objectContaining({ type: "placement", rule: "no-host" })]);
    });
  });

  it("files equipment the air clearance rule skipped under clearance, the type that runs it", () => {
    const m = new Model();
    m.ok({ type: "place_part", partId: "unit", typeId: "test:unit", partType: { ...SAYS_NOTHING, category: "mechanical_equipment", connectors: [] }, levelId: "lvl-1", position: { x: 1000, y: 1000 }, offsetMm: 0, mark: "AH-1" });
    const rule = "equipment-air-clearance-missing";
    expect(evaluateClashReport(m.head, { onlyRules: [rule] }).not_checked).toEqual([expect.objectContaining({ type: "clearance", rule, elementIds: ["unit"] })]);
  });

  it("is reported by checks.clashes too, once", async () => {
    const script = defineScript({
      kind: "report", reads: { all: true }, parameters: {},
      run(ctx) {
        for (let i = 0; i < 2; i++) ctx.report(`found ${i}`, checks.clashes(ctx, NAMED).length);
      },
    });
    const output = await runScript(script, { slice: sliceModel(bare().head, script.manifest.reads), values: {}, scriptHash: "sha256:not-run" });
    expect(output.report?.filter((r) => r.label === "Rules that did not run").map((r) => r.value)).toEqual([NOT_RUN]);
  });
});
