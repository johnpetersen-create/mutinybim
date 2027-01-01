/**
 * @jest-environment node
 *
 * A part type edit reshapes every placed part of that type, so a check scoped
 * to what the script touched reads those parts too: `checks.clashes` with
 * scope "touched" inside the script, the post-edit clash report and the
 * landed verification of the save (introduced and resolved findings).
 * Before, a type made taller pushed a placed part into the beam above it and
 * every touched-scope check said 0 clashes: only the type record had changed.
 * (A part against a slab is a hosting question, not a hard clash, so the
 * fixture puts a beam over the part.)
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  TYPE_INSTANCE_REACH_LIMIT,
  asRevision,
  executeCommand,
  withTypeInstances,
  withUpgradePolicy,
  type BimElement,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { LintEngine } from "@permitzip/bim-lint";
import { serverProtocol } from "@permitzip/bim-sync";
import {
  checkScriptOutput,
  checks,
  defineScript,
  evaluateClashReport,
  evaluateVerificationCoverage,
  previewDuplicateReport,
  evaluateOpenEnds,
  evaluateSelfClashes,
  evaluateSelfClashesOnModel,
  runScript,
  sliceModel,
  verifyLanded,
  type ScriptOutput,
} from "../src";

installFirstPartyAddOns();

const TYPE_ID = "pt-cabinet";

/** A box `heightMm` tall standing on its insertion point. */
function cabinet(heightMm: number): PartTypeDefinition {
  return {
    familyName: "Storage Cabinet",
    typeName: "Standard",
    category: "generic",
    typeParams: [],
    typeValues: {},
    instanceParams: [],
    tagFields: ["mark"],
    connectors: [],
    geometry: [{ kind: "box", center: [0, 0, heightMm / 2], size: [600, 600, heightMm] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [600, 600] }],
    source: { kind: "builtin", libraryVersion: "test" },
  } as PartTypeDefinition;
}

function apply(model: ModelState, commands: readonly Command[]): { model: ModelState; changedIds: string[] } {
  let m = model;
  const changedIds: string[] = [];
  withUpgradePolicy(() => true, () => {
    for (const c of commands) {
      const res = executeCommand(m, c, { actorId: "type-edit-touches-instances" });
      if (!res.ok) throw new Error(`${c.type}: ${res.error.message}`);
      changedIds.push(...res.changedIds, ...res.removedIds);
      m = res.model;
    }
  });
  return { model: m, changedIds };
}

/**
 * Level 1 at 0 and Level 2 at 3,000 mm with a 200 x 400 mm beam hung from it (2,600 to 3,000 mm) along y = 1,500 mm.
 * Two cabinets of one 1,600 mm type 600 mm off the floor: "under" sits below the beam (its top at 2,200 mm),
 * "open" stands 10 m away with nothing over it.
 */
function model(heightMm = 1600): ModelState {
  const level = (id: string, name: string, elevationMm: number) => ({ id, version: 1, authoredRev: {}, kind: "level", name, elevationMm }) as unknown as BimElement;
  const base: ModelState = {
    modelId: "type-edit-touches-instances", revision: asRevision(1),
    elements: { L1: level("L1", "Level 1", 0), L2: level("L2", "Level 2", 3000) }, connections: [], settings: DEFAULT_SETTINGS,
  };
  return apply(base, [
    { type: "create_element", kind: "beam", elementId: "beam", levelId: "L2", size: { widthMm: 200, depthMm: 400 },
      placement: { kind: "line", start: { x: 0, y: 1500 }, end: { x: 3000, y: 1500 } } },
    { type: "place_part", partId: "under", typeId: TYPE_ID, partType: cabinet(heightMm), levelId: "L1", position: { x: 1500, y: 1500 }, offsetMm: 600, rotationDeg: 0, mark: "C-1", values: {} },
    { type: "place_part", partId: "open", typeId: TYPE_ID, levelId: "L1", position: { x: 13000, y: 1500 }, offsetMm: 600, rotationDeg: 0, mark: "C-2", values: {} },
  ] as Command[]).model;
}

const SAVE = (heightMm: number): Command => ({ type: "save_part_types", types: [{ typeId: TYPE_ID, definition: cabinet(heightMm) }] }) as Command;
const HARD = { scope: "touched", types: ["hard"] } as const;
const NAMED_SCOPE = "The supplied ids replace the edited elements for this check. Omit ids to check the edited elements.";

async function run(m: ModelState, heightMm: number): Promise<ScriptOutput> {
  const script = defineScript({
    kind: "layout", parameters: {}, reads: { levels: true, kinds: ["part_type", "part", "beam"] },
    run(ctx) {
      ctx.edit(SAVE(heightMm) as never);
      ctx.report("touched", checks.clashes(ctx, HARD).map((f) => f.elementIds));
    },
  });
  const slice = sliceModel(m, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:type-edit-touches-instances" }));
}

const reported = <T>(output: ScriptOutput, label: string): T => {
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}': ${JSON.stringify(output.report)}`);
  return row.value as T;
};

/** The ids the clash report gets after a run's edits, as bim_run_script reads them. */
function afterEdits(before: ModelState, output: ScriptOutput): { after: ModelState; touchedIds: readonly string[] } {
  let seen: { after: ModelState; touchedIds: readonly string[] } | undefined;
  withUpgradePolicy(() => true, () => checkScriptOutput(before, output, { features: serverProtocol().features, pictures: false, onAfterEdits(after, touchedIds) { seen = { after, touchedIds }; } }));
  if (!seen) throw new Error("the edits did not check");
  return seen;
}

describe("a part type edit touches its placed parts", () => {
  it("does not count a stored rule change as moving the cabinet away from or into the beam", async () => {
    const before = model(2200);
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        checks.configureRules(ctx, { rules: { "clash-hard": { enabled: false } } });
      },
    });
    const slice = sliceModel(before, script.manifest.reads, [], serverProtocol().features);
    const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:rule-off" }));
    const { after } = afterEdits(before, output);
    const compare = async (target: ModelState, incoming: ModelState, expected?: "introduced" | "resolved" | "clear") => {
      const merge = defineScript({
        kind: "layout", reads: { all: true }, parameters: {},
        run(ctx) {
          const report = checks.mergeBranches(ctx, {
            base: target, theirs: incoming, baseSettings: target.settings, theirsSettings: incoming.settings,
            changedOnOurs: [], compareClashes: true,
          });
          expect(report.clean).toBe(true);
          ctx.report("Merge status", report.clean);
          if (!expected) {
            expect(report.clashComparison).toBeUndefined();
            expect(report.clashComparisonWarning).toMatch(/clash-hard.*did not run/);
          } else if (expected === "clear") {
            expect(report.clashComparisonWarning).toBeUndefined();
            expect(report.clashComparison?.native).toEqual({ introduced: [], inherited: [], resolved: [] });
          } else {
            expect(report.clashComparison?.native[expected].map(f => f.rule)).toEqual(["clash-hard"]);
            const scoped = checks.mergeBranches(ctx, { base: target, theirs: incoming, compareClashes: "writes" });
            expect(scoped.clashComparison?.native[expected]).toEqual(report.clashComparison?.native[expected]);
          }
        },
      });
      const input = sliceModel(target, merge.manifest.reads, [], serverProtocol().features);
      await runScript(merge, { slice: input, values: {}, scriptHash: "sha256:merge-coverage" });
    };
    await compare(before, after);
    await compare(after, before);
    await compare(after, after);
    const clear = apply(before, [SAVE(1600)]).model;
    // Neither side reports a finding here: a disabled check is still not a clear check.
    await compare(clear, after);
    await compare(after, clear);
    await compare(clear, clear, "clear");
    await compare(before, clear, "resolved");
    await compare(clear, before, "introduced");
    const options = { scope: "all", types: ["hard"], compare: true } as const;
    const off = evaluateClashReport(after, options, [], before);
    expect(off).toMatchObject({ total: 0, turned_off: [{ rule: "clash-hard" }] });
    expect(off.changes).toBeUndefined();
    expect(off.warning).toContain("clash-hard did not run on the edited model");
    const restored = evaluateClashReport(before, options, [], after);
    expect(restored.total).toBe(1);
    expect(restored.changes).toBeUndefined();
    expect(restored.warning).toContain("clash-hard did not run on the input model");
    expect(evaluateClashReport(before, options, [], before).changes).toMatchObject({ retained: 1, resolved: 0, introduced: 0 });
  });

  it("does not call a clash resolved or introduced when a severity filter hides it", async () => {
    const before = model(2200);
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        checks.configureRules(ctx, { rules: { "clash-hard": { severity: "warning" } } });
      },
    });
    const slice = sliceModel(before, script.manifest.reads, [], serverProtocol().features);
    const output = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:severity" }));
    const { after } = afterEdits(before, output);
    const options = { scope: "all", types: ["hard"], compare: true, minSeverity: "error" } as const;
    const hidden = evaluateClashReport(after, options, [], before);
    expect(hidden.total).toBe(0);
    expect(hidden.changes).toBeUndefined();
    expect(hidden.warning).toMatch(/clash-hard.*severity/);
    const revealed = evaluateClashReport(before, options, [], after);
    expect(revealed.total).toBe(1);
    expect(revealed.changes).toBeUndefined();
    expect(evaluateClashReport(after, { ...options, minSeverity: "warning" }, [], before).changes)
      .toMatchObject({ retained: 1, resolved: 0, introduced: 0 });
  });

  it("reuses the duplicate index across previews and committed revisions without leaking draft heights", () => {
    const base = apply(model(), [{
      type: "place_part", partId: "above", typeId: TYPE_ID, levelId: "L1", position: { x: 1500, y: 1500 },
      offsetMm: 2300, rotationDeg: 0, mark: "C-3", values: {},
    } as Command]).model;
    const builds = jest.spyOn(LintEngine.prototype, "buildSteps");
    try {
      const preview = (head: ModelState, height: number) => {
        const draft = apply(head, [SAVE(height)]);
        expect(draft.changedIds).toEqual([TYPE_ID]);
        return previewDuplicateReport(head, draft.model, draft.changedIds);
      };
      expect(preview(base, 2200)).toMatchObject({ total: 1, by_rule: { "duplicate-footprint": 1 } });
      expect(preview(base, 1500)?.total).toBe(0);
      expect(preview(base, 2200)?.total).toBe(1);
      const saved = apply(base, [SAVE(2200)]).model;
      expect(previewDuplicateReport(saved, saved, ["under"])?.total).toBe(1);
      expect(preview(saved, 1500)?.total).toBe(0);
      expect(builds).toHaveBeenCalledTimes(1);
    } finally {
      builds.mockRestore();
    }
  });

  it("the fixture is clear at 1,600 mm and clashes once the type is 2,200 mm tall", () => {
    expect(evaluateClashReport(model(), { scope: "all", types: ["hard"] }).total).toBe(0);
    const tall = evaluateClashReport(model(2200), { scope: "all", types: ["hard"] });
    expect(tall.findings?.map((f) => [...("elements" in f ? f.elements : f.elementIds)].sort())).toEqual([["beam", "under"]]);
  });

  it("withTypeInstances adds the live placed parts of an edited type, sorted, and nothing for other ids", () => {
    const m = model();
    expect(withTypeInstances(m.elements, [TYPE_ID])).toEqual({ ids: [TYPE_ID, "open", "under"], added: 2, omitted: 0 });
    expect(withTypeInstances(m.elements, [TYPE_ID, "under"])).toEqual({ ids: [TYPE_ID, "under", "open"], added: 1, omitted: 0 });
    expect(withTypeInstances(m.elements, ["beam"])).toEqual({ ids: ["beam"], added: 0, omitted: 0 });
    expect(withTypeInstances(m.elements, [TYPE_ID], 1)).toEqual({ ids: [TYPE_ID, "open"], added: 1, omitted: 1 });
  });

  it("checks.clashes with scope touched in the script reports the placed part the taller type pushed into the beam", async () => {
    const out = await run(model(), 2200);
    expect(reported<string[][]>(out, "touched").map((ids) => [...ids].sort())).toEqual([["beam", "under"]]);
  });

  it("the post-edit clash report (bim_run_script's clashes option, scope touched) counts it", async () => {
    const before = model();
    const out = await run(before, 2200);
    const { after, touchedIds } = afterEdits(before, out);
    expect(touchedIds).toEqual([TYPE_ID]);
    const report = evaluateClashReport(after, { ...HARD, detail: "compact" }, touchedIds, before);
    expect(report).toMatchObject({ scope: "touched", total: 1, by_rule: { "clash-hard": 1 } });
    expect(report.warning).toBeUndefined();
    // The self-clash guard reads the same parts.
    expect(evaluateSelfClashes(before, out, { features: serverProtocol().features })).toMatchObject({ evaluated: true, checkedElementCount: 2, total: 1 });
  });

  it("the landed verification counts the clash as introduced by the taller type, and resolved by the reverse edit", () => {
    const before = model();
    const up = apply(before, [SAVE(2200)]);
    expect(up.changedIds).toEqual([TYPE_ID]);
    const raised = verifyLanded({ before, after: up.model, preview: { base: before, after: up.model, changedIds: up.changedIds } });
    expect(raised.verdict).toBe("verified with new findings");
    expect(raised.findings.introduced.map((f) => [f.rule, [...f.element_ids].sort()])).toEqual([["clash-hard", ["beam", "under"]]]);
    expect(raised.findings.resolved).toBe(0);

    const down = apply(up.model, [SAVE(1600)]);
    const lowered = verifyLanded({ before: up.model, after: down.model, preview: { base: up.model, after: down.model, changedIds: down.changedIds } });
    expect(lowered.verdict).toBe("verified");
    expect(lowered.findings).toMatchObject({ introduced: [], already_present: 0 });
    expect(lowered.findings.resolved).toBe(1);
  });

  it("one save can change two types while keeping multiple instance overrides", () => {
    const other = "pt-other";
    const placed = apply(model(), [{
      type: "place_part", partId: "other-under", typeId: other, levelId: "L1", position: { x: 2400, y: 1500 },
      offsetMm: 600, rotationDeg: 0, mark: "C-3", values: { room: "101", finish: "oak" },
      partType: { ...cabinet(1600), instanceParams: [{ name: "room", label: "Room", kind: "text" }, { name: "finish", label: "Finish", kind: "text" }] },
    } as Command]).model;
    const changed = apply(placed, [{ type: "set_parameters", id: "other-under", scope: "instance", values: { room: "102", finish: "ash" } } as Command]).model;
    const types = [other, TYPE_ID].map((typeId) => ({ typeId, definition: cabinet(2200) }));
    // Dropping stored overrides without permission must still fail.
    expect(() => apply(changed, [{ type: "save_part_types", types } as Command])).toThrow(/drops instance/);
    const saved = apply(changed, [{ type: "save_part_types", preserveInstanceParams: true, types } as Command]);
    expect(saved.model.elements["other-under"]).toMatchObject({ values: { room: "102", finish: "ash" } });
    expect(new Set(saved.changedIds)).toEqual(new Set([other, TYPE_ID]));
    expect(evaluateClashReport(saved.model, HARD, saved.changedIds).total).toBe(2);
    expect(evaluateClashReport(saved.model, { ...HARD, ids: ["open"] }, saved.changedIds).total).toBe(0);
    expect(verifyLanded({ before: changed, after: saved.model, preview: { base: changed, after: saved.model, changedIds: saved.changedIds } }).findings.introduced.filter((f) => f.rule === "clash-hard")).toHaveLength(2);
  });

  it("explains only a nonempty override of touched scope and keeps independent paging warnings", () => {
    const m = model(2200);
    const touched = evaluateClashReport(m, { ...HARD, ids: [] }, [TYPE_ID]);
    expect(touched.total).toBe(1);
    expect(touched.warning).toBeUndefined();
    const all = evaluateClashReport(m, { ...HARD, scope: "all", ids: ["under"] }, [TYPE_ID]);
    expect(all.total).toBe(1);
    expect(all.warning).toBeUndefined();
    const past = evaluateClashReport(m, { ...HARD, ids: ["under"], offset: 1 }, [TYPE_ID]);
    expect(past).toMatchObject({ total: 1, shown: 0 });
    expect(past.warning).toContain(NAMED_SCOPE);
    expect(past.warning).toContain("offset 1 is past the last finding");
  });

  it("past the reach limit the touched report reads the first parts by id and says how many it left out", () => {
    const m = model(2200);
    const extra = Array.from({ length: TYPE_INSTANCE_REACH_LIMIT }, (_, i) => [`zz-${i}`, { ...m.elements.open, id: `zz-${i}`, position: { x: 20000 + i * 1000, y: 1500 } }]);
    // Only the last id clashes. Expanding the first 5,000 ids again would incorrectly count it.
    const { under, ...rest } = m.elements;
    const big = { ...m, elements: { ...rest, ...Object.fromEntries(extra), "zzz-under": { ...under, id: "zzz-under" } } } as ModelState;
    const reach = withTypeInstances(big.elements, [TYPE_ID]);
    expect(reach).toMatchObject({ added: TYPE_INSTANCE_REACH_LIMIT, omitted: 2 });
    expect(reach.ids.slice(1, 3)).toEqual(["open", "zz-0"]);
    const report = evaluateClashReport(big, { scope: "touched", types: ["hard"], detail: "summary", verificationCoverage: true }, [TYPE_ID]);
    const incomplete = { partial: true, summary: { complete: false, certified: false } };
    expect(report.verification_coverage).toMatchObject(incomplete);
    expect(evaluateVerificationCoverage(big, { scope: "touched" }, [TYPE_ID])).toMatchObject(incomplete);
    expect(report.warning).toContain(`This edit reaches ${TYPE_INSTANCE_REACH_LIMIT + 2} placed elements`);
    expect(report.warning).toContain("other 2");
    expect(report.total).toBe(0);
    expect(evaluateOpenEnds(big, { scope: "touched" }, [TYPE_ID]).summary).toContain("other 2");
    const guard = evaluateSelfClashesOnModel(big, [TYPE_ID]);
    expect(guard).toMatchObject({ total: 0, scopeWarning: report.warning });
    expect(guard.summary).not.toContain("guard passed");
    const explicit = evaluateClashReport(big, { ...HARD, ids: ["zzz-under"] }, [TYPE_ID]);
    // Naming the omitted instance bypasses expansion. Only the scope explanation applies, never a reach warning.
    expect(explicit.warning).toBe(NAMED_SCOPE);
    expect(explicit.ids).toEqual({ match: "near", given: 1 });
    expect(explicit.total).toBe(1);
    expect(explicit.findings?.map((f) => [...("elements" in f ? f.elements : f.elementIds)].sort())).toEqual([["beam", "zzz-under"]]);
  });
});

describe("preview clash comparison", () => {
  const base = () => apply(model(2400), [{
    type: "create_element", kind: "beam", elementId: "other-beam", levelId: "L2", size: { widthMm: 200, depthMm: 400 },
    placement: { kind: "line", start: { x: 0, y: 6000 }, end: { x: 3000, y: 6000 } },
  }]).model;
  const move = (before: ModelState, y: number) => apply(before, [{ type: "move_elements", ids: ["under"], delta: { x: 0, y } }]);

  it("distinguishes a new obstruction from a retained clash even at the same total", () => {
    const before = base();
    const preview = (y: number) => {
      const { model: after, changedIds } = move(before, y);
      return evaluateClashReport(after, { ...HARD, compare: true }, changedIds, before);
    };
    expect(preview(30)).toMatchObject({ total: 1, changes: { introduced: 0, retained: 1, resolved: 0 } });
    expect(preview(1400)).toMatchObject({ total: 0, changes: { introduced: 0, retained: 0, resolved: 1 } });
    expect(preview(4500)).toMatchObject({ total: 1, changes: {
      introduced: 1, retained: 0, resolved: 1,
      findings: [
        { change: "introduced", elementIds: expect.arrayContaining(["under", "other-beam"]) },
        { change: "resolved", elementIds: expect.arrayContaining(["under", "beam"]) },
      ],
    } });
  });

  it("compares before truncating details and never adds a comparison by default", () => {
    const before = base();
    const { model: after, changedIds } = move(before, 4500);
    const options = { ...HARD, compare: true, maxFindings: 1 };
    const report = evaluateClashReport(after, options, changedIds, before);
    expect(report.changes).toMatchObject({ introduced: 1, resolved: 1, findings: [{ change: "introduced" }] });
    expect(evaluateClashReport(after, { ...options, detail: "summary" }, changedIds, before).changes)
      .toEqual({ introduced: 1, retained: 0, resolved: 1 });
    expect(evaluateClashReport(after, HARD, changedIds, before)).not.toHaveProperty("changes");
    expect(evaluateClashReport(after, { ...options, toleranceIn: 12 }, changedIds, before).changes)
      .toMatchObject({ introduced: 0, retained: 0, resolved: 0 });
  });

  it("reads the resolved clash on the next page even when the edited model has only one finding", () => {
    const before = base();
    const { model: after, changedIds } = move(before, 4500);
    const options = { ...HARD, compare: true, maxFindings: 1, idPrefix: "under" };
    const first = evaluateClashReport(after, options, changedIds, before);
    expect(first.next_offset).toBeUndefined();
    expect(first.changes).toMatchObject({ next_offset: 1, findings: [{ change: "introduced" }] });
    expect(first.revision).toBe(after.revision);
    const second = evaluateClashReport(after, { ...options, offset: 1 }, changedIds, before);
    expect(second).toMatchObject({ total: 1, shown: 0, changes: {
      introduced: 1, retained: 0, resolved: 1, findings: [{ change: "resolved", elementIds: expect.arrayContaining(["beam"]) }],
    } });
    expect(second.changes).not.toHaveProperty("next_offset");
    expect(second.warning ?? "").not.toContain("past the last");
    const past = evaluateClashReport(after, { ...options, offset: 2 }, changedIds, before);
    expect(past.changes?.findings).toEqual([]);
    expect(past.warning).toContain("past the last");
  });

  it("counts every introduced clash before limiting the list and refuses incomplete baselines", () => {
    const before = apply(model(), [{
      type: "create_element", kind: "beam", elementId: "over-open", levelId: "L2", size: { widthMm: 200, depthMm: 400 },
      placement: { kind: "line", start: { x: 12000, y: 1500 }, end: { x: 14000, y: 1500 } },
    }]).model;
    const { model: after, changedIds } = apply(before, [SAVE(2400)]);
    const options = { ...HARD, compare: true, maxFindings: 1 };
    const report = evaluateClashReport(after, options, changedIds, before);
    expect(report).toMatchObject({ total: 2, shown: 1, changes: { introduced: 2, resolved: 0, retained: 0 } });
    expect(report.changes?.findings).toHaveLength(1);
    const partial = sliceModel(before, { levels: true }, [], serverProtocol().features);
    expect(() => evaluateClashReport(after, options, changedIds, partial)).toThrow(/complete input model/);
  });

  it("distinguishes the same GlobalId in two linked files", () => {
    const before = model(1800);
    const { model: after, changedIds } = move(before, 4500);
    const linked = ["A", "B"].map((modelId, index) => ({
      modelId, label: modelId, revision: "1", discipline: "structure", storeys: [{ name: "Level 1", elevationMm: 0 }],
      elements: [{ globalId: "shared", name: modelId, ifcClass: "IfcWallStandardCase", kind: "wall", storey: "Level 1",
        box: [1350, 1300 + index * 4500, 0, 1650, 1700 + index * 4500, 3000] as const }],
    }));
    const options = { ...HARD, compare: true };
    expect(evaluateClashReport(after, options, changedIds, before, linked).changes).toMatchObject({
      introduced: 1, retained: 0, resolved: 1,
      findings: [{ change: "introduced", linked: [{ modelId: "B" }] }, { change: "resolved", linked: [{ modelId: "A" }] }],
    });
    expect(evaluateClashReport(after, { ...options, includeLinked: false }, changedIds, before, linked).changes)
      .toMatchObject({ introduced: 0, retained: 0, resolved: 0 });
  });
});

it("a project material that decides whether a wall's recesses are cut touches that wall, and no other", () => {
  const finish = (pattern: string): Command => ({ type: "save_catalog_entry", entry: { type: "material", id: "project.finish", name: "Finish", category: "finish", color: "#cccccc", pattern } }) as unknown as Command;
  const wall = (id: string, y: number): Command => ({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", size: { thicknessMm: 200, heightMm: 3000 }, values: { "material.id": "project.finish" }, placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } }) as Command;
  const built = apply(model(), [finish("concrete"), wall("recessed", 8000), wall("whole", 11_000), {
    type: "route_run", idPrefix: "d", levelId: "L1", domain: "duct", size: { shape: "rect", width: 50, height: 50 }, elevationMm: 1000,
    system: { id: "sa", kind: "supply_air", name: "Supply Air" }, points: [{ x: 2200, y: 8050 }, { x: 2800, y: 8050 }],
  } as Command]).model;
  // The recess is put in directly.
  const cuts = [{ id: "r", kind: "recess", face: "left", fromMm: 2000, toMm: 3000, bottomMm: 500, topMm: 2000, depthMm: 120 }];
  const before = { ...built, elements: { ...built.elements, recessed: { ...built.elements["recessed"], cuts } } } as unknown as ModelState;
  const glazed = apply(before, [finish("glass")]);
  const [record] = glazed.changedIds;
  expect(withTypeInstances(glazed.model.elements, glazed.changedIds)).toEqual({ ids: [record, "recessed"], added: 1, omitted: 0 });
  expect(evaluateClashReport(before, HARD, ["recessed"]).total).toBe(0);
  expect(evaluateClashReport(glazed.model, HARD, glazed.changedIds, before)).toMatchObject({ total: 1, by_rule: { "clash-hard": 1 } });
  const landed = verifyLanded({ before, after: glazed.model, preview: { base: before, after: glazed.model, changedIds: glazed.changedIds } });
  expect(landed.findings.introduced.map((f) => f.rule)).toContain("clash-hard");
});

it("a load policy edit does not enumerate walls or reach any placed instances", () => {
  const edit = apply(model(), [{ type: "save_catalog_entry", entry: { type: "load_policy", name: "Project", policy: "actual_only" } }]);
  expect(edit.changedIds).toHaveLength(1);
  let scans = 0;
  const elements = new Proxy({ ...edit.model.elements }, {
    ownKeys(target) { scans++; return Reflect.ownKeys(target); },
  });
  expect(withTypeInstances(elements, edit.changedIds)).toEqual({ ids: edit.changedIds, added: 0, omitted: 0 });
  expect(scans).toBe(0);
});

it("a layer set that decides where a wall's studs are touches that wall, and so does a layer's material", () => {
  const save = (entry: object): Command => ({ type: "save_catalog_entry", entry }) as unknown as Command;
  const stud = (category: string) => save({ type: "material", id: "project.stud", name: "Stud", category, color: "#cccccc" });
  const layers = (core: object) => save({ type: "material_layer_set", id: "project.w", name: "W", layers: [{ materialId: "project.stud", thicknessMm: 121, function: "structure", ...core }] });
  const wall = (id: string, y: number, values: object): Command => ({ type: "create_element", kind: "wall", elementId: id, levelId: "L1", size: { thicknessMm: 121, heightMm: 3000 }, values, placement: { kind: "line", start: { x: 0, y }, end: { x: 6000, y } } }) as Command;
  const before = apply(model(), [stud("framing"), layers({}), wall("studs", 8000, { "material.layer_set": "project.w" }), wall("plain", 11_000, {}), {
    type: "route_run", idPrefix: "d", levelId: "L1", domain: "duct", size: { shape: "rect", width: 50, height: 50 }, elevationMm: 1000,
    system: { id: "sa", kind: "supply_air", name: "Supply Air" }, points: [{ x: 2200, y: 8000 }, { x: 2800, y: 8000 }],
  } as Command]).model;
  expect(evaluateClashReport(before, HARD, ["studs"]).total).toBe(0);
  for (const command of [layers({ studSpace: false }), stud("masonry")]) {
    const edit = apply(before, [command]);
    expect(withTypeInstances(edit.model.elements, edit.changedIds)).toEqual({ ids: [...edit.changedIds, "studs"], added: 1, omitted: 0 });
    expect(evaluateClashReport(edit.model, HARD, edit.changedIds, before)).toMatchObject({ total: 1, by_rule: { "clash-hard": 1 } });
  }
});
