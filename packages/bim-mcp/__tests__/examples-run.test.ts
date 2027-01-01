/**
 * @jest-environment node
 *
 * The showcase scripts in packages/bim-script/examples never rot: each one
 * runs the way an agent runs it, through the core tools only
 * (bim_check_output → bim_run_script → bim_apply_output), against a fresh
 * empty model, with the real local script runner, and the model it leaves
 * has what the example says it builds. Every file in the folder is in the
 * catalogue the reference serves, and the catalogue's sources are the files.
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { IFC_MESH_PART_IDS } from "../../bim-first-party/src/seed/showcase-ifc-mesh";
import { cutTo, withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { parseCadFile } from "@permitzip/bim-cad";
import { danglingReferences, entityCounts, exportIfc, importIfc, readStep, readStoredZip, type StepToken } from "@permitzip/bim-ifc";
import { drawingCaps, buildSheetSceneFor, buildViewScene, builtinPartType, dimensionLabels, elementsAabb, executeCommand, fieldText, gridArcOf, landImport, lengthText, measureElement, meshFileBodyOf, partConnector, ringPoint, runNeighbours, sceneToSvg, segmentRings, sheetDrawingArea, withUpgradePolicy, type BimElement, type DrawingItem, type ModelState } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { renderLoadReportTable } from "@permitzip/bim-pack-mechanical";
import { structuralLoadPath } from "../../bim-pack-structural/src/load-path";
import { evaluateClashReport, KIT_EXAMPLES, KIT_EXAMPLE_SOURCES, referenceTopic, searchReference, sliceModel, units, type ClashReport } from "@permitzip/bim-script";
import { evaluateGroupedLint } from "@permitzip/bim-lint";
import { withDefaultModelStatePacks } from "@permitzip/bim-kernel/packs";
import { OPT_IN_EXAMPLE_SOURCES } from "../../bim-script/src/examples.generated";
import { runExample as runExampleWith, runScriptThroughCoreTools as runScriptWith, type ExampleRun } from "../src/examples";
import { starterModel } from "../src/cli";
import { UNTIMED_LANDED_CHECK, withSuiteRunner } from "../testing/local-runner";
import { decodePng, readZip } from "../testing/render-files";
import { requireCurrentExamples } from "./example-sources";

const freshShowcase = withShowcaseFixture();
const REPO_ROOT = resolve(__dirname, "../../..");

// Every run below uses one runner, bundled once; each script still runs in a fresh process.
const runner = withSuiteRunner(REPO_ROOT);
const runExample: typeof runExampleWith = (source, options) => runExampleWith(source, { ...options, runner });
const runScriptThroughCoreTools: typeof runScriptWith = (start, source, options) => runScriptWith(start, source, { ...options, runner });
const DIR = resolve(__dirname, "../../bim-script/examples");
const EXAMPLE_CLI = resolve(__dirname, "../bin/mutinybim-example.mjs");
const runExampleCli = promisify(execFile);

const ofKind = (m: ModelState, kind: string): BimElement[] => Object.values(m.elements).filter((e) => e.kind === kind);
const field = <T>(e: BimElement | undefined, key: string): T | undefined => (e && key in e ? (e as unknown as Record<string, T>)[key] : undefined);

const run = (name: string): Promise<ExampleRun> => runExample(KIT_EXAMPLE_SOURCES[name] ?? "", { repoRoot: REPO_ROOT, modelId: name });

describe("examples: every showcase script runs through the core tools", () => {
  // Each selected part runs its own first example. Bundle the suite's one
  // runner here so that example's time limit covers its own script work.
  // Each script still starts a fresh child with the production limits.
  beforeAll(async () => {
    await expect(runner.availability()).resolves.toEqual({ ok: true });
  }, 120_000);

  it("sloped-duct: rises 1/4 in. per foot along both legs of a square turn", async () => {
    const { model, report } = await run("sloped-duct");
    const legs = ["s1", "s2"].flatMap((s) => {
      const el = model.elements[`example-sloped-duct-${s}`];
      return el?.kind === "run_segment" ? [el] : [];
    });
    expect(legs).toHaveLength(2);
    // 16 ft at 1/4 in. per foot is 4 in., 101.6 mm, and every foot of each leg rises the same 1/4 in.
    expect((legs[1]?.end.z ?? 0) - (legs[0]?.start.z ?? 0)).toBeCloseTo(101.6, 1);
    for (const { start, end } of legs) expect((end.z - start.z) / Math.hypot(end.x - start.x, end.y - start.y)).toBeCloseTo(0.25 / 12, 4);
    expect(report?.find((r) => r.label === "Rise from end to end (in.)")?.value).toBe(4);
  }, 120_000);

  it("balances the two simultaneous compressed air loads around the routed ring", async () => {
    const { model, report } = await run("compressed-air-loop");
    expect(ofKind(model, "run_segment")).toHaveLength(7);
    expect(report?.find(r => r.label === "Total SCFM")?.value).toBeCloseTo(55, 8);
    expect(report?.find(r => r.label === "Maximum drop in psi")?.value).toBeCloseTo(0.239898, 5);
    expect(report?.find(r => r.label === "Pipe spans")?.value).toHaveLength(10);
  });

  it("runs hangers-and-pull-box: rods to the slab, and a feeder joined on both sides of its box", async () => {
    const { model } = await run("hangers-and-pull-box");
    const parts = ofKind(model, "part");
    const linked = (e: BimElement) => Object.keys(field<Record<string, unknown>>(e, "links") ?? {}).sort();
    expect(parts.filter((e) => (field<{ rod_length?: number }>(e, "values")?.rod_length ?? 0) > 0)).toHaveLength(4);
    expect(parts.filter((e) => field<string>(e, "typeId")?.startsWith("builtin:conduit-")).map(linked)).toEqual([["a", "b"]]);
  }, 120_000);

  it("runs roof-drain-and-scupper: every drain, scupper and nozzle is joined at its storm port", async () => {
    const { model } = await run("roof-drain-and-scupper");
    const parts = ofKind(model, "part");
    expect(parts).toHaveLength(3);
    for (const part of parts) expect(Object.keys(field<Record<string, unknown>>(part, "links") ?? {})).toHaveLength(1);
    expect(ofKind(model, "opening")).toHaveLength(2);
  }, 120_000);

  it("runs water-service-and-return: a 4 in. RPZ, a return that prints HWR, a moved label and the plan's note", async () => {
    const { model } = await run("water-service-and-return");
    const [sheet] = ofKind(model, "sheet");
    const [plan] = ofKind(model, "view");
    if (!sheet || !plan) throw new Error("The example draws a plan on a sheet");
    const printed = sceneToSvg(buildSheetSceneFor(model, sheet.id, { projectName: "Study" }));
    for (const code of ["CW", "HW", "HWR"]) expect(printed).toContain(`>${code}<`);
    expect(printed).toContain("data-note-id=");
    expect(Object.keys(field<{ runLabelMoves?: object }>(plan, "props")?.runLabelMoves ?? {})).toHaveLength(1);
    const rpz = ofKind(model, "part").find((e) => field<string>(e, "typeId")?.includes("rpz"));
    expect(Object.keys(field<Record<string, unknown>>(rpz, "links") ?? {}).sort()).toEqual(["in", "out"]);
    expect(ofKind(model, "run_fitting").map((e) => field<string>(e, "family"))).toContain("pipe.valve.balancing");
  }, 120_000);

  it("runs The Garage as a read-only report on Showcase A-109 through the core tools", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["the-garage"] ?? "", { repoRoot: REPO_ROOT, start: "showcase" });
    expect(result.report?.[0]?.value).toMatchObject({
      state: "blocked", search: "quick", evidence: "point", doorId: "showcase-ohdoor-door", ductId: "showcase-ohdoor-duct-s1",
      phasesTotal: 14, contact: { panel: "S6 panel" },
    });
    expect(result.report?.[1]?.value).toMatchObject({
      state: "separated", evidence: "height_bound", hypotheticalRaiseMm: 300, phasesChecked: 14, contact: null,
      envelope: { continuous: true, verticalGapLowerBoundMm: 86 },
    });
  }, 60000);

  it("previews symbol-less controls once without counting them as duplicates", async () => {
    const source = `import { defineScript, parts, units } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
        const button = parts.part("Scene control", { type: "Button", category: "electrical_device" });
        button.instanceParam("device_role", { label: "Role", kind: "text" });
        button.box({ length: units.mm(50), width: units.mm(25), height: units.mm(60) });
        for (let i = 0; i < 2; i++) ctx.edit({
          type: "place_part", partId: "ctrl-" + i, typeId: "scene-button",
          ...(i === 0 ? { partType: button.build() } : {}),
          levelId: "level-1", position: { x: 1000 * i, y: 0 }, offsetMm: 1200, rotationDeg: 0,
          mark: "SC-" + i, values: { device_role: "lighting_control" },
        });
      }});`;
    const { preview } = await runScriptThroughCoreTools(starterModel("control-preview"), source, { repoRoot: REPO_ROOT, apply: false });
    expect(preview).toMatchObject({ status: "previewed", duplicates: { total: 0 } });
    expect(preview?.warnings).toMatchObject([{ code: "lighting-control-plan-symbol", count: 2, message: expect.stringContaining("SC-") }]);
  });

  it("duplicate-review surfaces both footprint hits and a reversed pipe overlap automatically", async () => {
    const { report, model } = await run("duplicate-review");
    expect(report?.[0]?.value).toEqual({ "duplicate-footprint": 2, "duplicate-run": 1 });
    expect(report?.[1]?.value).toBe(1);
    expect(evaluateClashReport(model, { onlyRules: ["duplicate-run"] }).by_rule).toEqual({ "duplicate-run": 1 });
    expect(evaluateClashReport(model, { onlyRules: ["nearby-family"] }).by_rule).toEqual({ "nearby-family": 1 });
    const ordinary = evaluateClashReport(model);
    expect(ordinary.by_rule["nearby-family"]).toBeUndefined();
    expect(ordinary.by_rule["duplicate-run"]).toBeUndefined();

    // A later step places a third diffuser near the first. Only pairs touching that step appear.
    const source = `import { defineScript, equipment, units } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
        equipment.place(ctx, { level: "Level 1", type: "builtin:supply-diffuser-24@1", at: { x: units.mm(-47000), y: units.mm(-39000) }, height: units.mm(2700), mark: "DIFF-3" });
        ctx.note({ publicNote: "Test a later placement at the same spot." });
      } });`;

    // Changing just the shared type reaches both diffusers but no slab or pipe.
    const editType = `import { defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
        const part = ctx.model.get("sample-diffuser-0");
        const type = ctx.model.get(part.typeId);
        ctx.edit({ type: "save_part_types", types: [{ typeId: type.id, definition: { ...type.definition, description: "Updated sample diffuser" } }] });
        ctx.note({ publicNote: "Update the shared diffuser type." });
      } });`;
    // Both preview the same saved revision, each in an isolated model server.
    // Neither should see the other preview's placement or type change.
    const [next, edit] = await Promise.all([
      runScriptThroughCoreTools(model, source, { repoRoot: REPO_ROOT, apply: false }),
      runScriptThroughCoreTools(model, editType, { repoRoot: REPO_ROOT, apply: false }),
    ]);
    expect(next.preview?.duplicates).toMatchObject({ scope: "touched", total: 2, by_rule: { "duplicate-footprint": 2 } });
    expect(edit.preview?.duplicates).toMatchObject({ scope: "touched", total: 1, by_rule: { "duplicate-footprint": 1 } });
  });

  it("member-bearing keeps each part and joins just their bearing ports", async () => {
    const { model, report } = await run("member-bearing");
    expect(model.elements["load"]).toMatchObject({ links: { seat: { elementId: "pad", port: "seat" } } });
    expect(model.elements["pad"]).toMatchObject({ links: { seat: { elementId: "load", port: "seat" } } });
    expect(report).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: "Unjoined", value: ["clash-soft"] }),
      expect.objectContaining({ label: "Seated", value: [] }),
    ]));
  });

  it.each(["slat spacing", "linear feet of slats", "baffle ceiling count"])("repeating-assembly: find the takeoff for '%s'", (query) => {
    expect(searchReference(query, 3).map((hit) => hit.name)).toContain("cost.repeatingAssembly");
  });

  it("repeating-assembly: two pitches on the same soffit and no stock for incomplete declarations", async () => {
    const { model, report } = await run("repeating-assembly");
    const [face] = ofKind(model, "ceiling");
    expect(face?.kind).toBe("ceiling");
    expect(report?.map((row) => row.value)).toMatchObject([
      { faceId: face?.id, count: 20, installedLength: units.m(60), stockPieces: 22, buyLength: units.m(66) },
      { faceId: face?.id, count: 16, installedLength: units.m(48), stockPieces: 18, buyLength: units.m(54) },
      { status: "not_assessed", reason: expect.stringContaining("pitch") },
      { status: "not_assessed", reason: expect.stringContaining("convention") },
    ]);
  });

  it.each(["spec reference census", "missing spec section", "stale table of contents", "do all cited spec numbers exist", "audit specification references for handoff"])("spec-reference-census: find the census helper for '%s'", (query) => {
    expect(searchReference(query, 3).map((hit) => hit.name)).toContain("documents.censusSpecReferences");
  });

  it("spec-reference-census: compares complete, partial and stale TOCs without editing the model", async () => {
    const { report, steps, model } = await run("spec-reference-census");
    expect(steps).toBe(0);
    expect(model.revision).toBe(0);
    expect(report?.map((row) => row.value)).toMatchObject([
      {
        status: "missing_sections",
        reference: { effectiveCoverage: "complete", revision: "R2" },
        summary: { foundCount: 1, missingCount: 1, notAssessedCount: 0, duplicateVariantCount: 1 },
      },
      {
        status: "not_assessed",
        reference: { effectiveCoverage: "partial", revision: "R2" },
        summary: { foundCount: 1, missingCount: 0, notAssessedCount: 1 },
      },
      {
        status: "not_assessed",
        reference: { effectiveCoverage: "stale", revision: "R1" },
        summary: { foundCount: 1, missingCount: 0, notAssessedCount: 1 },
      },
    ]);
  });

  it("passage-widths identifies the 900 mm door as the limiting modeled section", async () => {
    const { report } = await run("passage-widths");
    expect(report?.[0]?.value).toMatchObject({
      status: "measured", limitingWidth: units.mm(900), limitingSectionIndexes: [1],
      sections: [{ sourceId: "sample-passage", modeledWidth: units.mm(1200) }, { sourceId: "sample-narrow" }],
    });
  });

  it("delete-open-ends caps, leaves or refuses the end a removed extension opens on the main", async () => {
    const source = KIT_EXAMPLE_SOURCES["delete-open-ends"] ?? "";
    const capped = await run("delete-open-ends");
    expect(capped.report?.[0]?.value).toMatchObject({ total: 1, runEnds: [{ port: "start" }] });
    expect(ofKind(capped.model, "run_fitting").map((f) => field<string>(f, "fittingType"))).toContain("cap");
    const left = await runScriptThroughCoreTools(starterModel("open-ends-leave"), source, { repoRoot: REPO_ROOT, apply: false, values: { openEnds: "leave" } });
    expect((left.preview?.report as { value: unknown }[] | undefined)?.[0]?.value).toMatchObject({ total: 2 });
    const refused = await runScriptThroughCoreTools(starterModel("open-ends-refuse"), source, { repoRoot: REPO_ROOT, apply: false, values: { openEnds: "refuse" } });
    expect(refused.preview).toMatchObject({ status: "stopped", nothing_changed: true, message: expect.stringContaining("Nothing deleted: this would leave 1 open end") });
  });

  it("duct-dogleg follows both specified bends to the side of the trunk", async () => {
    const { model } = await run("duct-dogleg");
    const path = Object.values(model.elements).filter((e) => e.kind === "run_segment" && e.id.startsWith("sample-path-"));
    expect(path.map((e) => e.kind === "run_segment" && [e.end.x, e.end.y])).toEqual([
      [-32050, -29197.6], [-32450, -29597.6], [-32450, -29847.6],
    ]);
  });

  // #2275: the read the editor's Focused layout uses to choose its trade tabs.
  it("disciplines-in-use reads no Architecture before the wall and one Architecture element after it", async () => {
    const { report, model } = await run("disciplines-in-use");
    expect(ofKind(model, "wall")).toHaveLength(1);
    const before = report?.find((r) => r.label === "Disciplines before the wall")?.value as { disciplines: string[]; unclassified: { elements: number } };
    const after = report?.find((r) => r.label === "Disciplines after the wall")?.value as { disciplines: string[] };
    expect(before.disciplines.some((d) => d.startsWith("Architecture"))).toBe(false);
    expect(after.disciplines).toContain("Architecture: 1");
    // A blank model has no level yet: the level the script adds is a datum (General).
    expect(report?.find((r) => r.label === "Newly drawn disciplines")?.value).toEqual(["Architecture", "General"]);
  });

  it("ifc-level-view-scope writes both requested files and refuses an unknown storey", async () => {
    const m = twoLevels("example-ifc-scope");
    m.ok({ type: "create_element", elementId: "wall", levelId: "L1", kind: "wall", size: { thicknessMm: 200, heightMm: 3000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 8000, y: 0 } } });
    m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 50 } });
    const runScope = (level: string) => runScriptThroughCoreTools(m.head, KIT_EXAMPLE_SOURCES["ifc-level-view-scope"] ?? "", {
      repoRoot: REPO_ROOT, apply: false, values: { level, write_files: true },
    });
    const good = await runScope("L1");
    expect(good.preview).toMatchObject({
      status: "reported",
      exported_files: [{ file_name: "level-scope.ifc" }, { file_name: "view-scope.ifc" }],
    });
    const missing = await runScope("Level 99");
    expect(missing.preview?.exported_files).toBeUndefined();
    expect(JSON.stringify(missing.preview)).toContain("Level 99");
  }, 120_000);

  it("every file in the examples folder is in the catalogue, with its source", () => {
    const files = readdirSync(DIR).filter((f) => f.endsWith(".ts")).map((f) => f.replace(/\.ts$/, "")).sort();
    requireCurrentExamples(DIR, files, KIT_EXAMPLE_SOURCES, KIT_EXAMPLES.map((x) => x.name));
    expect(KIT_EXAMPLES.map((x) => x.name).sort()).toEqual(files);
    // LF line endings: a Windows checkout (core.autocrlf) has CRLF on disk.
    for (const f of files) expect(KIT_EXAMPLE_SOURCES[f]).toBe(readFileSync(resolve(DIR, `${f}.ts`), "utf8").replace(/\r\n/g, "\n"));
  });

  // Examples for a model that pins an add-on (examples/opt-in/): a model-scoped reference topic serves them
  // (cli-opt-in-run.test.ts runs the Showcase one through bim_run_script), so they aren't in the catalogue above.
  it("every file in examples/opt-in is generated with its source", () => {
    const optIn = resolve(DIR, "opt-in");
    const files = readdirSync(optIn).filter((f) => f.endsWith(".ts")).map((f) => f.replace(/\.ts$/, "")).sort();
    expect(files.length).toBeGreaterThan(0);
    requireCurrentExamples(optIn, files, OPT_IN_EXAMPLE_SOURCES);
    expect(Object.keys(OPT_IN_EXAMPLE_SOURCES).sort()).toEqual(files);
    for (const f of files) expect(OPT_IN_EXAMPLE_SOURCES[f]).toBe(readFileSync(resolve(optIn, `${f}.ts`), "utf8").replace(/\r\n/g, "\n"));
  });

  it("apply-consequences: the script's ctx.consequences() and the preview's consequences agree, and a delete is flagged", async () => {
    const drawn = await run("apply-consequences");
    expect(ofKind(drawn.model, "wall")).toHaveLength(2);
    expect(drawn.report?.[0]?.value).toMatchObject({ changed: 0, deleted: 0, deletes: false, exportsFiles: false, bulk: false });
    expect((drawn.report?.[0]?.value as { families: { family: string }[] }).families.map((f) => f.family)).toEqual(["create"]);
    const rework = await runScriptThroughCoreTools(drawn.model, KIT_EXAMPLE_SOURCES["apply-consequences"] ?? "", { repoRoot: REPO_ROOT, apply: false, values: { rework: true } });
    // The tool sees what the script's own reading can't yet: the run's work note, recorded as a determination when the output is built.
    expect(rework.preview).toMatchObject({
      status: "previewed",
      consequences: { added: 1, changed: 1, deleted: 1, deletes: true, exportsFiles: false, families: { delete: 1, geometry: 1, create: 1 } },
    });
    const lines = (rework.preview?.consequences as { lines: string[] }).lines;
    expect(lines[0]).toBe("DELETES 1 element (delete_elements)");
    expect(lines).toContain("Moves, reshapes or resizes: 1 element (move_elements)");
    expect(lines).toContain("  - wall example-apply-consequences-wall-0-1 moved 2'-0\" in y");
    expect(lines.join("\n")).not.toContain("{");
    expect(lines).toContain("Creates: 1 element (record_determination)");
    const report = (rework.preview?.report as { value: unknown }[] | undefined)?.[0]?.value;
    expect(report).toMatchObject({ added: 0, changed: 1, deleted: 1, deletes: true, families: [{ family: "delete", elements: 1 }, { family: "geometry", elements: 1 }] });
  }, 120_000);

  it("apply-consequences with showcase: an understated label still shows the move and the delete, and nothing lands", async () => {
    const start = freshShowcase();
    const run = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["apply-consequences"] ?? "", { repoRoot: REPO_ROOT, apply: false, values: { showcase: true } });
    expect(run.preview).toMatchObject({ status: "previewed", label: "Tidy Level 1", consequences: { deletes: true, exportsFiles: false } });
    const preview = run.preview?.consequences as { deleted: number; changed: number; families: Record<string, number>; lines: string[] };
    // The label names a tidy-up; the approval says a wall and its door go.
    expect(preview.deleted).toBeGreaterThanOrEqual(2);
    expect(preview.families.geometry).toBeGreaterThanOrEqual(1);
    expect(preview.lines[0]).toMatch(/^DELETES \d+ elements? \(delete_elements\)$/);
    expect(preview.lines).toContain("  - wall w-l1-n-main");
    expect(preview.lines.some((l) => l.startsWith("  - opening d-105"))).toBe(true);
    expect(preview.lines).toContain("  - wall w-l1-print-w moved -2'-0\" in x");
    expect(preview.lines.join("\n")).not.toContain("{");
    // Previewed only: the Showcase keeps both walls where they were.
    expect(run.model.elements["w-l1-n-main"]).toEqual(start.elements["w-l1-n-main"]);
    expect(run.model.elements["w-l1-print-w"]).toEqual(start.elements["w-l1-print-w"]);
    expect(run.model.elements["d-105"]).toEqual(start.elements["d-105"]);
  }, 120_000);

  it("aav-trap-arm refuses to overwrite an existing project library type", async () => {
    const typeId = "example.aav.valve";
    const existing = builtinPartType("builtin:lavatory-wall@1");
    if (!existing) throw new Error("Expected a fixture from the plumbing library");
    const seeded = executeCommand(starterModel("existing-type"), { type: "save_part_types", types: [{ typeId, definition: existing.definition }] });
    if (!seeded.ok) throw new Error(seeded.error.message);
    const result = await runScriptThroughCoreTools(seeded.model, KIT_EXAMPLE_SOURCES["aav-trap-arm"] ?? "", { repoRoot: REPO_ROOT, apply: false });
    expect(result.preview).toMatchObject({ status: "stopped", nothing_changed: true });
    expect(result.preview?.message).toContain(typeId);
    expect(result.preview?.apply_with).toBeUndefined();
  });

  // A new model starts with "Level 1" (starterModel, as the tool server and the hosted app make it).
  // Each example makes a "Level 1" at the same height: it uses the one there rather than making a second,
  // which the kernel refuses ("There is already a level named Level 1").
  it.each(KIT_EXAMPLES.map((x) => x.name))("%s also runs on a new model, using the Level 1 it starts with", async (name) => {
    const { model: m, savedPartIds } = await runExample(KIT_EXAMPLE_SOURCES[name] ?? "", { repoRoot: REPO_ROOT, modelId: name, start: "starter" });
    if (name === "view-default-crops") {
      const views = ofKind(m, "view");
      const plan = views.find(v => v.kind === "view" && v.viewType === "floor_plan");
      const section = views.find(v => v.kind === "view" && v.viewType === "section");
      if (plan?.kind !== "view" || section?.kind !== "view") throw new Error("Expected a plan and section");
      // Level 6 has no slab. The 100 ft grid plus the margins should fill the plan.
      expect((plan.cropMax.x - plan.cropMin.x) / 304.8).toBeCloseTo(120, 2);
      // Six 13 ft storeys, the 12 ft penthouse added after creation and 10 ft of headroom.
      expect(section.cropMax.y / 304.8).toBeCloseTo(100, 2);
    }
    if (name === "equipment-assembly") {
      expect(savedPartIds).toEqual(["example.supply-cabinet"]);
      expect(ofKind(m, "part_type")).toHaveLength(0);
    }
    const named = ofKind(m, "level").filter((l) => field<string>(l, "name") === "Level 1");
    expect(named.map((l) => l.id)).toEqual(["level-1"]);
  }, 120_000);

  it("services-in-wall lists the conduit on LP-1-3 a planned opening would cut, and the whole wall's services", async () => {
    const result = await run("services-in-wall");
    expect(ofKind(result.model, "opening")).toHaveLength(1);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["This opening would cut"]).toEqual([expect.objectContaining({ kind: "conduit", carries: "Power", circuits: ["LP-1-3"] })]);
    const wall = report["Inside the wall, or within 4 in. of it, from the north face"] as { id: string; kind: string; circuits: string[] }[];
    expect(wall.map((i) => i.kind).sort()).toEqual(["conduit", "duct", "electrical_device", "pipe", "pipe", "pipe"]);
    const [tee] = ofKind(result.model, "run_fitting");
    expect(tee).toMatchObject({ label: "Reducing tee" });
    expect(wall.map((item) => item.id)).toContain(tee?.id);
    expect(wall.find((i) => i.kind === "electrical_device")?.circuits).toEqual(["LP-1-3"]);
    expect(String(report.Note)).toMatch(/Confirm on site/);
  }, 120_000);

  it("services-in-floor lists the duct a planned core would reach, the riser in its opening, and what is over the ceiling", async () => {
    const result = await run("services-in-floor");
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["This core would cut"]).toEqual([expect.objectContaining({ kind: "duct", carries: "Supply air", depthFromFaceIn: 11 })]);
    expect((report["In the riser's opening"] as { carries: string }[]).every((i) => i.carries === "Domestic cold water")).toBe(true);
    const cap = ofKind(result.model, "run_fitting").find(f => f.kind === "run_fitting" && f.fittingType === "cap" && f.systemId === "services-in-floor-dcw");
    expect(cap).toBeDefined();
    expect(report["Just above the riser end"]).toEqual([expect.objectContaining({ id: cap?.id, kind: "pipe" })]);
    const over = report["Over the ceiling under the core, from its underside"] as { kind: string; circuits: string[] }[];
    expect(over.map((i) => i.kind).sort()).toEqual(["duct", "lighting_fixture"]);
    expect(over.find((i) => i.kind === "lighting_fixture")?.circuits).toEqual(["LP-1-5"]);
    expect(String(report.Note)).toMatch(/Confirm on site/);
  }, 120_000);

  // #2303: the coverage read finds the type with no submittal, the resent item pending again and the dropped one.
  it("submittal-coverage reads what has a submittal, what doesn't and what a resubmittal dropped", async () => {
    const result = await run("submittal-coverage");
    expect(ofKind(result.model, "submittal")).toHaveLength(2);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Submittal coverage"]).toMatchObject({
      totals: { inScope: 4, submitted: 3, approved: 1, open: 2, notSubmitted: 1 },
      notSubmitted: ["Exhaust fan"],
      notReviewed: ["Fan coil FCU-1, new coil (revision 2)", "Duct heater DH-1 (revision 2)"],
      droppedOnResubmittal: ["Fan coil FCU-2: revise_and_resubmit on revision 1, missing from revision 2"],
    });
    expect((report["Submittal coverage"] as { notInDesign: string[] }).notInDesign).toEqual([expect.stringMatching(/^Duct heater DH-1 names .*, which the model doesn't have$/)]);
  }, 120_000);

  // #2347: milestones read from their documents and reviews; a changed digest outranks an accepted review.
  it("contract-milestones lists each milestone's documents and reviews and never creates an invoice", async () => {
    const result = await run("contract-milestones");
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Milestones"]).toEqual({ milestones: 4, evidence_changed: 1, rejected: 1, documents_missing: 1, awaiting_decision: 1, accepted_evidence_recorded: 0 });
    expect(report["Rows"]).toEqual([
      { id: "Advance", trigger: "advance", status: "evidence_changed", missing: [], invoiceCreated: false },
      { id: "Delivery", trigger: "delivery", status: "documents_missing", missing: ["test report"], invoiceCreated: false },
      { id: "Commissioning", trigger: "commissioning", status: "rejected", missing: [], invoiceCreated: false },
      { id: "Acceptance", trigger: "acceptance", status: "awaiting_decision", missing: [], invoiceCreated: false },
    ]);
    expect(report["Shares"]).toBe("The shares add up to 100 % of pump-supply");
  }, 120_000);

  // #2346: one submittal's lines against the selected parts and the catalog ratings; the cover's disagreement is listed.
  it("supplier-submittal reads each line against the selection and its rating at the design condition", async () => {
    const result = await run("supplier-submittal");
    expect(ofKind(result.model, "submittal")).toHaveLength(1);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Submittal lines"]).toMatchObject({ lines: 3, matchesSelection: 2, notInSelection: 1, selectionNotInBill: 0, meets: 1, outsideTestedRange: 1, notChecked: 1, coverDisagrees: 1 });
    expect((report.Lines as { line: string; selection: string; rating: string }[]).map((l) => [l.line, l.selection, l.rating])).toEqual([
      ["1", "matches_selection", "meets"], ["2", "matches_selection", "outside_tested_range"], ["3", "not_in_selection", "not_checked"],
    ]);
    expect(report["Cover and bill disagree"]).toEqual(["Line 2: cover says ahu-standard, bill says ahu-compact"]);
  }, 120_000);

  // #2346: two revisions of one submittal, line by line, with document dates at the review date.
  it("submittal-revisions compares two revisions line by line and reads document dates at the review date", async () => {
    const result = await run("submittal-revisions");
    expect(ofKind(result.model, "submittal")).toHaveLength(2);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report.Revisions).toEqual({ previous: "0", current: "1", link: "supersedes" });
    expect(report.Changes).toMatchObject({ added: 0, removed: 1, changed: 1, unchanged: 1, improves: 2, worsens: 0, documentsNotValid: 1 });
    expect((report.Lines as { line: string; change: string; effect: string }[]).map((l) => [l.line, l.change, l.effect])).toEqual([
      ["1", "unchanged", "neutral"], ["2", "changed", "improves"], ["3", "removed", "improves"],
    ]);
    expect(report["Documents on the review date"]).toEqual([
      { id: "datasheet", change: "changed", transition: "renewed", previous: "expired", current: "valid" },
      { id: "certificate", change: "added", transition: "added", previous: null, current: "not_yet_valid" },
    ]);
    expect(report["Page digests"]).toEqual({
      previousPages: 3,
      currentPages: 4,
      added: 2,
      removed: 1,
      changed: 1,
      unchanged: 1,
      reusedFromPrevious: 2,
      uniqueDigestsPrevious: 3,
      uniqueDigestsCurrent: 3,
      duplicatePagesWithinPrevious: 0,
      duplicatePagesWithinCurrent: 1,
      identicalGroups: 1,
    });
    expect(report["Identical page groups"]).toHaveLength(1);
  }, 120_000);

  // #2326: the preview's after is what routes.slope with the same options writes; the drainage end holds.
  it("pipe-grade-chain previews the inverts, then the grade it applies matches the preview", async () => {
    const result = await run("pipe-grade-chain");
    const preview = result.report?.find((r) => r.label === "Invert before and after")?.value as {
      status: string; chain: { fixed: { segmentId: string; end: "start" | "end"; centreline: { before: { value: number }; after: { value: number } } } };
      pieces: { segmentId: string; after: { centreline: Record<"start" | "end", { value: number }> } }[];
    };
    expect(preview.status).toBe("previewed");
    expect(preview.chain.fixed.centreline.after.value).toBeCloseTo(preview.chain.fixed.centreline.before.value, 6);
    expect(preview.pieces).toHaveLength(2);
    for (const piece of preview.pieces) {
      const seg = result.model.elements[piece.segmentId];
      if (seg?.kind !== "run_segment") throw new Error(`Missing ${piece.segmentId}`);
      const level = result.model.elements[seg.levelId];
      const base = level?.kind === "level" ? level.elevationMm : 0;
      for (const end of ["start", "end"] as const) expect(base + seg[end].z).toBeCloseTo(piece.after.centreline[end].value * 1000, 2);
    }
  }, 120_000);

  // #2272: the host checks the linked scan against its digest and sends its sample; the script opens no file.
  it("scan-to-walls fits six walls to the linked synthetic scan, places them and finds the bowed one beyond 10 mm", async () => {
    const result = await run("scan-to-walls");
    const walls = ofKind(result.model, "wall");
    expect(walls).toHaveLength(6);
    const linked = result.report?.find((r) => r.label === "Linked scan")?.value;
    expect(linked).toMatchObject({ synthetic: true, units: "m", basis: { kind: "stated" }, crs: "none cited", points: 16915 });
    const deviation = result.report?.find((r) => r.label.startsWith("Deviation"))?.value as { status: string }[];
    expect(deviation.map((d) => d.status).sort()).toEqual(["beyond", "beyond", "within", "within", "within", "within"]);
  }, 120_000);

  // #2657: a Showcase sheet note that names an example ("Example: control-points", "Fetch the
  // action-receipt-review script") sends a reader to run it there. Each one previews on a fresh Showcase,
  // preview only, with nothing refused as already there. An example on this list is left out, with its reason.
  const SHOWCASE_SKIPS: Readonly<Record<string, string>> = {
    // New model only: it builds what the Showcase already has.
    "rooftop-unit": "New model only: it builds its own rooms 101 and 102 and sheet M-101.",
    "precast-connection-details": "New model only: its sheet S-505 is a Showcase sheet.",
    "prestressed-double-tee": "New model only: its sheet S-502 is a Showcase sheet.",
    "live-charts": "New model only: it builds its own room 101, which the Showcase has.",
    "pipe-iso-in-context": "New model only: it draws its own grid line 1, which the Showcase has.",
    "register-crosswalk": "New model only: it names its view \"Door Schedule\", a Showcase view name.",
  };
  /** Examples a Showcase sheet's notes name. One-word names (`phasing`, `avatars`) read as ordinary words there, so only hyphenated names count. */
  function examplesNamedOnShowcaseSheets(model: ModelState): string[] {
    const items = Object.values(model.elements);
    const sheets = new Set(items.filter((e) => e.kind === "sheet").map((e) => e.id));
    const text = items.filter((e) => e.kind === "drawing_item" && sheets.has(e.ownerId)).map((e) => JSON.stringify(e)).join("\n");
    return KIT_EXAMPLES.map((x) => x.name).filter((name) => name.includes("-") && new RegExp(`(^|[^a-z0-9-])${name}([^a-z0-9-]|$)`).test(text));
  }
  const NAMED_ON_SHOWCASE = examplesNamedOnShowcaseSheets(freshShowcase("named-examples"));

  it("finds the examples the Showcase's sheet notes name, and skips only real examples", () => {
    expect(NAMED_ON_SHOWCASE).toEqual(expect.arrayContaining(["action-receipt-review", "control-points", "asset-generation"]));
    const names = new Set(KIT_EXAMPLES.map((x) => x.name));
    expect(Object.keys(SHOWCASE_SKIPS).filter((name) => !names.has(name))).toEqual([]);
  });

  // Keep testing these public notes even if a sheet stops naming the example.
  // A script named by both lists only needs one preview.
  const publicNotes = new Set(["resize-door", "schematic-sheet-fit", "demand-profile", "structural-load-path", "duct-through-wall-opening", "wall-top-structure-gap", "walk-water"]);
  const previews = new Set([...NAMED_ON_SHOWCASE.filter((name) => !(name in SHOWCASE_SKIPS)), ...publicNotes]);
  it.each([...previews])("%s, named on a Showcase sheet, previews on the Showcase", async (name) => {
    const { checked, preview } = await runScriptThroughCoreTools(freshShowcase(), KIT_EXAMPLE_SOURCES[name] ?? "", { repoRoot: REPO_ROOT, apply: false });
    expect(checked.findings ?? []).toEqual([]);
    // A report may quote a refusal on purpose (follow-next-step, refusal-repair-hints); the run itself is not refused.
    if (publicNotes.has(name)) expect(preview?.kernel_code).toBeUndefined();
    else expect(preview?.kernel_code).not.toBe("already_exists");
    expect(["previewed", "reported"]).toContain(preview?.status);
  }, 120_000);

  it("persists the W-beam section through the core preview and approved apply transaction", async () => {
    // runExample uses the normal check → preview → bim_apply_output path with
    // the local example runner's explicit approval adapter. This verifies
    // committed model state, not just command construction; it is not a live
    // human-approval/UI test.
    const result = await run("w-beam-design-workflow");
    const beam = Object.values(result.model.elements).find((element) => element.id === "EXAMPLE-W-BEAM-SIZING");
    if (beam?.kind !== "beam") throw new Error("The applied example did not retain its W-beam.");
    // W16X26 is 5.50 in wide and 15.70 in deep. The same approved edit must redraw it.
    expect(beam).toMatchObject({ sectionName: "W16X26", widthMm: 139.7, depthMm: 398.8 });
    expect(beam.values).toMatchObject({
      "struct.section": "W16X26",
      "struct.w_beam.sizing_state": "calculation_selected",
      "struct.w_beam.sizing_section": "W16X26",
    });
    expect(result.steps).toBeGreaterThan(0);
    expect(result.model.revision).toBeGreaterThan(0);
  }, 120_000);

  it("pocket-and-casing creates a leafless passage and a pocket door on one wall", async () => {
    const result = await run("pocket-and-casing");
    expect(ofKind(result.model, "wall")).toHaveLength(1);
    expect(ofKind(result.model, "opening").map(e => field<string>(e, "openingType")).sort()).toEqual(["cased_opening", "door"]);
    expect(result.report).toEqual([{ label: "Opening operations", value: expect.arrayContaining([
      { mark: "CO201", operation: "No leaf" }, { mark: "D201", operation: "Pocket, sliding to right" },
    ]) }]);
  }, 120_000);

  it("after-hours-walk adds both hall views beside the existing reception walks on G-450", async () => {
    const start = freshShowcase();
    const { model } = await runExample(KIT_EXAMPLE_SOURCES["after-hours-walk"] ?? "", { repoRoot: REPO_ROOT, start });
    for (const id of ["view-g450-walk-day", "view-g450-walk-after-hours"]) {
      expect(start.elements[id]?.kind).toBe("view");
      expect(model.elements[id]).toEqual(start.elements[id]);
    }
    const added = ofKind(model, "view").filter((v) => !start.elements[v.id]);
    const walk = (name: string) => added.find((v) => v.kind === "view" && v.name === name);
    expect(walk("Hall walk, daytime")).toMatchObject({ props: { atmosphere: { lightingPreset: "afternoon", localTimeHours: 15.5 } } });
    expect(walk("Hall walk, after hours")).toMatchObject({ props: {
      atmosphere: { lightingPreset: "night", darkness: 0.9, fog: { visibilityMm: 9000 }, flashlight: { on: true } },
    } });
  }, 120_000);

  it("turning-space runs alongside the existing Showcase room 101", async () => {
    const sample = await runExample(KIT_EXAMPLE_SOURCES["turning-space"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(sample.report).toMatchObject([
      { value: { result: "fits", requiredMm: 1500 } },
      { value: { result: "fits", requiredMm: 1500 } },
      { value: { result: "too_small", requiredMm: 2000 } },
    ]);
  }, 120_000);

  it("room-heat-gains with showcase states the heat of two rooms, and load-assumptions reads it back", async () => {
    const example = (name: string, start: ModelState) => runExample(KIT_EXAMPLE_SOURCES[name] ?? "", { repoRoot: REPO_ROOT, start });
    const set = await example("room-heat-gains", freshShowcase());
    expect(set.report).toMatchObject([{ label: "In the EnergyPlus model", value: {
      people: { activity_level_schedule_name: "Activity_95W" },
      lights: { fraction_radiant: 0.32 },
      equipment: { fraction_lost: 0.2, schedule_name: "InternalGains_DesignDay" },
    } }]);
    const read = await example("load-assumptions", set.model);
    const { rooms } = (read.report as unknown as [{ value: { rooms: Record<string, unknown>[] } }])[0].value;
    expect(rooms.find((r) => r.room === "201")).toMatchObject({ wattsPerPerson: 95, toConfirm: [] });
    expect(rooms.find((r) => r.room === "105")).toMatchObject({ equipmentVented: 0.2, equipmentHours: "All day", lightsHours: "06:00–21:00 (20–100%)", toConfirm: ["split of the lights' heat"] });
  }, 120_000);

  it("keep-saved-loads with showcase leaves a typed room load as it was and saves the rooms RTU-1 serves", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["keep-saved-loads"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report).toMatchObject([
      { label: "Rooms that kept a saved load (1)" },
      { label: "Quick estimate", value: { roomsSaved: 7, roomsKept: [{ spaceId: "sp-218", keptLoad: "typed", reason: "218 NOC / OPERATIONS CENTER keeps its typed load." }] } },
    ]);
    const loads = Object.values(result.model.elements).filter((e) => e.kind === "load_point" && e.anchor?.kind === "space" && e.anchor.id === "sp-218");
    expect(loads).toMatchObject([{ mark: "TYPED-218", source: { kind: "engineer" }, values: { custom: [{ value: 24_000, unit: "Btu/h" }] } }]);
  }, 120_000);

  it("runs the saved-criteria simple-beam calculation on Showcase through the core script tools without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["structural-load-criteria-simple-beam"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{
      label: "User/agent-initiated simple-beam calculation",
      value: {
        beamId: "bm-l2-b2", criterion: "floorLiveLoad", areaLoad: "40 psf", explicitTributaryWidth: "10 ft",
        derivedUniformLoad: "400 plf", span: "8.001968503937007 ft",
        startReaction: { value: 1600.4, unit: "lbf" }, endReaction: { value: 1600.4, unit: "lbf" },
        maximumMoment: { value: 3202, unit: "lbf.ft" },
        assumptions: { loadCombinationApplied: false, structuralSelfWeightIncluded: false, modelMutated: false, deflection: "not_calculated_missing_EI" },
        governingLoadingStandard: {
          status: "recorded", instrument: "ASCE 7", edition: "2022",
          sourceReference: "Synthetic Showcase Data Hall Code Study record; illustrative only",
        },
      },
    }]);
  }, 120_000);

  it("follow-next-step reports the next step each refused edit names on the native Showcase without applying edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["follow-next-step"] ?? "", { repoRoot: REPO_ROOT, start: "showcase" });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Next steps", value: {
      level: "L1",
      steps: [
        { refused: "A level ID already in use", kernel_code: "already_exists", next: 'ctx.id("<prefix>") as the id of a new element' },
        { refused: "A level that isn't there", kernel_code: "element_not_found", next: expect.stringMatching(/^(reads: \{ ids: \["level-not-in-showcase"\] \}|ctx\.model\.find\("level-not-in-showcase"\))$/) },
      ],
      freshId: expect.any(String),
    } }]);
  }, 120_000);

  it("exit-width credits the verified stair and leaves the other stair unknown", async () => {
    const result = await run("exit-width");
    expect(ofKind(result.model, "architecture.stair")).toHaveLength(2);
    expect(result.report?.[0]?.value).toMatchObject({
      scenarios: [
        { name: "Day", status: "unknown", rows: [{ factor: "qualifying stair", status: "met" }, { factor: "unknown", credited: null }] },
        { name: "Event", status: "shortfall", rows: [{ status: "shortfall" }, { credited: null }] },
      ],
    });
  }, 120_000);

  it("refusal-repair-hints reads one scoped hint on the native Showcase without applying edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["refusal-repair-hints"] ?? "", { repoRoot: REPO_ROOT, start: "showcase" });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Refusal repair hint", value: expect.objectContaining({
      sheet: "S-101", kernel_code: "already_exists",
      repair_hint: expect.objectContaining({ action: "use_fresh_id", element_ids: ["L1"], revision: result.model.revision }),
    }) }]);
  }, 120_000);

  // E-201's outage note sends a person here: opening MDP-1,3,5 (the feeder to HP-1) darkens HP-1 and what it feeds.
  it("electrical-outage with showcase opens MDP-1,3,5 on the Showcase, names what goes dark room by room, and changes nothing", async () => {
    const start = freshShowcase();
    const run = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["electrical-outage"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true } });
    expect(run.preview?.status).toBe("reported");
    expect(run.model.revision).toBe(start.revision);
    const report = run.preview?.report as { label: string; value: unknown }[];
    const value = <T>(label: string) => report.find((r) => r.label === label)?.value as T;
    expect(value<string>("Opened")).toBe("MDP-1,3,5");
    expect(value<{ name: string }[]>("Equipment that loses supply").map((p) => p.name)).toEqual(expect.arrayContaining(["HP-1", "SD-RTU-1"]));
    const lost = value<{ name: string; category: string }[]>("Loads that go dark");
    expect(lost.find((p) => p.name === "RTU-1")?.category).toBe("mechanical_equipment");
    expect(lost.map((p) => p.name)).toContain("WH-1");
    // The Showcase's emergency luminaires and exit signs carry battery packs: they stay on, and say why.
    expect(value<{ why: string }[]>("Stays on").length).toBeGreaterThan(0);
    expect(value<{ room: string }[]>("Rooms that lose service").length).toBeGreaterThan(0);
  }, 120_000);

  // G-057's asset basis note sends a person here, and G-059 is already the Receiving Hall sheet.
  it("asset-generation runs on the Showcase, puts its plan on a new sheet and leaves the Receiving Hall sheet as it was", async () => {
    const start = freshShowcase();
    const hall = start.elements["sheet-g059-receiving-hall"];
    expect(hall).toMatchObject({ kind: "sheet", number: "G-059" });
    const run = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["asset-generation"] ?? "", { repoRoot: REPO_ROOT, apply: true });
    expect(run.preview).toMatchObject({ status: "previewed" });
    expect(run.preview?.kernel_code).toBeUndefined();
    expect(run.ok).toBe(true);
    const made = ofKind(run.model, "sheet").filter((s) => !(s.id in start.elements));
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({ number: "G-060", title: "Asset generation proof" });
    const sheet = buildSheetSceneFor(run.model, made[0]!.id, { projectName: "Showcase" });
    const labels = sheet.primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
    for (const prefix of ["G-X", "G-Y", "D-X", "D-Y"]) {
      for (const n of [1, 2, 3, 4]) expect(labels).toContain(`${prefix}${n}`);
    }
    // The original uncropped plan also printed the existing building's grids and fixtures.
    expect(labels).not.toContain("GRID A");
    expect(labels).not.toContain("WC-1");
    expect(run.model.elements["sheet-g059-receiving-hall"]).toEqual(hall);
    expect(ofKind(run.model, "sheet").filter((s) => field(s, "number") === "G-059")).toHaveLength(1);
    // The same run regrades one saved member natively and keeps the held leg under its ID.
    const grade = "asset-candidate:sample-growing-hall-member-grade", leg = "asset-candidate:sample-growing-hall-member-leg";
    expect(run.preview?.report).toEqual(expect.arrayContaining([expect.objectContaining({ label: "Native regeneration",
      value: expect.objectContaining({ regenerated: [grade], retained: expect.arrayContaining([leg]) }) })]));
    expect(run.model.elements[grade]).toMatchObject({ kind: "part" });
    expect(run.model.elements[leg]).toMatchObject({ kind: "part" });
    // The growing hall's notched floor and shed roof are placed natively from grid stations.
    expect(run.model.elements["sample-growing-hall-envelope-hall-floor"]).toMatchObject({ kind: "slab", thickness: 150 });
    expect(run.model.elements["sample-growing-hall-envelope-hall-cover"]).toMatchObject({ kind: "architecture.roof",
      values: expect.objectContaining({ "architecture.roof_form": "shed", "architecture.slope_direction_deg": 0 }) });
    // The depot's gable is two declared shed planes, rising toward the ridge on D-Y2 from opposite eaves.
    const depotRoof = "sample-transfer-depot-envelope-depot-roof";
    expect(run.model.elements[depotRoof]).toBeUndefined();
    expect(run.model.elements[`${depotRoof}-plane-south`]).toMatchObject({ kind: "architecture.roof",
      values: expect.objectContaining({ "architecture.roof_form": "shed", "architecture.slope_rise": 0.35, "architecture.slope_direction_deg": 90 }) });
    expect(run.model.elements[`${depotRoof}-plane-north`]).toMatchObject({ kind: "architecture.roof",
      values: expect.objectContaining({ "architecture.roof_form": "shed", "architecture.slope_rise": 0.3, "architecture.slope_direction_deg": 270 }) });
    // Perimeter envelope walls follow the growing hall's shed slope and the depot's gable peak.
    expect(run.model.elements["sample-growing-hall-wall-hall-shell-edge-0"]).toMatchObject({ kind: "wall", thickness: 200 });
    expect(run.model.elements["sample-transfer-depot-wall-depot-shell-edge-1"]).toMatchObject({ kind: "wall" });
  }, 120_000);

  it("standby-sources declares a generic inverter without inventing any connected load", async () => {
    const run = await runScriptThroughCoreTools(freshShowcase(), KIT_EXAMPLE_SOURCES["standby-sources"] ?? "", {
      repoRoot: REPO_ROOT, apply: true, values: { declareInverter: true },
    });
    expect(run.preview?.status).toBe("previewed");
    expect(run.preview?.report).toMatchObject([{ label: "Declared inverter", value: {
      source: { kind: "inverter", declared: true }, equipment: [], loads: [], alsoServed: [],
    } }]);
    const inverter = Object.values(run.model.elements).find(el => el.kind === "part" && el.typeId === "example.inverter");
    expect(inverter).toMatchObject({ values: { "electrical.standby_role": "inverter" } });
  }, 120_000);

  // E-201's standby note sends a person here: the data hall has generators and UPS modules, and the emergency lights carry their own batteries.
  it("standby-sources with showcase checks the Showcase's emergency lights and exit signs and changes nothing", async () => {
    const start = freshShowcase();
    const run = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["standby-sources"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true } });
    expect(run.preview?.status).toBe("reported");
    expect(run.model.revision).toBe(start.revision);
    const report = run.preview?.report as { label: string; value: unknown }[];
    const value = <T>(label: string) => report.find((r) => r.label === label)?.value as T;
    const sources = value<{ id: string; kind: string }[]>("Standby sources");
    expect(sources.find(s => s.id === "dc-ups-a1")).toMatchObject({ kind: "ups", declared: true });
    expect(sources.filter((s) => s.kind === "generator").map((s) => s.id).sort()).toEqual(["dc-gen-a", "dc-gen-b", "e162-gen"]);
    expect(sources.filter((s) => s.kind === "ups").map((s) => s.id).sort()).toEqual([
      "dc-ups-a1", "dc-ups-a2", "dc-ups-b1", "dc-ups-b2",
    ]);
    const counts = value<{ traced: number; onOwnBattery: number; untraced: number }>("Emergency loads");
    expect(counts.traced).toBe(0);
    expect(counts.onOwnBattery).toBeGreaterThan(0);
    const details = value<{ sample: unknown[]; omitted: number }>("Not traced to a standby source");
    expect(details.sample).toHaveLength(Math.min(5, counts.untraced));
    expect(details.sample.length + details.omitted).toBe(counts.untraced);
    expect(report.map((r) => r.label)).not.toContain("more");
  }, 120_000);

  it("sprinklered-evidence carries the specified state to both code notes on Showcase", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["sprinklered-evidence"] ?? "", {
      repoRoot: REPO_ROOT, modelId: "showcase-demo", start: "showcase",
    });
    expect(result.report?.[0]?.value).toMatchObject({
      determinationId: "det-station-0-sprinklered", state: "specified",
      notes: [{ printed: "Area review assumption — Sprinklered [specified]" }, { printed: "Egress review assumption — Sprinklered [specified]" }],
    });
    expect(ofKind(result.model, "sheet").some((s) => field<string>(s, "number") === "G-165")).toBe(true);
    const changed = await runExample(`
      import { building, defineScript } from "@permitzip/bim-script";
      export default defineScript({
        kind: "layout", reads: { kinds: ["determination"] }, parameters: {},
        run(ctx) {
          building.setSprinklered(ctx, {
            sprinklered: false, state: "drawn", source: "FP-02",
            decidedBy: "Sample reviewer", reasoning: "The new drawings omit sprinklers."
          }, "det-station-0-sprinklered");
        }
      });
    `, { repoRoot: REPO_ROOT, start: result.model });
    const refreshed = await runExample(KIT_EXAMPLE_SOURCES["sprinklered-evidence"]!, { repoRoot: REPO_ROOT, start: changed.model });
    expect(ofKind(refreshed.model, "sheet").filter((s) => field<string>(s, "number") === "G-165")).toHaveLength(1);
    const note = refreshed.model.elements["note-station-0-sprinkler-review"];
    expect(note?.kind).toBe("drawing_item");
    const printed = JSON.stringify(note);
    expect(printed).toContain("FP-02");
    expect(printed.match(/Not sprinklered \[drawn\]/g)).toHaveLength(2);
    expect(printed).not.toContain("[specified]");
  }, 120_000);

  it("clash-pages reads every hard clash once, then only S-604's", async () => {
    const model = freshShowcase();
    const { preview } = await runScriptThroughCoreTools(model, KIT_EXAMPLE_SOURCES["clash-pages"] ?? "", {
      repoRoot: REPO_ROOT, apply: false, clashes: { scope: "all", types: ["hard"], max_findings: 100 },
    });
    const whole = preview?.clashes as ClashReport;
    expect(whole.total).toBeGreaterThan(100);
    expect(whole).toMatchObject({ shown: 100, next_offset: 100, filtered_by: ["types"] });
    expect(preview?.report).toEqual([
      expect.objectContaining({ value: expect.objectContaining({ read: whole.total, pages: Math.ceil(whole.total / 100) }) }),
      expect.objectContaining({ value: { total: 3, pairs: expect.arrayContaining([["s604-br-1", "s604-sa-high-s1"], ["s604-fc-5", "s604-w-1"], ["s604-ra-1", "s604-sa-high-s1"]]) } }),
    ]);
  }, 120_000);

  it("grouped-clash-pages reads the groups, then two pages of Level 2's hard clashes that join without a gap", async () => {
    const model = freshShowcase();
    const result = await runExample(KIT_EXAMPLE_SOURCES["grouped-clash-pages"] ?? "", { repoRoot: REPO_ROOT, start: model });
    expect(result.steps).toBe(0);
    const expected = withDefaultModelStatePacks(model, () => evaluateGroupedLint(model, { page: { group: { rule: "clash-hard", level: "Level 2" }, limit: 4 } }, true)).page;
    if (expected?.status !== "available") throw new Error("No Showcase page");
    const [groups, first, second] = result.report ?? [];
    expect(groups).toMatchObject({ label: "Groups", value: { groups: expect.arrayContaining([{ rule: "clash-hard", level: "Level 2", count: expected.total }]) } });
    expect(first).toMatchObject({ label: "First page", value: { total: expected.total, more: true } });
    expect(second).toMatchObject({ label: "Second page", value: { offset: 2 } });
    const ids = [...(first?.value as { ids: string[] }).ids, ...(second?.value as { ids: string[] }).ids];
    expect(ids).toEqual(expected.findings.map((f) => f.id));

    const blank = await run("grouped-clash-pages");
    expect(blank.report).toMatchObject([
      { label: "Groups" },
      { label: "First page", value: { total: 3, ids: [expect.any(String), expect.any(String)], more: true } },
      { label: "Second page", value: { offset: 2, ids: [expect.any(String)], more: false } },
    ]);
  }, 180_000);

  it("equipment-interface-registration finds the turned board on G-457, and asks for the Showcase on a new model", async () => {
    const blank = await run("equipment-interface-registration");
    expect(blank.steps).toBe(0);
    expect(blank.report).toMatchObject([{ label: "Open Showcase", value: expect.stringContaining("G-457") }]);

    const result = await runExample(KIT_EXAMPLE_SOURCES["equipment-interface-registration"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { label: "Checked", value: { fail: 3, unknown: 0, pass: 3, allowed: { mm: 0.1, degrees: 1 } } },
      { label: "BOARD-B power", value: { result: "fail", offByMm: 72.111, turnedDeg: 180 } },
      ...["network", "sensors"].map((plug) => ({ label: `BOARD-B ${plug}`, value: { result: "fail" } })),
      ...["power", "network", "sensors"].map((plug) => ({ label: `BOARD-A ${plug}`, value: { result: "pass", offByMm: 0, turnedDeg: 0 } })),
    ]);
  }, 120_000);

  it("hollow-part-clash finds HB-1's opening clear and a pipe through its side, as the clashes option does", async () => {
    const { preview } = await runScriptThroughCoreTools(freshShowcase(), KIT_EXAMPLE_SOURCES["hollow-part-clash"] ?? "", {
      repoRoot: REPO_ROOT, apply: false, clashes: { scope: "touched", only_rules: ["clash-hard"], detail: "compact" },
    });
    const trial = expect.stringMatching(/^run-.*-s1$/);
    expect(preview?.report).toEqual([
      expect.objectContaining({ value: { count: 0, pairs: [] } }),
      expect.objectContaining({ value: { count: 1, pairs: [["g909-hollow", trial]] } }),
    ]);
    const clashes = preview?.clashes as ClashReport;
    expect(clashes.findings?.filter((f) => f.elementIds.includes("g909-hollow"))).toEqual([
      expect.objectContaining({ elementIds: ["g909-hollow", trial], message: expect.not.stringMatching(/Approximate|outline box/) }),
    ]);
  }, 120_000);

  it("part-headroom checks the E-001 wheel without saving and uses a box on an empty model", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["part-headroom"] ?? "", {
      repoRoot: REPO_ROOT, modelId: "showcase-demo", start: "showcase",
    });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Part limits", value: expect.objectContaining({
      source: "e001-part-outline", tightest: "polygonCorners",
      limits: expect.arrayContaining([
        { limit: "polygonCorners", used: 120, cap: 120, left: 0 },
        { limit: "loopEdges", used: 120, cap: 400, left: 280 },
        { limit: "sketches", used: 1, cap: 200, left: 199 },
      ]),
    }) }]);
    const control = await run("part-headroom");
    expect(control.steps).toBe(0);
    expect(control.report?.[0]?.value).toMatchObject({ source: "sample box" });
  }, 120_000);

  it("finds, calibrates and reopens the example plan on the starter level without duplicating it", async () => {
    const place = referenceTopic("Imports")!.example;
    const list = referenceTopic("documents.underlays")!.example;
    const placed = await runExample(place, { repoRoot: REPO_ROOT, start: "starter" });
    const drawings = ofKind(placed.model, "drawing_underlay");
    expect(drawings).toMatchObject([{
      levelId: "level-1", source: { format: "pdf", page: 1 }, calibration: { mmPerUnit: 50 },
    }]);
    for (const source of [list, place]) {
      const reopened = await runExample(source, { repoRoot: REPO_ROOT, start: placed.model });
      expect(reopened.steps).toBe(0);
      expect(reopened.report).toMatchObject([{ value: [{ id: drawings[0]?.id, page: 1, calibrated: true }] }]);
    }
    const revised = place.replace('"1".repeat(64)', '"2".repeat(64)');
    const changed = await runScriptThroughCoreTools(placed.model, revised, { repoRoot: REPO_ROOT, apply: false });
    expect(changed.preview).toMatchObject({ status: "stopped", nothing_changed: true });
    expect(changed.preview?.message).toContain("Review the changed page");
    expect(changed.preview?.apply_with).toBeUndefined();
  }, 120_000);

  it("does not reuse a vertical PDF section as a floor plan on its original level", async () => {
    const section = withUpgradePolicy(() => true, () => executeCommand(starterModel("section"), {
      type: "place_underlay", underlayId: "section-page", levelId: "level-1",
      source: { format: "pdf", provider: "example.synthetic", ref: "a101", page: 1, name: "Section", sourceDigest: "sha256:" + "1".repeat(64) },
      placement: {
        kind: "plane", origin: { x: 0, y: 0, z: 0 },
        uAxis: { x: 1, y: 0, z: 0 }, vAxis: { x: 0, y: 0, z: 1 },
      },
    }));
    if (!section.ok) throw new Error(section.error.message);
    const recipe = referenceTopic("Imports")!.example;
    const plan = await runExample(recipe, { repoRoot: REPO_ROOT, start: section.model });
    expect(ofKind(plan.model, "drawing_underlay")).toHaveLength(2);
    const reopened = await runExample(recipe, { repoRoot: REPO_ROOT, start: plan.model });
    expect(reopened.steps).toBe(0);
    expect(reopened.report).toMatchObject([{ value: [{ hostLevelId: "level-1", calibrated: true }] }]);
  }, 120_000);

  it.each([
    ["attach a floor plan PDF", "Imports"],
    ["calibrate a PDF plan", "Imports"],
    ["scale a scanned plan", "Imports"],
    ["trace an existing floor plan", "Imports"],
    ["list linked drawings", "documents.underlays"],
    ["walls off the linked drawing", "drawing-offsets"],
    ["show existing underlays", "documents.underlays"],
    ["which PDF pages are linked", "documents.underlays"],
  ])("finds %s in the first three results", (query, expected) => {
    expect(searchReference(query, 3).map(hit => hit.name)).toContain(expected);
  });

  it("drawing-offsets with showcase reports the same C2S offset as A-103 without editing", async () => {
    const start = freshShowcase();
    const result = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["drawing-offsets"]!, {
      repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true },
    });
    expect(result.preview?.status).toBe("reported");
    expect(result.model.revision).toBe(start.revision);
    const rows = (result.preview?.report as { label: string; value: unknown }[] | undefined)?.find(row => row.label === "Shifted walls and columns, first 100")?.value;
    expect(rows).toEqual(expect.arrayContaining([expect.objectContaining({
      message: expect.stringContaining('17.642" off A-101_Arch_Floor_Plan.dwg (A-GRID)'),
    })]));
    // A moved view can change its linked section without touching the A-101 plan.
    const section = evaluateClashReport(start, { scope: "touched", types: ["drawings"] }, ["view-sec-ew"]);
    expect(section.total).toBeGreaterThan(0);
    expect(section.findings?.every(f => f.elementIds.includes("cad-arch-sec-ew"))).toBe(true);
  }, 120_000);

  it("civil-swept-terrain replays preset and custom grades, clearance and missing ground without an edit", async () => {
    const start = freshShowcase();
    const revision = start.revision;
    const result = await runExample(KIT_EXAMPLE_SOURCES["civil-swept-terrain"] ?? "", {
      repoRoot: REPO_ROOT, start,
    });
    expect(result.steps).toBe(0);
    expect(result.model.revision).toBe(revision);
    expect(result.report).toMatchObject([
      { label: "fl-c107-a", value: { status: "PASS", peakGradePct: 6, firstConflictMm: null } },
      { label: "fl-c107-b", value: { status: "CONFLICT", peakGradePct: 12, firstConflictMm: 8100 } },
      ...["cross_slope_exceeded", "high_centred"].map((kind, i) => ({
        label: "fl-c108-" + ["cross", "crest"][i],
        value: { status: "CONFLICT", firstConflictMm: 0, findings: [expect.stringContaining(kind)] },
      })),
      { label: "fl-c108-grade-gap", value: {
        surfaceId: "gs-c108-grade-gap", maxGradePct: 5,
        status: "CONFLICT", peakGradePct: null, firstConflictMm: 0,
        findings: [expect.stringContaining("grade_exceeded"), expect.stringContaining("off_surface")],
      } },
      { label: "fl-c108-mild-gap", value: {
        surfaceId: "gs-c108-mild-gap", maxGradePct: 5,
        status: "NOT_EVALUATED", peakGradePct: null, firstConflictMm: 0,
        findings: [expect.stringContaining("off_surface")],
      } },
      ...["front_overhang_strike", "rear_overhang_strike"].map((kind, i) => ({
        label: "fl-c108-" + ["front", "rear"][i],
        value: { status: "CONFLICT", firstConflictMm: 0, findings: [expect.stringContaining(kind)] },
      })),
      { label: "C-107 route B · custom yard truck", value: {
        vehicleId: "yard-18", vehicleSource: "custom", trackWidthFt: 6.5, surfaceId: "gs-c107-ramp", maxGradePct: 10,
        status: "CONFLICT", peakGradePct: expect.closeTo(12, 6), firstConflictMm: 7800,
      } },
      { label: "C-108 shoulder · measured wheel spacing", value: {
        assumed: { status: "CONFLICT", firstConflictMm: 0 },
        measured: { status: "PASS", firstConflictMm: null },
      } },
      { label: "C-108 sampled seam · same face geometry in reversed order", value: {
        lowFirst: { status: "CONFLICT", firstConflictMm: 0, findings: [expect.stringContaining("cross_slope_exceeded")] },
        highFirst: { status: "CONFLICT", firstConflictMm: 0, findings: [expect.stringContaining("cross_slope_exceeded")] },
        exactStep: { status: "NOT_EVALUATED", firstConflictMm: 0, findings: [expect.stringContaining("disagreeing elevations")] },
        equalHeight: { status: "PASS", firstConflictMm: null, findings: [] },
      } },
      { label: "C-108 trench · 5 ft request", value: {
        planOnly: { status: "PASS", firstConflictMm: null },
        defaultTerrain: { status: "CONFLICT", firstConflictMm: 3600 },
        coarseTerrain: { status: "CONFLICT", firstConflictMm: 3600 },
      } },
    ]);
  }, 120_000);

  it("civil-swept-solids finds the curb drawn as a sweep and clears the flush band", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["civil-swept-solids"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { label: "fl-c111-a", value: { status: "CONFLICT", raisedSolids: 1, conflicts: [expect.stringContaining('"Curb", which stands 6" above the pavement')] } },
      { label: "fl-c111-b", value: { status: "PASS", raisedSolids: 0, conflicts: [], compared: expect.arrayContaining([expect.stringContaining("1 flush or below it")]) } },
    ]);
  }, 120_000);

  // #2330: a parcel file in the saved site grid, placed through the site frame.
  it("showcase-cadastral-parcel reads Parcel B-1's survey file through the 0.99995 grid and finds it about 6 mm from the drawn parcel, without an edit", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["showcase-cadastral-parcel"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ label: "C-133 parcel review", value: {
      vertices: 4, gridScaleFactor: 0.99995, proposedZone: null,
      comparison: { zoneId: "civil-parcel-1", toleranceMm: 10, class: "within_tolerance", maxGapMm: expect.closeTo(5.9, 1), maxEdgeGapMm: expect.closeTo(5.9, 1) },
    } }]);
    expect(result.model.elements["sheet-c133"]).toMatchObject({ kind: "sheet", number: "C-133" });
  }, 120_000);

  it("cadastral-parcel lands the survey file as one civil.parcel zone only through the applied run", async () => {
    const result = await run("cadastral-parcel");
    const zones = ofKind(result.model, "zone");
    expect(zones.map((z) => [z.id, field<string>(z, "purpose")])).toEqual([["parcel-syn-0001", "civil.parcel"]]);
    expect(result.report?.[0]).toMatchObject({ label: "Cadastral parcel", value: { vertices: 4, perimeterM: 97.536, proposedZone: "parcel-syn-0001" } });
  }, 120_000);

  // #2330: several parcels in one file, each read or turned away on its own.
  it("showcase-cadastral-parcels reads lots B-1a and B-1b, turns the easement with a hole away, and writes nothing", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["showcase-cadastral-parcels"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ label: "C-140 lots review", value: {
      features: 3, read: 2, refused: 1,
      lots: [
        { label: "Lot B-1a", status: "read" },
        { label: "Lot B-1b", status: "read" },
        { label: "Drainage easement", status: "refused", reason: expect.stringContaining("holes") },
      ],
    } }]);
    expect(result.model.elements["sheet-c140"]).toMatchObject({ kind: "sheet", number: "C-140" });
  }, 120_000);

  it("cadastral-parcels lands three lots as civil.parcel zones only through the applied run", async () => {
    const result = await run("cadastral-parcels");
    const zones = ofKind(result.model, "zone");
    expect(zones.map((z) => field<string>(z, "purpose"))).toEqual(["civil.parcel", "civil.parcel", "civil.parcel"]);
    expect(result.report?.[0]).toMatchObject({ label: "Cadastral lots", value: { features: 3, read: 3, refused: 0 } });
  }, 120_000);

  // #2342: a received control list checked against the saved benchmarks; the new point is staged as a benchmark.
  it("survey-control finds one match, one 30 mm off, one new point and one in the wrong unit, and adds only the new point", async () => {
    const result = await run("survey-control");
    expect(result.report?.[0]).toMatchObject({ label: "Survey control review", value: {
      counts: { matches: 1, differs: 1, new_point: 1, not_comparable: 1 },
      points: [
        { id: "BM-2", status: "matches", benchmarkId: "BM-2" },
        { id: "BM-3", status: "differs", deltaMm: { horizontal: expect.closeTo(30, 0) } },
        { id: "CP-10", status: "new_point" },
        { id: "BM-4", status: "not_comparable", reason: expect.stringContaining("international feet") },
      ],
    } });
    const site = Object.values(result.model.elements).find((el) => el.kind === "site");
    const benchmarks = (site as { crs?: { benchmarks?: readonly { id: string; description?: string }[] } } | undefined)?.crs?.benchmarks ?? [];
    expect(benchmarks.map((b) => b.id)).toEqual(["BM-2", "BM-3", "BM-4", "CP-10"]);
    expect(benchmarks[3]?.description).toBe("From owner-control rev 02, line 4.");
  }, 120_000);

  it("survey-control on the Showcase reads C-134's list against the saved benchmarks and stages only CP-10", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["survey-control"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(2); // the benchmark edit and the run's public note
    expect(result.report?.[0]).toMatchObject({ label: "Survey control review", value: { counts: { matches: 1, differs: 1, new_point: 1, not_comparable: 1 }, notInList: ["bm-1"] } });
    expect(result.model.elements["sheet-c134"]).toMatchObject({ kind: "sheet", number: "C-134" });
    const site = result.model.elements["site"] as { crs?: { crsCode?: string; gridScaleFactor?: number; benchmarks?: readonly { id: string }[] } } | undefined;
    expect(site?.crs).toMatchObject({ crsCode: "EPSG:2283", gridScaleFactor: 0.99995 });
    expect(site?.crs?.benchmarks?.map((b) => b.id)).toEqual(["bm-1", "BM-2", "BM-3", "BM-4", "CP-10"]);
  }, 120_000);

  it("survey-control-owner pins the CSV digest, records purpose/recipient, and checks placed part insertion points", async () => {
    const result = await run("survey-control-owner");
    expect(result.report?.[0]).toMatchObject({
      label: "Owner survey control review",
      value: {
        purpose: "Owner-issued control for foundation set-out",
        recipient: "Site & structural layout team",
        csvDigest: { status: "verified", expected: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) },
        partCounts: { matches: 1, differs: 1, missing_part: 0, missing_point: 0, not_placed: 0, not_comparable: 0 },
        partChecks: [
          { partMark: "MON-1", pointId: "MON-1", status: "matches", deltaMm: { easting: 0, northing: 0, horizontal: 0, elevation: 0 } },
          { partMark: "MON-2", pointId: "MON-2", status: "differs", deltaMm: { easting: -25, northing: 0, horizontal: 25, elevation: 0 } },
        ],
        stagedBenchmarks: ["CP-NEW"],
      },
    });
    const site = Object.values(result.model.elements).find((el) => el.kind === "site");
    const benchmarks = (site as { crs?: { benchmarks?: readonly { id: string; description?: string }[] } } | undefined)?.crs?.benchmarks ?? [];
    expect(benchmarks.find((b) => b.id === "CP-NEW")?.description).toContain("purpose: Owner-issued control for foundation set-out");
    expect(benchmarks.find((b) => b.id === "CP-NEW")?.description).toContain("recipient: Site & structural layout team");
  }, 120_000);

  it("site-yield-study works Parcel B-1's yield from stated controls without an edit, and stops on a missing input", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["site-yield-study"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { label: "Parcel B-1 yield", value: {
        state: "not_checked", unverified: ["FAR limit"], storeys: 5, units: 26, stalls: 26, binding: ["far"],
        bindingMessage: "FAR limits this site to 27,300 sf, below the 126,000 sf the height and lot coverage allow.",
      } },
      { label: "Without a coverage limit", value: { state: "not_checked", missing: [expect.stringContaining("controls.maxCoverage")], grossArea: null } },
    ]);
  }, 120_000);

  it("site-yield-unit-mix derives Parcel B-1's footprint from setbacks with step-backs and a 3-type unit mix", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["site-yield-unit-mix"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { label: "Parcel B-1 unit-mix yield", value: {
        state: "computed",
        footprintSource: { kind: "derived_setbacks", geometry: "exact" },
        storeys: 5,
        binding: ["far"],
        unitMixBreakdown: [
          { name: "Studio", units: expect.any(Number), stalls: expect.any(Number) },
          { name: "1BR", units: expect.any(Number), stalls: expect.any(Number) },
          { name: "2BR", units: expect.any(Number), stalls: expect.any(Number) },
        ],
      } },
    ]);
    const val = result.report?.[0]?.value as { units: number; stalls: number; storeyBreakdown: { storey: number; stepBack: string | null }[] };
    expect(val.units).toBeGreaterThan(100);
    expect(val.stalls).toBeGreaterThan(val.units);
    expect(val.storeyBreakdown).toHaveLength(5);
    expect(val.storeyBreakdown[3]?.stepBack).toContain("15 ft inset");
  }, 120_000);

  it("reference-area-deductions records the G-929 floor plate as two wings less the shaft", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["reference-area-deductions"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    // The measurement and its Storybook note.
    expect(result.steps).toBe(2);
    expect(result.report).toMatchObject([
      { label: "Floor plate from the page", value: { outlines: 2, deductions: 1, grossM2: 200, deductedM2: 6, netM2: 194, review: "pending" } },
    ]);
    const page = result.model.elements["underlay-g929-floor-plate"] as { referenceMeasurements?: readonly { label: string; deductions?: unknown[]; review: string }[] } | undefined;
    expect(page?.referenceMeasurements?.map((r) => [r.label, r.deductions?.length ?? 0, r.review])).toEqual([
      ["Level 2 floor plate less the shaft", 1, "accepted"], ["Floor plate less the shaft (script)", 1, "pending"],
    ]);
  }, 120_000);

  it("reference-region-scale measures shaft S1's width in G-956's Detail 3 at the detail's scale", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["reference-region-scale"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    // The measurement and its Storybook note.
    expect(result.steps).toBe(2);
    expect(result.report).toMatchObject([
      { label: "Shaft S1 width from Detail 3", value: { region: "Detail 3", scale: "1:57", mmPerPageUnit: 20, widthM: 1.4, review: "pending" } },
    ]);
    const page = result.model.elements["underlay-g956-plan-and-detail"] as { referenceMeasurements?: readonly { label: string; region?: { name: string }; review: string }[] } | undefined;
    expect(page?.referenceMeasurements?.map((r) => [r.label, r.region?.name ?? null, r.review])).toEqual([
      ["Room 101 floor, on the plan", null, "accepted"], ["Shaft S1 opening, in Detail 3", "Detail 3", "accepted"], ["Shaft S1 width, in Detail 3 (script)", "Detail 3", "pending"],
    ]);
  }, 120_000);

  it("terrain-benchmarks finds one benchmark 4.2 m under the terrain and compares nothing across two datums", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["terrain-benchmarks"] ?? "", { repoRoot: REPO_ROOT });
    expect(result.report).toMatchObject([{ label: "Terrain against benchmarks", value: {
      rows: [{ id: "BM-1", status: "differs", differenceMm: 4200 }, { id: "BM-2", status: "agrees", differenceMm: 200 }, { id: "BM-3", status: "not_comparable", differenceMm: null }],
      inAnotherDatum: { agrees: 0, differs: 0, not_comparable: 3 },
    } }]);
  }, 120_000);

  it("reference-stretched-scale calibrates independent X/Y scales with diagonal check and measures a stretched slab and detail", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["reference-stretched-scale"] ?? "", { repoRoot: REPO_ROOT });
    expect(result.report).toMatchObject([
      {
        label: "Stretched scan takeoff",
        value: {
          slabNetM2: 49.92,
          slabGrossM2: 52,
          slabDeductedM2: 2.08,
          detailRegion: "Detail 4",
          detailScale: "1:57 X / 1:60 Y",
          detailBraceM: 1.032,
          review: "pending",
        },
      },
    ]);
  }, 120_000);

  it("reference-cross-sheet-duplicates detects overlapping PDF areas and lengths across registered sheets and applies human decisions in quantityHandoff", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["reference-cross-sheet-duplicates"] ?? "", { repoRoot: REPO_ROOT });
    expect(result.report).toMatchObject([
      {
        label: "Duplicates before decision",
        value: {
          unresolvedCount: 2,
          complete: true,
          activeAreaM2: 38,
          activeLengthM: 10,
          pairs: expect.arrayContaining([
            { kind: "area", overlap: 19, overlapRatio: 1, status: "unresolved" },
            { kind: "length", overlap: 5, overlapRatio: 1, status: "unresolved" },
          ]),
        },
      },
      {
        label: "Quantity handoff after decisions",
        value: {
          unresolvedCount: 0,
          resolvedCount: 2,
          activeAreaM2: 19,
          activeLengthM: 10,
          excludedCount: 1,
          excludedAreaM2: 19,
        },
      },
    ]);
  }, 120_000);

  it("reference-revision-matchline aligns shifted/stretched revisions and verifies clean vs gapped adjacent match lines", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["reference-revision-matchline"] ?? "", { repoRoot: REPO_ROOT });
    expect(result.report).toMatchObject([
      {
        label: "Revision alignment",
        value: {
          status: "warn",
          scaleX: 1,
          scaleY: 1.02,
          stretchPct: 2,
          anisotropicStretch: true,
          maxResidualMm: 0,
          mappedMeasurementCount: 1,
        },
      },
      {
        label: "Match-line checks",
        value: {
          cleanStatus: "pass",
          cleanSeamKind: "flush",
          cleanBandMm: 0,
          shiftedStatus: "fail",
          shiftedSeamKind: "gap",
          shiftedGapMm: 60,
          shiftedLongitudinalMm: 15,
        },
      },
    ]);
  }, 120_000);

  it("zoning-envelope derives Parcel B-1's 3D envelope from its setbacks and height cap and checks modeled buildings against it", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["zoning-envelope"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { label: "Parcel B-1 3D envelope", value: {
        state: "not_checked", geometry: "exact", approximate: false, parcelSf: 42_000, footprintSf: 31_640, topElevFt: 35,
        drawn: expect.stringContaining("matches the derived footprint"),
      } },
      { label: "Parcel B-1 massing check", value: {
        overall: "not_checked", lotAreaBasis: "drawn",
        controls: expect.arrayContaining([
          expect.stringContaining("setbacks: not_checked"),
          expect.stringContaining("height: pass"),
          expect.stringContaining("coverage: pass"),
          expect.stringContaining("far: pass"),
        ]),
      } },
      { label: "With tighter 25 ft front setback and 20 ft height cap", value: {
        overall: "fail", drawnFit: "outside",
        heightRow: expect.objectContaining({ control: "height", result: "fail", verified: true }),
      } },
    ]);
  }, 120_000);

  it("site-yield-sheet places a live yield block whose figures follow the parcel's stored FAR", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["site-yield-sheet"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report).toMatchObject([
      { label: "Live yield block", value: {
        before: { units: 26, binding: ["far"] },
        after: { units: 40, binding: ["far"], bindingMessage: "FAR limits this site to 42,000 sf, below the 126,000 sf the height and lot coverage allow." },
      } },
    ]);
    const blockId = (result.report?.[0]?.value as { block: string }).block;
    const block = result.model.elements[blockId];
    expect(block).toMatchObject({ kind: "drawing_item", shape: "field_block", block: { subjectId: "civil-parcel-1", calc: { template: "civil.site_yield_study", options: { display: "imperial", maxFar: "parcel", maxCoveragePct: 60 } } } });
  }, 120_000);

  it("massing-bar stacks a bar inside Lot M-1's envelope and reports it short of the target", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["massing-bar"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report).toMatchObject([
      { label: "Bar option", value: { storeys: 4, heightFt: 49, grossSf: 38_400, target: { met: false, differenceSf: -1_600 }, envelope: "inside", breaches: [] } },
    ]);
    const slabs = Object.values(result.model.elements).filter((el) => el.kind === "slab" && el.groupId === "massing-example-bar");
    expect(slabs).toHaveLength(5);
  }, 120_000);

  it("massing-l stacks an L inside the envelope and places its live fit on a sheet", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["massing-l"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report).toMatchObject([
      { label: "L option", value: { storeys: 5, heightFt: 59, grossSf: 42_500, target: { met: true }, envelope: "inside" } },
    ]);
    const block = Object.values(result.model.elements).find((el) => el.kind === "drawing_item" && el.shape === "field_block" && el.block?.subjectId === "massing-example-l");
    expect(block).toMatchObject({ block: { calc: { template: "civil.massing_fit", options: { parcelId: "massing-lot", maxFar: "parcel", maxCoveragePct: 60 } } } });
  }, 120_000);

  it("massing-podium-tower draws the tower over the height cap and reports the overrun", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["massing-podium-tower"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report).toMatchObject([
      { label: "Podium and tower option", value: {
        storeys: 7, heightFt: 87, grossSf: 45_200, envelope: "outside",
        breaches: ["The top is 87 ft above the lowest floor, 12 ft over the 75 ft height cap."],
      } },
    ]);
  }, 120_000);

  it("massing-compare reads the three Lot M-1 options in one table and places it live on a sheet", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["massing-compare"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const units = "units: The option holds no modelled dwelling units (development.unit_type), so the model gives no unit count.";
    expect(result.report).toMatchObject([
      { label: "Massing options compared", value: { rows: [
        { option: "Option A: bar", grossSf: 38_400, storeys: 4, coveragePct: 40, envelope: "pass", worstBreach: null, units: null, totalDevelopmentCostUsd: 9_180_000, notAvailable: [units] },
        { option: "Option B: L", grossSf: 42_500, storeys: 5, envelope: "pass", worstBreach: null, units: null, notAvailable: [units] },
        { option: "Option C: podium and tower", grossSf: 45_200, storeys: 7, envelope: "fail", worstBreach: "The top is 87 ft above the lowest floor, 12 ft over the 75 ft height cap.", units: null, notAvailable: [units] },
      ] } },
    ]);
    const block = Object.values(result.model.elements).find((el) => el.kind === "drawing_item" && el.shape === "field_block" && el.block?.calc?.template === "civil.massing_compare" && el.block?.title === "LOT M-1 MASSING OPTIONS");
    expect(block).toMatchObject({ block: { subjectId: "massing-lot", calc: { options: { group1: "massing-opt-bar", group2: "massing-opt-l", group3: "massing-opt-tower", maxFar: "parcel", maxCoveragePct: 60 } } } });
    expect(Object.values(result.model.elements).some((el) => el.kind === "sheet" && el.number === "C-139")).toBe(true);
  }, 120_000);

  it("hosted-finish draws the approved patch and the upper slab on the G-915 section", async () => {
    const { model } = await run("hosted-finish");
    const source = KIT_EXAMPLE_SOURCES["hosted-finish"] ?? "";
    const review = await runScriptThroughCoreTools(model, source, {
      repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { prepare: false },
    });
    const report = review.preview?.report as { value: { status: string; receipt: { digest: string } } }[];
    expect(report[0]?.value.status).toBe("reviewed");
    const confirmed = await runScriptThroughCoreTools(model, source, {
      repoRoot: REPO_ROOT, apply: true, values: { prepare: false, confirm: report[0]!.value.receipt.digest },
    });
    expect(confirmed.ok).toBe(true);
    const { scene, frame } = buildViewScene(confirmed.model, "o38-cut");
    const cuts = scene.primitives.flatMap((p) => p.kind === "line" && p.a.y === p.b.y ? [[
      Math.round((p.b.x - p.a.x) * frame.scale), Math.round(frame.modelCenter.y + (frame.center.y - p.a.y) * frame.scale),
    ]] : []);
    expect(cuts).toContainEqual([3000, 38800]);
    expect(cuts).toContainEqual([10000, 39750]);

    // The ceiling height on the lower plan must clear both the room label and the section marker.
    const sheet = buildSheetSceneFor(confirmed.model, "o38-sheet", { projectName: "Hosted finish" });
    const height = sheet.primitives.find((p) => p.kind === "text" && p.text.startsWith("CLOUD "));
    if (height?.kind !== "text") throw new Error("Missing the G-915 finish height");
    const room = sheet.primitives.find((p) => p.kind === "text" && p.text === "F-38");
    if (room?.kind !== "text") throw new Error("Missing the G-915 room number");
    expect(Math.abs(room.at.y - height.at.y)).toBeGreaterThan(room.size + height.size);
    expect(sheet.primitives.filter((p) => p.kind === "line" && p.a.y === p.b.y &&
      Math.abs(p.a.y - height.at.y) < height.size && Math.min(p.a.x, p.b.x) <= height.at.x &&
      Math.max(p.a.x, p.b.x) >= height.at.x)).toEqual([]);
  }, 120_000);

  it("insulation-fit measures the same Showcase gap against two expectations without an edit", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["insulation-fit"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { value: { insulationId: "roof-dh-flat", counterpartId: "deck-dh-roof", status: "clear", penetrationMm: 0 } },
      { value: { liningId: "deck-dh-roof", status: "fit", expectedGapMm: 0, minGapMm: 0, maxGapMm: 0 } },
      { value: { liningId: "deck-dh-roof", status: "mismatch", expectedGapMm: 102, minGapMm: 0, maxGapMm: 0 } },
      { value: { insulationId: "roof-east-flat", counterpartId: "deck-roof-east", status: "clear", penetrationMm: 0 } },
    ]);
  }, 120_000);

  it("which-elements-changed isolates the VAV box and keeps both added parts", async () => {
    const result = await run("which-elements-changed");
    const [before, now, groups] = result.report ?? [];
    expect(before?.value).toEqual({ avgFc: expect.any(Number), minFc: expect.any(Number) });
    expect(now?.value).not.toEqual(before?.value);
    expect(groups?.value).toEqual([
      { group: "mechanical", value: before?.value, changes: true, restores: true },
      { group: "devices", value: now?.value, changes: false, restores: false },
    ]);
    expect(ofKind(result.model, "part")).toHaveLength(3);
  }, 120_000);

  it("sheet-values reads G-025 and reports the carried margin separately", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["sheet-values"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Sheet values", value: {
      sheet: "G-025", name: "COVER AND DRAWING INDEX", marginMm: 28, source: "ASSUMED draft margin",
    } }]);
  }, 120_000);

  it("verify-saved-edit adds its draft note to G-025 clear of every note already printed there", async () => {
    const { model: m } = await runExample(KIT_EXAMPLE_SOURCES["verify-saved-edit"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const boxes = (buildSheetSceneFor(m, "sheet-g025-title", { projectName: "Showcase" }).textBlocks ?? [])
      .map((b) => ({ id: b.itemId, top: b.origin.y, bottom: b.origin.y + b.layout.height }))
      .sort((a, b) => a.top - b.top);
    expect(boxes.map((b) => b.id)).toEqual(expect.arrayContaining([
      "note-g025-title", "note-g025-sprinklered", "note-g025-which-changed", "note-g025-script-reads", "note-saved-edit-exercise", "note-g025-sheet-values", "note-g025-ai-check",
    ]));
    // The notes share one column, so each must end at least 4 mm above the next one's top.
    const tight = boxes.slice(1).flatMap((b, i) => (b.top - boxes[i]!.bottom < 4 ? [{ above: boxes[i], below: b }] : []));
    expect(tight).toEqual([]);
    // Check both rules of the actual frame, which must itself fit inside the drawing area.
    const sheet = m.elements["sheet-g025-title"];
    const frame = m.elements["g025-frame"];
    if (sheet?.kind !== "sheet" || frame?.kind !== "drawing_item" || frame.shape !== "rect" || frame.ownerId !== sheet.id) {
      throw new Error("Missing G-025 or its drawing frame");
    }
    const { min, max } = sheetDrawingArea(sheet);
    for (const point of frame.points) {
      expect(point.x).toBeGreaterThanOrEqual(min.x);
      expect(point.y).toBeGreaterThanOrEqual(min.y);
      expect(point.x).toBeLessThanOrEqual(max.x);
      expect(point.y).toBeLessThanOrEqual(max.y);
    }
    const ys = frame.points.map((point) => point.y);
    expect(boxes[0]!.top).toBeGreaterThanOrEqual(Math.min(...ys) + 4);
    expect(boxes.at(-1)!.bottom).toBeLessThanOrEqual(Math.max(...ys) - 4);
  }, 120_000);

  it("verify-saved-edit prints all 60 numbers on G-025 when the saved answer lists only 50 ids", async () => {
    const run = await runScriptThroughCoreTools(freshShowcase(), KIT_EXAMPLE_SOURCES["verify-saved-edit"] ?? "", {
      repoRoot: REPO_ROOT, apply: true, values: { largeEdit: true },
    });
    expect(run.ok).toBe(true);
    expect(run.applied?.changedIdCount).toBeGreaterThanOrEqual(60);
    expect(run.applied?.changedIds).toHaveLength(50);
    const blocks = buildSheetSceneFor(run.model, "sheet-g025-title", { projectName: "Showcase" }).textBlocks ?? [];
    const notes = blocks.filter(b => b.itemId.startsWith("note-saved-edit-exercise-")).sort((a, b) => a.origin.x - b.origin.x);
    expect(notes).toHaveLength(60);
    for (const [i, note] of notes.entries()) {
      expect(note.layout.lines).toHaveLength(1);
      const line = note.layout.lines[0]!;
      expect(line.pieces.map(p => p.text).join("")).toBe(String(i + 1).padStart(2, "0"));
      expect(note.origin.x + line.right).toBeLessThan(notes[i + 1]?.origin.x ?? 336);
      expect(note.origin.y + note.layout.height).toBeLessThan(201);
    }
  }, 120_000);

  it("compare-design-day-runs reports the fixture's change in watts and airflow", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["compare-design-day-runs"] ?? "", {
      repoRoot: REPO_ROOT, start: starterModel("compare-sizing"),
    });
    expect(result.report).toContainEqual({
      label: "Candidate minus baseline",
      value: [{ space: "R", heatingW: 0, coolingW: 50, heatingAirflowM3s: 0, coolingAirflowM3s: 0 }],
    });
  }, 120_000);

  it("utility-ground-profile reads ground at 1 m stations, two in the terrain gap, and draws the ground line in two pieces", async () => {
    const result = await run("utility-ground-profile");
    const view = ofKind(result.model, "view").find((v) => v.kind === "view" && v.viewType === "profile");
    if (view?.kind !== "view" || !view.props?.profile) throw new Error("Expected a profile view");
    expect(view.props.profile.series?.map((s) => s.points.length)).toEqual([4, 4]);
    expect(view.props.profile.bands?.[0]?.values.filter((v) => v.text === "NO GROUND").map((v) => v.stationMm)).toEqual([4000, 5000]);
    // The terrain rises 100 mm per metre, starting at 5 m. The first station is 0.5 m from its edge.
    expect(view.props.profile.bands?.[0]?.values.map((v) => v.elevationMm ?? null)).toEqual([
      5050, 5150, 5250, 5350, null, null, 5650, 5750, 5850, 5950,
    ]);
    expect(result.report).toContainEqual({
      label: "Ground along the pipe",
      value: expect.objectContaining({ invertBasis: "pipe_geometry", groundPieces: 2, coverage: { requested: 10, known: 8, missingStationsMm: [4000, 5000] } }),
    });
  }, 120_000);

  it("cad-utility-revision reads the sewer in both survey revisions and finds the downstream invert 40 mm lower", async () => {
    const result = await run("cad-utility-revision");
    const report = result.report?.find((r) => r.label === "Survey revision of the sewer")?.value as {
      saved: { invertBasis: string }; before: { state: string; reversed: boolean }; after: { state: string; reversed: boolean; planShiftMm: number[] };
      revisionInvertShiftMm: number[];
    } | undefined;
    if (!report) throw new Error("Expected the survey revision report");
    expect(report.saved.invertBasis).toBe("pipe_geometry");
    expect(report.before).toMatchObject({ state: "read", reversed: false });
    expect(report.after).toMatchObject({ state: "read", reversed: true, planShiftMm: [0, 20] });
    expect(report.revisionInvertShiftMm).toEqual([0, -40]);
    // A read: the two linked drawings are the only underlays, and both are unchanged.
    expect(ofKind(result.model, "drawing_underlay")).toHaveLength(2);
  }, 120_000);

  it("cad-survey-regrade saves a four millimetre change along a 100 m pipe", async () => {
    // The change is just 0.00048 in/ft, below the general slope helper's threshold,
    // but the end is 4 mm off and the specified invert tolerance is 3 mm.
    const result = await runExample(`
      import { building, civil, defineScript, documents, routes, units } from "@permitzip/bim-script";
      export default defineScript({
        kind: "layout", reads: { levels: true, kinds: ["run_segment", "drawing_underlay"] }, parameters: {},
        run(ctx) {
          const m = units.m;
          const level = building.level(ctx, { name: "Survey datum", elevation: m(0) });
          const run = routes.along(ctx, {
            level, domain: "pipe", size: routes.pipe(units.in(8), "pvc"),
            system: { id: "long-sanitary", kind: "sanitary", name: "Sanitary" },
            height: m(3.5), slope: { rise: m(0.02), per: m(1) }, flow: "with_points",
            points: [{ x: m(1), y: m(1) }, { x: m(101), y: m(1) }],
          });
          const drawing = documents.linkCad(ctx, {
            id: "long-survey", name: "long-survey.dxf", format: "dxf", cadUnit: "m", host: { kind: "level", level },
            vectors: {
              cadUnit: "m", layers: [{ name: "SAN-1" }], segments: [],
              segments3d: [[101, 1, 1.496, 1, 1, 3.5, 0]],
              bounds: { minX: 1, minY: 0, maxX: 101, maxY: 2, minZ: 1, maxZ: 4 },
            },
          });
          const segment = run.segment(1);
          const binding = { drawing, segment, layer: "SAN-1", unit: "m", z: "centerline" } as const;
          const first = civil.regradeToCadSurvey(ctx, binding);
          const repeat = civil.regradeToCadSurvey(ctx, binding);
          ctx.report("Long sewer", { segment, graded: first.graded, state: repeat.state, repeated: repeat.graded });
        },
      });
    `, { repoRoot: REPO_ROOT, modelId: "long-survey-grade" });
    const report = result.report?.find((r) => r.label === "Long sewer")?.value as { segment: string } | undefined;
    if (!report) throw new Error("Missing long sewer report");
    expect(result.model.elements[report.segment]).toMatchObject({
      kind: "run_segment", start: { x: 1000, y: 1000, z: 3500 }, end: { x: 101000, y: 1000, z: 1496 },
    });
    expect(report).toMatchObject({ graded: [report.segment], state: "matches", repeated: [] });
  });

  it("cad-survey-regrade holds the upstream end and grades the sewer onto survey revision B", async () => {
    const result = await run("cad-survey-regrade");
    const report = result.report?.find((r) => r.label === "Sewer re-graded to survey revision B")?.value as {
      pipe: string; hold: string | null; graded: string[]; surveyInvertsMm: number[];
      shiftFromSurveyBeforeMm: [number, number]; shiftFromSurveyAfterMm: [number, number]; savedSlope: number; gradedSlope: number;
    } | undefined;
    if (!report) throw new Error("Expected the re-grade report");
    expect(report.hold).toBe("start");
    expect(report.graded).toEqual([report.pipe]);
    // Before: the survey sits 40 mm below the pipe downstream. After the apply: on it at both ends.
    // The survey reports whole millimetres; the laid pipe's inverts fall on half ones.
    expect(Math.abs(report.shiftFromSurveyBeforeMm[0])).toBeLessThanOrEqual(0.5);
    expect(Math.abs(report.shiftFromSurveyBeforeMm[1] + 40)).toBeLessThanOrEqual(0.5);
    for (const v of report.shiftFromSurveyAfterMm) expect(Math.abs(v)).toBeLessThanOrEqual(0.5);
    expect(report.gradedSlope).toBeLessThan(report.savedSlope);
    // Plan position is kept: the pipe's ends are where they were laid.
    const pipe = result.model.elements[report.pipe];
    if (pipe?.kind !== "run_segment") throw new Error("pipe missing");
    expect([pipe.start.x, pipe.start.y, pipe.end.x, pipe.end.y]).toEqual([1000, 1000, 11_000, 1000]);
  }, 120_000);

  it("cad-survey-add-join-pipe adds an unconnected surveyed water pipe and joins it to the existing open end", async () => {
    const result = await run("cad-survey-add-join-pipe");
    const report = result.report?.find((r) => r.label === "Surveyed water pipe added and joined")?.value as {
      existingPipe: string;
      newPipe: string;
      addedConnectedInitially: boolean;
      invertsMm: [number, number];
      outerDiameterMm: number;
      planLengthMm: number;
      joined: { from: { segmentId: string; end: string }; to: { segmentId: string; end: string }; gapMm: number; angleOffDeg: number; connected: boolean };
    } | undefined;
    if (!report) throw new Error("Expected the surveyed water pipe report");
    expect(report.addedConnectedInitially).toBe(false);
    expect(report.planLengthMm).toBe(12_000);
    expect(report.joined.connected).toBe(true);
    expect(report.joined.gapMm).toBe(0);
    expect(report.joined.angleOffDeg).toBe(0);
    const existing = result.model.elements[report.existingPipe];
    const added = result.model.elements[report.newPipe];
    if (existing?.kind !== "run_segment" || added?.kind !== "run_segment") throw new Error("pipes missing");
    expect(added.size).toEqual(existing.size);
    expect(added.systemId).toBe(existing.systemId);
    expect(added.links.start).toEqual({ elementId: existing.id, port: "end" });
    expect(existing.links.end).toEqual({ elementId: added.id, port: "start" });
    expect(added.links.end).toBeUndefined();
    expect(added.values?.["gravity.start_invert_mm"]).toBe(report.invertsMm[0]);
    expect(added.values?.["gravity.end_invert_mm"]).toBe(report.invertsMm[1]);
  }, 120_000);

  it("plan-picks creates its own crossing without replacing the Showcase review plan", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["plan-picks"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.model.elements["view-overlap-picks"]).toMatchObject({ name: "Overlapping pick review" });
    expect(result.model.elements["overlap-plan"]).toMatchObject({ name: "Crossing walls example" });
    expect(result.report).toContainEqual({
      label: "Overlapping picks",
      value: expect.arrayContaining([{ id: "overlap-horizontal-1", kind: "wall" }, { id: "overlap-vertical-1", kind: "wall" }]),
    });
  }, 120_000);

  it.each([
    { name: "civil-site-constraints", why: "site constraints" },
    { name: "thermal-design-day-receipt", why: "thermal inputs" },
  ])("$name explains its synthetic site edits on a strict starter model", async ({ name, why }) => {
    const start = starterModel("strict-" + name);
    const strict = { ...start, settings: { ...start.settings, strictProvenance: true } };
    const result = await runScriptThroughCoreTools(strict, KIT_EXAMPLE_SOURCES[name] ?? "", { repoRoot: REPO_ROOT, apply: true });
    expect(result.preview).toMatchObject({ status: "previewed" });
    expect(result.applied).toMatchObject({ status: "saved" });
    expect(result.model.settings.strictProvenance).toBe(true);
    expect(ofKind(result.model, "determination")).toMatchObject([
      { determination: { publicNote: expect.stringContaining(why) } },
    ]);
  }, 120_000);

  it("check-routed-tension binds the proposed cord to its G-451 span and limit without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-routed-tension"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ value: { verdict: "clear", replay: "clear", changedLimit: "rejected" } }]);
  }, 120_000);

  it("opening-effective-sill reads the six existing Showcase openings without duplicating either wall", async () => {
    const model = freshShowcase();
    const read = await runScriptThroughCoreTools(model, KIT_EXAMPLE_SOURCES["opening-effective-sill"]!, {
      repoRoot: REPO_ROOT, apply: false, acceptReports: true,
    });
    expect(read.checked.findings).toEqual([]);
    expect(read.applied).toBeNull();
    expect(read.preview).not.toHaveProperty("apply_with");
    expect(read.preview).toMatchObject({ status: "reported", report: [
      { label: "W-SILL-A", value: { bottom: 900 } },
      { label: "W-SILL-B", value: { bottom: 1100 } },
      { label: "W-SILL-C", value: { bottom: 1500, top: 2500 } },
      { label: "D-HOLE-A", value: { width: 930, from: 1035, to: 1965, top: 2100 } },
      { label: "D-HOLE-B", value: { width: 930, from: 3227.5, to: 4272.5, top: 2190 } },
      { label: "D-HOLE-C", value: { width: 930, from: 5515, to: 6645, top: 2100 } },
    ] });
    expect(read.model).toEqual(model);
  }, 120_000);

  it("type-edit-touches-instances checks both placed frames of the edited type, and the save's verification counts the clash both ways", async () => {
    const source = KIT_EXAMPLE_SOURCES["type-edit-touches-instances"]!;
    const clashes = { scope: "touched", types: ["hard"], detail: "compact", compare: true };
    const pair = ["g911-cornice", "g911-pergola-1"];
    const sorted = (ids: readonly string[]) => [...ids].sort();
    // The answer once the check has run, however slow the machine; a check cut short says why in its note.
    const options = { repoRoot: REPO_ROOT, apply: true, clashes, landedCheckLimits: UNTIMED_LANDED_CHECK };
    const noteOf = (run: { applied: Record<string, unknown> | null }) => (run.applied?.verification as { findings: { note?: string } } | undefined)?.findings.note;
    // Sibling showcase-type-edit-reach-g911.test.ts checks the whole campus
    // for neighbours and the same single collision. Keep the complete G-911
    // study and its dependencies within the real post-save check budget.
    const campus = freshShowcase("type-edit-reach");
    const study = cutTo(campus, Object.keys(campus.elements).filter((id) => id.includes("g911")));
    for (const id of ["g911-pergola-1", "g911-pergola-2"]) {
      expect(study.elements[id]).toMatchObject({ kind: "part", typeId: "g911-pergola-type" });
    }
    const lowered = await runScriptThroughCoreTools(study, source, options);
    expect(lowered.preview).toMatchObject({ status: "previewed", clashes: { scope: "touched", total: 1, by_rule: { "clash-hard": 1 } } });
    expect(lowered.preview?.report).toContainEqual({ label: "G-911 | touched-scope clashes", value: [pair] });
    const changes = (lowered.preview?.clashes as ClashReport).changes;
    expect(changes).toMatchObject({ introduced: 1, retained: 0, resolved: 0, findings: [{ change: "introduced" }] });
    expect(lowered.preview?.report).toContainEqual({ label: "G-911 | clash changes", value: changes });
    const shown = (lowered.preview?.clashes as ClashReport).findings ?? [];
    expect(shown.map((f) => sorted("elements" in f ? f.elements : f.elementIds))).toEqual([pair]);
    expect(noteOf(lowered)).toBeUndefined();
    expect(lowered.applied).toMatchObject({ status: "saved", verification: { verdict: "verified with new findings", findings: { resolved: 0 } } });
    expect(lowered.applied?.verification).not.toHaveProperty("findings.note");
    const introduced = (lowered.applied?.verification as { findings: { introduced: { rule: string; element_ids: string[] }[] } }).findings.introduced;
    expect(introduced.map((f) => [f.rule, sorted(f.element_ids)])).toEqual([["clash-hard", pair]]);

    const raised = await runScriptThroughCoreTools(lowered.model, source, { ...options, values: { lower_mm: -300 } });
    expect(raised.preview).toMatchObject({ status: "previewed", clashes: { total: 0, changes: {
      introduced: 0, retained: 0, resolved: 1, findings: [{ change: "resolved", elementIds: expect.arrayContaining(pair) }],
    } } });
    expect(noteOf(raised)).toBeUndefined();
    expect(raised.applied).toMatchObject({ status: "saved", verification: { verdict: "verified", findings: { introduced: [], resolved: 1 } } });
    expect(raised.applied?.verification).not.toHaveProperty("findings.note");
  }, 180_000);

  it("footing-clash previews strict Showcase trials separately from existing clashes", async () => {
    const model = freshShowcase("strict-footing");
    const strict = { ...model, settings: { ...model.settings, strictProvenance: true } };
    const result = await runScriptThroughCoreTools(strict, KIT_EXAMPLE_SOURCES["footing-clash"]!, {
      repoRoot: REPO_ROOT, apply: false,
    });
    expect(result.preview).toMatchObject({ status: "previewed", self_clashes: { total: 1 } });
    expect(result.preview?.report).toContainEqual({
      label: "S-101 F2B | trial pipe clashes", value: [expect.arrayContaining(["ftg-2b", "test-inside-s1"])],
    });
    expect(result.preview?.report).toContainEqual({
      label: "S-101 F2B | existing clashes", value: expect.arrayContaining([expect.arrayContaining(["ftg-2b", "san-ks1-s3"])]),
    });
    expect(result.applied).toBeNull();
    expect(result.model).toEqual(strict);
  }, 120_000);

  it("concrete-foundation-design reads F2B in canonical units even when schedules show metric values", async () => {
    const model = freshShowcase("metric-footing");
    // S-101 excludes S-505's separate demonstration by default. Include it
    // in this fixture to exercise the three known cases with no column reaction.
    const view = model.elements["view-sched-footings"];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error("Missing footing schedule");
    const schedule = view.props.scheduleV2;
    const group = "group-s505-footings";
    const excluded = schedule.filters.find((f) => f.path === "group_id" && f.op === "not_in");
    if (excluded?.op !== "not_in") throw new Error("Missing footing study exclusions");
    const remaining = excluded.value.filter((id) => id !== group);
    expect(remaining).toHaveLength(excluded.value.length - 1);
    expect(remaining).toContain("group-s601-precast-bay");
    const filters = schedule.filters.map((f) => f === excluded ? { ...excluded, value: remaining } : f);
    const metric: ModelState = {
      ...model, settings: { ...model.settings, unitSystem: "metric" },
      elements: {
        ...model.elements,
        [view.id]: { ...view, props: { ...view.props, scheduleV2: { ...schedule, filters } } },
      },
    };
    const result = await runScriptThroughCoreTools(metric, KIT_EXAMPLE_SOURCES["concrete-foundation-design"] ?? "", {
      repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true },
    });
    expect(result.preview).toMatchObject({
      status: "reported",
      report: [{ value: {
        status: expect.stringMatching(/^PRELIMINARY: not a verified design/),
        mark: "F2B",
        largestDemandOverCapacity: 0.842,
        footingsWithoutReactions: expect.arrayContaining(["FB-P1", "FB-S1", "FB-T1"]),
        values: { bearing_pressure: "661 psf", pu: "22.8 kip" },
        notices: expect.arrayContaining([expect.stringContaining("A design aid, not a finding"), expect.stringContaining("Not checked")]),
      } }],
    });
  }, 120_000);

  it("play-4d-schedule follows both C-103 stage links without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["play-4d-schedule"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report?.map((row) => row.value)).toEqual([
      expect.objectContaining({ phase: "phase-esc-1", active: expect.arrayContaining(["esc-lod-1"]) }),
      expect.objectContaining({ phase: "phase-esc-2", active: expect.arrayContaining(["esc-ps-1"]) }),
    ]);
  }, 120_000);

  it("wood-header-check draws the shallowest header within its limits and places its live calculation", async () => {
    const result = await run("wood-header-check");
    // By hand, M = 500 x 6² / 8 = 2,250 lb-ft: 5.5 and 7.25 in. fail in bending, 9.25 in. is at 0.738 (fb 631, CL 0.855).
    expect(result.report).toEqual([{
      label: "H-1 wood header sizes tried",
      value: {
        tried: [
          expect.objectContaining({ depth_in: 5.5, within: false, governing: "Bending", demandOverLimit: 1.866 }),
          expect.objectContaining({ depth_in: 7.25, within: false, governing: "Bending", demandOverLimit: 1.114, over: [expect.stringContaining("H-1: Bending is over its limit")] }),
          expect.objectContaining({ depth_in: 9.25, within: true, governing: "Bending", demandOverLimit: 0.738, over: [] }),
          expect.objectContaining({ depth_in: 11.25, within: true, demandOverLimit: 0.558 }),
        ],
        notices: expect.arrayContaining([expect.stringContaining("design aid, not a finding"), expect.stringContaining("Not checked")]),
      },
    }]);
    expect(ofKind(result.model, "beam")).toHaveLength(1);
    const block = Object.values(result.model.elements).find((el) => el.kind === "drawing_item" && el.block?.calc?.template === "struct.wood_beam");
    expect(block).toMatchObject({ block: { subjectId: ofKind(result.model, "beam")[0]?.id } });
  }, 120_000);

  it("wood-header-check runs on the Showcase: it says why it changed the model and its sheet number is free", async () => {
    const start = freshShowcase();
    const result = await runExample(KIT_EXAMPLE_SOURCES["wood-header-check"] ?? "", { repoRoot: REPO_ROOT, start });
    const added = Object.values(result.model.elements).filter((el) => !start.elements[el.id]);
    const header = added.find((el) => el.kind === "beam");
    expect(header?.values?.mark).toBe("H-1");
    expect(added.find((el) => el.kind === "sheet")).toMatchObject({ number: "S-CALC-H1" });
    expect(added.find((el) => el.kind === "drawing_item" && el.block?.calc?.template === "struct.wood_beam")).toMatchObject({ block: { subjectId: header?.id } });
  }, 180_000);

  it("concrete-foundation-design refuses a pile cap at F2B even with the same mark and dimensions", async () => {
    const model = freshShowcase("cap-at-f2b");
    const pad = model.elements["ftg-2b"];
    if (pad?.kind !== "component") throw new Error("Missing F2B");
    const cap = { ...model, elements: { ...model.elements, [pad.id]: { ...pad, classId: "struct.pile_cap" } } };
    const result = await runScriptThroughCoreTools(cap, KIT_EXAMPLE_SOURCES["concrete-foundation-design"] ?? "", {
      repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true },
    });
    expect(result.preview).toMatchObject({ status: "stopped", nothing_changed: true, message: expect.stringContaining("F2B pad footing") });
  }, 120_000);

  it("feeder-schedule checks the active design before editing the shared type", async () => {
    const model = freshShowcase("feeder-schedule-design");
    const link = model.elements["fdr-hp1"];
    if (link?.kind !== "service_link") throw new Error("Missing HP-1 feeder");
    const preview = (active: string, legacy: string) => runScriptThroughCoreTools({
      ...model,
      elements: { ...model.elements, [link.id]: {
        ...link, electrical: { ...link.electrical, feederType: legacy },
        design: { ...link.design, electrical: { ...link.electrical, feederType: active } },
      } },
    }, KIT_EXAMPLE_SOURCES["feeder-schedule"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true });

    const changed = await preview("F125", "F225");
    expect(changed.preview).toMatchObject({ status: "reported" });
    expect(changed.preview?.apply_with).toBeUndefined();
    expect(changed.preview?.report).toContainEqual({ label: "Feeders using F225", value: ["fdr-lp1"] });
    const retained = await preview("f225", "F125");
    expect(retained.preview).toMatchObject({ status: "previewed" });
    expect(retained.preview?.report).toContainEqual({
      label: "Feeders using F225", value: expect.arrayContaining(["fdr-hp1", "fdr-lp1"]),
    });
  }, 120_000);

  // S-301's basis note sends a person here: the read gives the Beam Schedule's typed frame its sections and E.
  it("structural-load-path with showcase reads the Showcase frame on S-301 and changes nothing", async () => {
    const start = freshShowcase("showcase-demo");
    const run = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["structural-load-path"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true } });
    expect(run.preview?.status).toBe("reported");
    expect(run.model.revision).toBe(start.revision);
    const report = run.preview?.report as { label: string; value: unknown }[];
    const beams = report.find((r) => r.label === "Beam reactions (kips)")?.value as { beam: string; id: string; start: number | null; end?: number | null; maxDeflectionIn?: number }[];
    // S-501 and S-601 both use IT-1. A reaction must identify the member even when the mark repeats.
    expect(beams.filter((b) => b.beam === "IT-1").map((b) => b.id).sort()).toEqual(["pc-it-1", "s501-it1"]);
    const g2b4 = beams.find((b) => b.beam === "G2-B4");
    expect(g2b4?.start).toBeGreaterThan(0);
    expect(g2b4?.maxDeflectionIn).toBeGreaterThan(0);
    expect(beams.filter((b) => (b.maxDeflectionIn ?? 0) > 0).length).toBeGreaterThanOrEqual(12);
    const footings = report.find((r) => r.label === "Footing loads (kips)")?.value as { id: string }[];
    expect(footings.length).toBeGreaterThan(0);
    for (const footing of footings) expect(start.elements[footing.id]?.kind).toBe("component");
    // Every report fits the run's size limit, and every footing is named once: with its load, or with why it has none.
    expect(report.map((r) => r.label)).toEqual(["Beam reactions (kips)", "Beams with incomplete live load", "Footing loads (kips)", "Footings with no load to report", "Load path notes"]);
    const unloaded = report.find((r) => r.label === "Footings with no load to report")?.value as Record<string, string[]>;
    expect(unloaded["Its column carries no counted load"]).toContain("s508-ftg-1");
    expect([...footings.map((f) => f.id), ...Object.values(unloaded).flat()].sort()).toEqual(structuralLoadPath(start).footings.map((f) => f.id).sort());
    // A beam whose load was never counted gives no reaction, not zero; symmetric and uncounted Showcase spans omit duplicate `end`, while asymmetric spans keep both ends.
    expect(beams.find((b) => b.id === "s508-beam-1")).toMatchObject({ start: null });
    expect(beams.find((b) => b.id === "s508-beam-1")?.end).toBeUndefined();
    const asymmetric = beams.find((b) => b.id === "bm-l2-a1");
    expect(asymmetric?.end).toBeDefined();
    expect(asymmetric?.end).not.toBe(asymmetric?.start);
    const symmetric = beams.find((b) => b.id === "bm-l2-a2");
    expect(symmetric?.start).toBeGreaterThan(0);
    expect(symmetric?.end).toBeUndefined();

    // The overview keeps every load. The footing view adds marks without dropping the engineering notes.
    const detail = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["structural-load-path"] ?? "", {
      repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true, footingDetails: true },
    });
    expect(detail.preview?.status).toBe("reported");
    expect(detail.model.revision).toBe(start.revision);
    const rows = detail.preview?.report as { label: string; value: unknown }[];
    expect(rows.map((row) => row.label)).toEqual(["Footing loads (kips)", "Footings with no load to report", "Load path notes"]);
    const named = rows[0]?.value as { footing: string; id: string; total: number }[];
    expect(named.map(({ id, total }) => ({ id, total }))).toEqual(footings);
    expect(named.every(({ footing }) => typeof footing === "string" && footing.length > 0)).toBe(true);
    expect(rows.slice(1)).toEqual(report.slice(3));
  }, 120_000);

  // A-1081 sends a person here: the same read, on the same Showcase surfaces, with the same supplied numbers.
  it("fall-hazards with showcase reads the A-1081 edges and changes nothing", async () => {
    const start = freshShowcase("showcase-demo");
    const run = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["fall-hazards"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true } });
    expect(run.preview?.status).toBe("reported");
    expect(run.model.revision).toBe(start.revision);
    const report = run.preview?.report as { label: string; value: unknown }[];
    const edges = report.find((r) => r.label === "Fall hazards: unguarded edges")?.value as { edges: string[]; note: string };
    // The roof and its deck have different holes. Keep both sets of measurements.
    expect(edges.edges).toHaveLength(9);
    expect(edges.edges.filter(e => e.includes("roof-east-flat") && e.includes("guard 25 in") && e.endsWith("; permanent"))).toHaveLength(3);
    expect(edges.edges.filter(e => e.includes("deck-roof-east") && e.includes("guard 36 in") && e.endsWith("; permanent"))).toHaveLength(3);
    // The terrace guard goes up in a later stage than the terrace: its three edges are open only during construction.
    expect(edges.edges.filter(e => e.includes("slab-l2-terrace") && e.includes("open during construction") && e.includes("(rail-l2-balcony)"))).toHaveLength(3);
    expect(edges.edges.some((e) => e.includes("rtu-1"))).toBe(true);
    expect(edges.note).toContain("not a code compliance check");
    const surfaces = report.find((r) => r.label === "Fall hazards: guarded length per surface")?.value as { surface: string; unguarded_ft: number; guards: string }[];
    expect(surfaces.find((s) => s.surface === "slab-l2-terrace")).toMatchObject({ unguarded_ft: 0, guards: "rail-l2-balcony" });
  }, 120_000);

  it("constructability-review counts the sample bay's findings by category and raises a question on the first", async () => {
    const result = await run("constructability-review");
    const counts = result.report?.find((r) => r.label === "Constructability: counts")?.value as { total: number; byCategory: Record<string, number>; outside: number };
    expect(counts).toMatchObject({ total: 3, outside: 0 });
    expect(counts.byCategory).toMatchObject({ "gap at structure": 1, unsupported: 1, "open end": 1, "blocked door": 0 });
    const questions = ofKind(result.model, "question");
    expect(questions).toHaveLength(1);
    expect(JSON.stringify(questions[0])).toContain("gap at structure");
  }, 120_000);

  it("constructability-tuning demonstrates unsupported-run and ceiling-no-structure-above and tunes them via checks.configureRules", async () => {
    const result = await run("constructability-tuning");
    const before = result.report?.find((r) => r.label === "Before tuning")?.value as { rule: string; severity: string }[];
    const afterTuning = result.report?.find((r) => r.label === "After project tuning")?.value as { rule: string; severity: string; severityFrom?: string; setBy?: string[] }[];
    const afterSupport = result.report?.find((r) => r.label === "After declaring run support")?.value as { total: number; supportedRun: string | null };
    expect(before.map((f) => f.rule).sort()).toEqual(["ceiling-no-structure-above", "unsupported-run"]);
    expect(afterTuning).toMatchObject([{ rule: "unsupported-run", severity: "error", severityFrom: "warning", setBy: ["project"] }]);
    expect(afterSupport.total).toBe(0);
    expect(afterSupport.supportedRun).toBeTruthy();
  }, 120_000);

  // G-955 sends a person here: the same review, on Showcase Level 1, changing nothing.
  it("constructability-review with showcase reads Level 1 and changes nothing", async () => {
    const start = freshShowcase("showcase-demo");
    const run = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["constructability-review"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true } });
    expect(run.preview?.status).toBe("reported");
    expect(run.model.revision).toBe(start.revision);
    const report = run.preview?.report as { label: string; value: unknown }[];
    const counts = report.find((r) => r.label === "Constructability: counts")?.value as { byCategory: Record<string, number>; byLevel: [string, number][] };
    expect(counts.byCategory["gap at structure"]).toBeGreaterThanOrEqual(3);
    expect(counts.byLevel.map(([level]) => level)).toEqual(["Level 1"]);
  }, 120_000);

  it("phase-only-fill distinguishes a declared absence from a missing neutral on Showcase", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["phase-only-fill"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.model.elements["etype:feeder:WH30"]).toMatchObject({ entry: { conductors: { neutralCount: 0 } } });
    expect(result.model.elements["etype:feeder:F125"]).toMatchObject({ entry: { conductors: { neutralCount: 0 } } });
    expect(result.report?.[0]?.value).toMatchObject({
      phaseOnly: ["ckt-hp-wh"], conductors: 4, areaIn2: expect.closeTo(0.0844, 8), fill: "within_limit",
      adjustment: { status: "screen", currentCarrying: 3, factor: 1 },
    });
  }, 120_000);

  it("raceway-cost agrees with E-104 after the electrical code is recorded", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["raceway-cost"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report?.[0]?.value).toMatchObject({ winner: "split", edition: "2023" });
    expect(result.report?.[1]?.value).toMatchObject([
      { id: "bundled", total: null },
      { id: "upsized", total: { minor: 4390, currency: "USD" } },
      { id: "split", total: { minor: 3764, currency: "USD" } },
    ]);
    expect(JSON.stringify(result.model.elements["note-hp1-contact"])).toContain("split wins");
  }, 120_000);

  it("service-runs distinguishes an assigned span from an unassigned feeder without claiming coverage", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["service-runs"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.model.elements["hp1-raceway-s1"]).toMatchObject({ kind: "run_segment", size: { shape: "conduit", conduitType: "emt", tradeSizeMm: 63.5 } });
    expect(result.report).toEqual([{ label: "Assigned spans only", value: { hp1: ["hp1-raceway-s1"], transformer: [] } }]);
  }, 120_000);

  it("slab-net-area totals floor area net of the stairwell and the shaft cut later", async () => {
    const result = await run("slab-net-area");
    expect(result.report).toMatchObject([{ label: "Floor area less holes", value: { grossSf: 3000, holesSf: 224, netSf: 2776 } }]);
    const slabs = ofKind(result.model, "slab");
    expect(slabs.map((s) => field<{ holes?: unknown[] }>(s, "placement")?.holes?.length ?? 0).sort()).toEqual([0, 2]);
  }, 120_000);

  it("slab-edge-thickening turns down convex, reflex and tapered edges and measures the slab and its edges once", async () => {
    const result = await run("slab-edge-thickening");
    // Worked by hand: ts1 is 54 SF x 2 ft (mitred at both ends); ts2 is (24 + 14) x 10 in. + a triangle at its free end, x 20 in.; ts3 tapers 12 to 6 in.
    // over 29.5 / 22.22 / 14.88 SF (underside, middle, bottom) x 2 ft by the prismatoid rule.
    expect(result.report).toMatchObject([{ label: "Turned-down edges", value: {
      slabCf: 432,
      edgesCf: 205.77,
      totalCf: 637.77,
      edges: [
        { id: "ts1", profile: "rectangular", state: "bound", drawnEdges: [0, 1], cf: 108 },
        { id: "ts2", profile: "rectangular", state: "bound", drawnEdges: [2, 3], cf: 53.36 },
        { id: "ts3", profile: "tapered", state: "bound", drawnEdges: [5], cf: 44.42 },
      ],
    } }]);
    const slab = ofKind(result.model, "slab")[0]!;
    expect(slab).toMatchObject({ thickness: 152.4, edgeThickenings: [{ id: "ts1" }, { id: "ts2" }, { id: "ts3" }] });
    // The takeoff reads the same concrete: the slab's own plus the edges, with the edges' alone beside it.
    const q = measureElement(result.model.elements, slab)!.values;
    expect(q["qto.volume"]! - q["qto.volume_edge_thickening"]!).toBeCloseTo(432 * 0.0283168466, 4);
    expect(q["qto.volume"]).toBeCloseTo(637.77 * 0.0283168466, 2);
  }, 120_000);

  it("wall-cuts recesses a wall for a cabinet and to its end, and is refused over the door and over that recess", async () => {
    const result = await run("wall-cuts");
    expect(result.report).toMatchObject([{ label: "Wall recesses", value: {
      // 20 x 10 ft less a 3 x 7 ft door, 8 in. thick; then less 2 x 2.5 ft x 5 1/2 in.; then less 4 x 7 ft x 2 in.
      before: { wallCuFt: 119.33 },
      withCabinet: { wallCuFt: 117.04 },
      withBoth: { wallCuFt: 112.37 },
      recesses: [{ id: "cabinet", runsToEnd: false, cut: true }, { id: "shelves", runsToEnd: true, cut: true }],
      problems: [],
      refused: [expect.stringMatching(/Recess over-door in Wall .* and door D1 would overlap/), expect.stringMatching(/Recess over-cabinet in Wall .* and recess cabinet would overlap on the same face/)],
    } }]);
    expect(ofKind(result.model, "wall")[0]).toMatchObject({ cuts: [{ id: "cabinet" }, { id: "shelves" }] });
  }, 120_000);

  it("wall-head-sleeve sleeves a pipe at a wall's top and joins two holes, only when told to (#286)", async () => {
    const result = await run("wall-head-sleeve");
    expect(result.report).toMatchObject([{ label: "Holes at a wall's head and into each other", value: {
      before: ["clash-hard"], sleeved: { pipe: ["penetration"], cutSqFt: 0.1 },
      // Half a 6 in. circle, a 16 x 12 in. hole and three quarters of another circle.
      cutSqFt: 1.58,
      refused: [expect.stringMatching(/above the top of/), expect.stringMatching(/would overlap opening L-1/), expect.stringMatching(/wholly inside opening L-1/)],
    } }]);
  }, 120_000);

  it("door-in-recess runs a recess and a hole the full width of a wall and leaves its door alone (#287)", async () => {
    const result = await run("door-in-recess");
    const door = { wall: true, alongMm: 2438.4, widthMm: 914.4, heightMm: 2133.6 };
    expect(result.report).toMatchObject([{ label: "A door in a full-width recess", value: {
      // 200 - 21 sq ft x 8 in.; then less (160 - 21) sq ft x 2 in.; then less 20 sq ft x 8 in.
      before: { wallCuFt: 119.33, door }, withRecess: { wallCuFt: 96.17, door }, withHole: { wallCuFt: 82.83, door },
      problems: [],
      refused: [expect.stringMatching(/Recess half in Wall .* and door D1 would overlap/), expect.stringMatching(/would cut away the wall that holds door D1\. To keep both, cut a recess/)],
    } }]);
  }, 120_000);

  it("a script that leaves out a saved wall's doors is told what to read, and a recess can be removed", async () => {
    const source = (reads: string, body: string) => `import { building, defineScript, units } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { kinds: ${reads} }, parameters: {}, run(ctx) { const wall = ctx.model.ofKind("wall")[0]!.id; ${body} } });`;
    const saved = (await run("wall-cuts")).model;
    const unread = await runScriptThroughCoreTools(saved, source('["wall"]', "building.wallRecesses(ctx, wall);"), { repoRoot: REPO_ROOT, apply: false });
    expect(JSON.stringify(unread.preview)).toContain('Include \\"opening\\", \\"element_type\\" in reads.kinds');
    // Damaged numbers in one don't keep the other from being read.
    const cut = ofKind(saved, "wall")[0]!;
    const damaged = { ...saved, elements: { ...saved.elements, [cut.id]: { ...cut, cuts: (field<readonly { id: string }[]>(cut, "cuts") ?? []).map((c) => (c.id === "cabinet" ? { ...c, depthMm: null } : c)) } as unknown as typeof cut } };
    const readable = await runScriptThroughCoreTools(damaged, source('["wall", "opening", "element_type"]', 'const read = building.wallRecesses(ctx, wall); ctx.report("read", { ids: read.recesses.map((r) => r.id), problems: read.problems });'), { repoRoot: REPO_ROOT, apply: false });
    expect(readable.preview?.report).toMatchObject([{ value: { ids: ["shelves"], problems: ["Recess cabinet isn't cut, because it can't be read"] } }]);
    const cleared = await runScriptThroughCoreTools(saved, source('["wall", "opening", "element_type"]', 'building.removeWallRecess(ctx, wall, "cabinet");'), { repoRoot: REPO_ROOT, apply: true });
    expect(ofKind(cleared.model, "wall")[0]).toMatchObject({ cuts: [{ id: "shelves" }] });
  }, 120_000);

  it("closed-railing-deck runs one closed railing round the deck and one round its light well", async () => {
    const result = await run("closed-railing-deck");
    expect(result.report).toMatchObject([{ label: "Deck railings", value: {
      fence: { corners: 4, closed: true, lengthFt: 92 }, guard: { corners: 4, closed: true, lengthFt: 32 }, deckNetSf: 444,
    } }]);
    expect(ofKind(result.model, "architecture.railing")).toHaveLength(2);
  }, 120_000);

  it("curved-balcony-railing runs one guard along a 49-point curve and one rail round a 40-corner basin, each sent as plan geometry", async () => {
    const result = await run("curved-balcony-railing");
    expect(result.report).toMatchObject([{ label: "Curved railings", value: {
      guard: { points: 49, closed: false, lengthFt: 31.41 }, rail: { points: 40, closed: true, lengthFt: 18.83 },
    } }]);
    const railings = ofKind(result.model, "architecture.railing");
    expect(railings).toHaveLength(2);
    // Neither path travels as text in a value (which holds at most 400 characters).
    for (const r of railings) expect(field<Record<string, unknown>>(r, "values")?.["architecture.railing_path"]).toBeUndefined();
  }, 120_000);

  it("column-cap-torus sweeps a 96-corner torus and a 128-corner astragal round a pier, each section sent whole as one long value", async () => {
    const result = await run("column-cap-torus");
    expect(result.report).toMatchObject([{ label: "Pier mouldings", value: {
      torus: { corners: 96, sectionIn: [6, 6], lengthFt: 5.33 }, astragal: { corners: 128, sectionIn: [3, 3], lengthFt: 5.33 },
    } }]);
    const sweeps = ofKind(result.model, "architecture.sweep");
    expect(sweeps.map((s) => field<unknown[]>(s, "sectionOutline")?.length).sort()).toEqual([128, 96]);
    // Neither section is kept as text: as text each is longer than the 400 characters an undeclared value holds.
    for (const s of sweeps) expect(field<Record<string, unknown>>(s, "values")?.["architecture.sweep_section"]).toBeUndefined();
  }, 120_000);

  it("hss-tube-members draws tubes hollow and reads their net volume: 828 in3 for the tube beam against 4,608 for the bar, 1,012.5 for the column", async () => {
    const result = await run("hss-tube-members");
    expect(result.report).toMatchObject([{ label: "Tube volumes", value: {
      beams: [{ mark: "S-B1", cubicInches: 4608 }, { mark: "T-B1", cubicInches: 828 }], columns: [{ mark: "T-C1", cubicInches: 1012.5 }],
    } }]);
    const marked = (kind: string) => ofKind(result.model, kind);
    const holes = marked("beam").map((e) => field<unknown[]>(e, "sectionHole")?.length ?? 0).sort();
    expect(holes).toEqual([0, 4]);
    expect(marked("column").map((e) => field<unknown[]>(e, "sectionHole")?.length)).toEqual([4]);
  }, 120_000);

  it("indirect-waste-review distinguishes listed, missing and supplied outlet diameters", async () => {
    const result = await run("indirect-waste-review");
    expect(result.report).toMatchObject([
      { label: "Centred", value: { status: "measured", diameterSource: "catalog" } },
      { label: "Misses FS-2", value: { status: "review", reasons: ["outside_opening"] } },
      { label: "No receptor", value: { status: "unverified" } },
      { label: "Condensate", value: { status: "unverified", gap: { kind: "length", value: expect.closeTo(0.1524, 8) } } },
      { label: "Condensate with measured OD", value: {
        status: "measured", diameterSource: "supplied",
        outsideDiameter: { kind: "length", value: expect.closeTo(0.0334, 8) },
        edgeMargin: { kind: "length", value: expect.closeTo(0.1103, 8) },
        gap: { kind: "length", value: expect.closeTo(0.1524, 8) },
      } },
    ]);
  }, 120_000);

  it("zone-air-balance reads the RTU-1 Level 1 zone on M-301 without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["zone-air-balance"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ label: "Zone air balance", value: {
      ok: true, run: { detail: { zones: [{ zoneId: "zone-thermal-rtu1" }], building: null, heat: [] } },
    } }]);
  }, 120_000);

  it("load-calculation-report puts the same numbers on its sheet as in its report, with what to confirm", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["load-calculation-report"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const value = (label: string) => (result.report as readonly { label: string; value: unknown }[]).find((r) => r.label === label)?.value;
    const building = value("Building") as { rooms: number; heatingBtuh: number };
    const units = value("Units at their own peak hour") as { unit: string; note: string }[];
    expect(units.map((u) => u.unit)).toContain("RTU-1");
    for (const unit of units) expect(unit.note).not.toBe("");
    expect((value("Confirm before use") as unknown[]).length).toBeGreaterThan(0);
    const blocks = Object.values(result.model.elements).flatMap((e) => (e.kind === "drawing_item" && e.block?.table?.kind === "mech.load_report_table" && !e.id.startsWith("blk-m310") ? [e.block.table] : []));
    expect(blocks.map((t) => t.section).sort()).toEqual(["assumptions", "rooms", "summary"]);
    const summary = renderLoadReportTable(result.model, { section: "summary" }).text;
    expect(summary).toContain(`Rooms | ${building.rooms} |`);
    expect(summary).toContain(`Heating | ${building.heatingBtuh.toLocaleString("en-US")} | Btu/h`);
  }, 120_000);

  it("plenum-return-coil-load gives a unit its coil load once the return is open to the plenum", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["plenum-return-coil-load"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [placed, open] = result.report as readonly { label: string; value: Record<string, unknown> }[];
    expect(placed?.value).toEqual({ stillNeeded: "Connect the return duct, or mark the return port as open if it takes air from the rooms or the ceiling plenum." });
    const { roomsBtuh, outdoorAirBtuh, fanHeatBtuh, coilLoadBtuh } = open?.value as Record<string, number>;
    expect(open?.value).toMatchObject({ returnAirCfm: 1600, reliefAirCfm: 0, recirculatedCfm: 1600, openReturn: true });
    const [, , direct, mixed] = result.report as readonly { value: Record<string, number> }[];
    expect(direct?.value.inletC).toBe(24);
    expect(mixed?.value.inletC).toBeLessThan(24);
    expect(direct?.value.residualW).toBeLessThan(direct!.value.roomW!);
    expect(mixed?.value.residualW).toBe(mixed?.value.roomW);
    expect(direct?.value.netW).toBeCloseTo(mixed!.value.netW!, 5);
    // Sheet M-311 prints this room and unit. By hand: 2,400 ft² at 5 per 1,000 ft² is 12 people. A person gives off 120 W,
    // not the earlier 73 + 59 = 132 W, so 144 W = 491 Btu/h less than the earlier 56,957.
    expect(Math.abs((coilLoadBtuh ?? 0) - 56_466)).toBeLessThanOrEqual(5);
    expect(Math.min(roomsBtuh ?? 0, outdoorAirBtuh ?? 0, fanHeatBtuh ?? 0)).toBeGreaterThan(0);
    expect(Math.abs((coilLoadBtuh ?? 0) - (roomsBtuh ?? 0) - (outdoorAirBtuh ?? 0) - (fanHeatBtuh ?? 0))).toBeLessThanOrEqual(2);
  }, 120_000);

  it("unit-components-once gives one air handler its coil load and its drawing set from one component list", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["unit-components-once"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [load, set, open] = result.report as readonly { label: string; value: unknown }[];
    expect(load?.value).toMatchObject({ supplyCfm: 2000, outdoorAirCfm: 400, returnAirCfm: 1700, reliefAirCfm: 100, recirculatedCfm: 1600 });
    // The room, airflow and mixed air of sheet M-311, so the same coil load as plenum-return-coil-load, worked there. Relief leaves before the air mixes.
    expect(Math.abs((load?.value as { coilLoadBtuh: number }).coilLoadBtuh - 56_466)).toBeLessThanOrEqual(5);
    expect((set?.value as { number: string }[]).map((s) => s.number)).toEqual(["BA-301", "BA-302", "BA-303", "BA-304", "BA-305"]);
    expect(open?.value).toEqual(expect.arrayContaining(["Connect exactly one DDC to the unit controls port."]));
  }, 120_000);

  it("room-airflow sizes the M-301 rooms from their own loads at two supply air temperatures without saving", async () => {
    const start = freshShowcase();
    const result = await runExample(KIT_EXAMPLE_SOURCES["room-airflow"] ?? "", { repoRoot: REPO_ROOT, start });
    const [rooms, system, unit] = result.report as readonly { label: string; value: unknown }[];
    const rows = rooms?.value as { room: string; sensibleWithRawOutdoorAirBtuh: number; roomSensibleBtuh: number; outdoorAirCfm: number; setBy: string; cfmAssumed: number; cfmSelected: number }[];
    expect(rows).toHaveLength(7);
    const conference = rows.find((r) => r.room === "201 CONFERENCE");
    if (!conference) throw new Error("no 201 Conference");
    expect(conference.setBy).toBe("cooling");
    // The room load excludes the raw outdoor air allowance, and 60 °F supply air needs a third more air than 55 °F.
    expect(conference.roomSensibleBtuh).toBeLessThan(conference.sensibleWithRawOutdoorAirBtuh);
    expect(conference.cfmAssumed).toBeCloseTo(conference.roomSensibleBtuh / (1.05 * 20), -1);
    expect(conference.cfmSelected / conference.cfmAssumed).toBeCloseTo(4 / 3, 1);
    // The saved loads of M-301 are the same calculation.
    const saved = Object.values(start.elements).find((e) => e.id === "lp-thermal-sp-201");
    expect(saved?.kind === "load_point" ? Math.round(saved.values.cfm ?? 0) : null).toBe(conference.cfmAssumed);
    expect(system?.label).toMatch(/one zone per ventilated room/);
    const { assumed, selected } = system?.value as Record<"assumed" | "selected", { supplyCfm: number; ev: number; outdoorAirIntakeCfm: number }>;
    expect(selected.supplyCfm).toBeGreaterThan(assumed.supplyCfm);
    expect(assumed.ev).toBeGreaterThan(0.5);
    // The return connector alone does not establish an outdoor air path through the coil.
    expect(unit?.label).toBe("RTU-1 equipment check incomplete");
    expect(unit?.value).toMatchObject({ reason: expect.stringMatching(/outdoor air/i), roomPeak: { conditionId: expect.any(String), hour: expect.any(Number) } });
    const peak = (unit?.value as { roomPeak: { totalBtuh: number; sensibleBtuh: number; latentBtuh: number } }).roomPeak;
    expect(peak.totalBtuh).toBeGreaterThan(0);
    expect(peak.totalBtuh).toBeCloseTo(peak.sensibleBtuh + peak.latentBtuh, -1);
    expect(unit?.value).not.toHaveProperty("ratedBtuh");
    expect(unit?.value).not.toHaveProperty("totalBtuh");
    expect(result.model.elements).toEqual(start.elements);
  }, 120_000);

  it("room-occupancy-basis reads the table count beside each design count and uses the stored Ez and D", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["room-occupancy-basis"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [counts, plain, stored] = result.report as readonly { label: string; value: unknown }[];
    // Office 1,000 ft² × 5 / 1,000 = 5; classroom 900 × 35 / 1,000 = 31.5 → 32; gym 5,000 × 7 / 1,000 = 35.
    expect(counts?.value).toMatchObject([
      { room: "T101 OFFICE", per1000Ft2: 5, table: 5, design: 5, relation: "table", needsApproval: false },
      { room: "T102 CLASSROOM", per1000Ft2: 35, table: 32, design: 36, relation: "above", needsApproval: false },
      { room: "T103 GYM", per1000Ft2: 7, table: 35, design: 12, relation: "below", needsApproval: true, statement: expect.stringMatching(/^12 people entered, 23 fewer than the table's 35\. Owner's count: Classes are limited to 12 people\..*Approval requested from Building official, not granted yet \(IMC 2021 403\.3\.1\.1, Exception/) },
    ]);
    // Vou = Σ Rp·Pz + Σ Ra·Az = (25 + 360 + 240) + (60 + 108 + 900) = 1,693 cfm, then 0.8 × 625 + 1,068 = 1,568 cfm.
    expect(plain?.value).toMatchObject({ vouCfm: 1693, diversity: null, supplyCases: null });
    expect(stored?.value).toMatchObject({ vouCfm: 1568, diversity: { value: 0.8, stored: 0.8, used: true }, supplyCases: { governing: "heating" }, warnings: [expect.stringMatching(/^This outdoor air counts fewer people than the table in T103 GYM\./), expect.stringMatching(/^The same absent people may be credited twice: D = 0\.8/)] });
    expect(result.model.elements["sp-occ-gym"]).toMatchObject({ occupants: 12, occupantsBasis: { source: "owner_count", approval: { status: "requested" } } });
  }, 120_000);

  it("school-ventilation draws the M-306 school rooms clear of the Showcase and brings the art room within its recirculation limit", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["school-ventilation"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    const [uses, asDrawn, raised, oneAirflow, withHeating, balance] = result.report as readonly { label: string; value: unknown }[];
    expect(uses).toMatchObject({ label: "Education space uses" });
    expect(uses?.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: "classroom_5_8", peoplePer1000Ft2: 25, outdoorAirCfmPerPerson: 10, outdoorAirCfmPerFt2: 0.12, exhaustCfmPerFt2: null, recirculationLimit: null }),
      expect.objectContaining({ id: "art_classroom", peoplePer1000Ft2: 20, outdoorAirCfmPerFt2: 0.18, exhaustCfmPerFt2: 0.7, recirculationLimit: 0.1, cite: "IMC 2021 Table 403.3.1.1 (Education: Art classroom) (not verified)" }),
      expect.objectContaining({ id: "science_laboratory", exhaustCfmPerFt2: 1, recirculationLimit: 0.1 }),
    ]));
    expect(asDrawn).toMatchObject({ label: "Recirculation as drawn", value: { status: "over", groups: [{ suppliedCfm: 1500, exhaustCfm: 700, returnedCfm: 800, within: false }] } });
    expect((asDrawn?.value as { warnings: string[] }).warnings.join(" ")).toContain("up to 10.8% of its supply air can be air recirculated from S102 ART ROOM; the limit is 10%");
    expect(raised).toMatchObject({ label: "Recirculation with the fan raised", value: { status: "within", groups: [{ exhaustCfm: 900, returnedCfm: 600, within: true }], warnings: [] } });
    // 2,500 cfm covers the gym's need with cool supply air only. A heating airflow of its own settles the other.
    expect(oneAirflow?.value).toMatchObject({ verdict: "unknown", heating: null });
    expect(withHeating?.value).toMatchObject({ verdict: "meets", heating: { outdoorAirCfm: 3000, comparison: "meets" } });
    expect(balance).toMatchObject({ label: "Art room air balance", value: { zones: [{ zoneId: "zone-m306-art" }] } });
    expect(result.model.elements["m306-ef-s1"]).toMatchObject({ values: { exhaust_cfm: 900 } });
    expect(result.model.elements["sp-m306-art"]).toMatchObject({ kind: "space", number: "S102", use: { useId: "art_classroom" } });
    expect(result.model.elements["sp-m306-gym"]).toMatchObject({ kind: "space", number: "S103", use: { useId: "gym_play_area" } });
    // Beside the campus, not on it: every point of the art room lies far east of the Showcase.
    const art = result.model.elements["sp-m306-art"] as unknown as { bounds: { outline: readonly { x: number; y: number }[] } };
    expect(Math.min(...art.bounds.outline.map((p) => p.x))).toBeGreaterThan(500_000);
  }, 120_000);

  it("tag-audit finds a scheduled door on no placed plan, a printed tag with no row and a repeated mark", async () => {
    const result = await run("tag-audit");
    const audit = result.report?.[0]?.value as { counts: Record<string, number>; duplicateMarks: { mark: string; elementIds: string[] }[]; taggedNotScheduled: { mark: string }[] };
    expect(audit.counts).toEqual({ rows: 3, tagged: 2, scheduledNotTagged: 1, markedByPlanOnly: 0, taggedNotScheduled: 1, duplicateMarks: 1, noMark: 0 });
    expect(audit.duplicateMarks.map((d) => [d.mark, d.elementIds.length])).toEqual([["TA-2", 2]]);
    expect(audit.taggedNotScheduled.map((t) => t.mark)).toEqual(["TA-9"]);
    // Report only: the model gains the sample, nothing more.
    expect(ofKind(result.model, "drawing_item")).toHaveLength(3);
  });

  it("schedule-review tells a stored rating the schedule doesn't print from a door with none", async () => {
    const result = await run("schedule-review");
    const review = result.report?.[0]?.value as { counts: Record<string, number>; schedules: { rows: number; agree: number }[]; findings: { kind: string; stored: string }[] };
    expect(review.counts).toEqual({ not_printed: 1, differs_from_type: 0, not_stored: 1, empty_column: 0 });
    expect(review.findings.map((f) => [f.kind, f.stored])).toEqual([["not_printed", "90 min"], ["not_stored", ""]]);
    expect(review.schedules).toMatchObject([{ rows: 3, agree: 7 }]);
  });

  it("clearance-evidence says why each soft clash was reported: the round pair's least gap, the rectangular pair's exact gap", async () => {
    const result = await run("clearance-evidence");
    const byLabel = new Map((result.report ?? []).map((r) => [r.label, r.value]));
    expect(byLabel.get("Soft clash check")).toHaveLength(2);
    type Body = { read: string; facet?: { value: number } };
    type Evidence = { status: string; first: Body; second: Body; clearance: { value: number }; gap: { value: number }; least: { value: number } };
    const round = byLabel.get("Why: round return and supply") as Evidence;
    const rect = byLabel.get("Why: rectangular return and supply") as Evidence;
    expect(round).toMatchObject({ status: "measured", first: { read: "sampled" }, second: { read: "exact" } });
    expect(round.gap.value).toBeGreaterThan(round.clearance.value);
    expect(round.least.value).toBeLessThan(round.clearance.value);
    expect(rect).toMatchObject({ status: "measured", first: { read: "exact" }, second: { read: "exact" } });
    expect(rect.least.value).toBe(rect.gap.value);
    expect(rect.gap.value).toBeCloseTo(0.022, 4);
  });

  it("set-proof reports the callouts that print an unresolved head and reads the issued index against the sheets", async () => {
    const result = await run("set-proof");
    const { proof, index } = result.report?.[0]?.value as { proof: { counts: Record<string, number>; sheets: { sheetNumber: string }[]; findings: { kind: string; message: string }[] }; index: { counts: Record<string, number> } };
    expect(proof.sheets.map((s) => s.sheetNumber)).toEqual(["A-958", "A-959"]);
    expect(proof.counts.callout_unresolved).toBe(2);
    expect(proof.findings.map((f) => f.message.match(/prints "([^"]+)"/)?.[1])).toEqual(["SAMPLE STAIR PLAN (NOT ON A SHEET)", "VIEW REMOVED"]);
    expect(index.counts).toEqual({ not_in_set: 1, not_in_index: 0, title_differs: 1, revision_differs: 1, number_format: 1 });
    // Reports only: the model gains the sample, nothing more.
    expect(ofKind(result.model, "drawing_item")).toHaveLength(3);
  });

  it("indoor-air-quality passes with a tested cleaner and not with an untested one, saves the design and prints both", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["indoor-air-quality"] ?? "", { repoRoot: REPO_ROOT, start: "empty" });
    const [tested, untested, notes] = result.report as readonly { label: string; value: Record<string, unknown> }[];
    expect(tested?.value).toMatchObject({ equivalence: "Passes the test with these inputs", iaqProcedure: "Passes the test with these inputs", leastOutdoorAir: "Least outdoor air that passes: 192 cfm, set by Formaldehyde in Classroom Q101." });
    expect(untested?.value.equivalence).toMatch(/^Does not pass: Acetaldehyde rises from 4\.21 to 6\.65 µg\/m³/);
    expect((untested?.value.issues as string[]).join(" ")).toMatch(/Ionizer claims to remove .* but gives no test, so it gets no credit for them\./);
    expect((notes?.value as unknown as string[])[0]).toMatch(/^The code official has to accept/);
    expect(Object.values(result.model.elements).find((el) => el.kind === "service_catalog")).toMatchObject({ entry: { type: "iaq_design", name: "RTU-Q1" } });
    expect(Object.values(result.model.elements).filter((el) => el.kind === "sheet")).toHaveLength(3);
  }, 120_000);

  it("library-use-loads matches a code table's uses by row name and links the one nothing matched", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["library-use-loads"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [before, after] = result.report as readonly { label: string; value: unknown }[];
    const matched = [
      { room: "U101", follows: "Gym, stadium and arena play areas (name)", wattsPerPerson: 369 },
      { room: "U102", follows: "Office space (name)", lightsFrom: "space_use", equipmentFrom: "space_use" },
    ];
    expect(before?.value).toMatchObject([...matched, { room: "U103", follows: null, problem: `The use "Seminar room" doesn't match a built-in use.`, lightsFrom: "ashrae_default" }]);
    expect(after?.value).toMatchObject([...matched, { room: "U103", follows: "Classrooms (age 9 and over) (link)", problem: null, lightsWPerFt2: 0.71, equipmentWPerFt2: 0.6, lightsFrom: "space_use" }]);
    // Run again on the result, it finds the linked rooms and draws nothing.
    const again = await runExample(KIT_EXAMPLE_SOURCES["library-use-loads"] ?? "", { repoRoot: REPO_ROOT, start: result.model });
    expect(Object.values(again.model.elements).filter((el) => el.kind === "space")).toHaveLength(Object.values(result.model.elements).filter((el) => el.kind === "space").length);
    expect((again.report as readonly { value: unknown }[])[1]?.value).toMatchObject([...matched, { room: "U103", follows: "Classrooms (age 9 and over) (link)" }]);
  }, 120_000);

  it("issued-again-exercise adds G-034's reissue row once and leaves the first row", async () => {
    const source = KIT_EXAMPLE_SOURCES["issued-again-exercise"] ?? "";
    const result = await runExample(source, { repoRoot: REPO_ROOT, start: freshShowcase() });
    const report = Object.fromEntries((result.report as readonly { label: string; value: unknown }[]).map(({ label, value }) => [label, value]));
    expect(report["Sheet"]).toMatchObject({ number: "G-034" });
    expect(report["Revisions before"]).toEqual([{ number: "1", date: "2026-11-23", description: "Issued for coordination" }]);
    expect(report["Reissue row"]).toEqual({ number: "2", date: "2026-11-30", description: "Reissued for coordination" });
    expect(result.steps).toBe(2); // Sheet properties and the public determination.
    const sheet = Object.values(result.model.elements).find((el) => el.kind === "sheet" && el.number === "G-034");
    expect((sheet as { props?: { revisions?: unknown } } | undefined)?.props?.revisions).toEqual([
      { number: "1", date: "2026-11-23", description: "Issued for coordination" },
      { number: "2", date: "2026-11-30", description: "Reissued for coordination" },
    ]);
    const again = await runExample(source, { repoRoot: REPO_ROOT, start: result.model });
    expect(again.steps).toBe(0);
    expect((again.report as readonly { label: string; value: unknown }[]).at(-1)?.value).toContain("Already on the sheet");
    const blank = await runExample(source, { repoRoot: REPO_ROOT });
    expect(blank).toMatchObject({ steps: 0, report: [{ label: "Open Showcase" }] });
  }, 120_000);

  it("check-door-travel finds the Showcase stop without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-door-travel"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ label: "HD-1 swing", value: {
      kind: "contact-bracket", obstacleId: "showcase-hinge-stop",
    } }]);
  }, 120_000);

  it("work-door-hardware opens the door with either lever, and only from inside once it is bolted", async () => {
    const source = KIT_EXAMPLE_SOURCES["work-door-hardware"] ?? "";
    const result = await runExample(source, { repoRoot: REPO_ROOT, start: freshShowcase() });
    const shut = { leafOpenDeg: 0 }, open = { latchDrawnMm: 19, boltDrawnMm: 25, leafOpenDeg: 90 };
    expect(Object.fromEntries((result.report as readonly { label: string; value: unknown }[]).map(({ label, value }) => [label, value]))).toEqual({
      "Inside lever, latched": open, "Inside lever, bolted": open,
      "Outside lever, latched": open, "Outside lever, bolted": { ...shut, latchDrawnMm: 19, boltDrawnMm: 0 },
      "Thumbturn, latched": { ...shut, latchDrawnMm: 0, boltDrawnMm: 0 }, "Thumbturn, bolted": { ...shut, latchDrawnMm: 0, boltDrawnMm: 25 },
      "Key, latched": { ...shut, latchDrawnMm: 0, boltDrawnMm: 0 }, "Key, bolted": { ...shut, latchDrawnMm: 0, boltDrawnMm: 25 },
    });
    expect(result.steps).toBe(0);
    const blank = await runExample(source, { repoRoot: REPO_ROOT });
    expect(blank).toMatchObject({ steps: 0, report: [{ label: "Open Showcase" }] });
    // Renamed all through the type, so the door still works: the example says what it can't find, and never that an open door is shut.
    const renamed = Object.fromEntries(Object.entries(result.model.elements).map(([id, el]) => [id, id === "showcase-hardware-door-type" ? JSON.parse(JSON.stringify(el).replaceAll("leaf_turn", "leaf_angle")) as typeof el : el]));
    await expect(runExample(source, { repoRoot: REPO_ROOT, start: { ...result.model, elements: renamed } })).rejects.toThrow(/no number called leaf_turn/);
  }, 120_000);

  it("work-big-machines reads both ends of every control on G-454 and works three machines without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["work-big-machines"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    // By hand: 2 x (1,260 + 6,300 - 1,259); 420 + 6,000 sin 70; 1,180 + 10,000 cos 10 and cos 75; 5,600 + 10,000 sin 10 and sin 75. The hook stops 2,700 under the first of those: 4,636.5.
    expect(result.report).toEqual([
      { label: "HANGAR DOOR-1", value: { open: [{ open: 0, clearWayMm: 2 }, { open: 6300, clearWayMm: 12_602 }] } },
      { label: "BRIDGE-1", value: { raise: [{ raise: 0, leafEndUpMm: 420, weightDownMm: 0 }, { raise: 70, leafEndUpMm: 6058.2, weightDownMm: 6828.5 }] } },
      { label: "GANTRY-1", value: {
        travel: [{ travel: -4000, loadAlongRailsMm: -4000 }, { travel: 4000, loadAlongRailsMm: 4000 }],
        trolley: [{ trolley: -4300, loadAlongGirdersMm: -4300 }, { trolley: 4300, loadAlongGirdersMm: 4300 }],
        raise: [{ raise: 0, loadUpMm: 0 }, { raise: 3600, loadUpMm: 3600 }],
      } },
      { label: "JIB CRANE-1", value: {
        luff: [{ luff: 10, hookReachMm: 11_028.1, headUpMm: 7336.5 }, { luff: 75, hookReachMm: 3768.2, headUpMm: 15_259.3 }],
        slew: [{ slew: -180, turnedDeg: -180 }, { slew: 180, turnedDeg: 180 }],
        hook: [{ hook: 500, hookUpMmAtLuff10: 500, hookUpMmAtLuff75: 500 }, { hook: 10_000, hookUpMmAtLuff10: 4636.5, hookUpMmAtLuff75: 10_000 }],
      } },
      { label: "Worked HANGAR DOOR-1", value: { went: ["Open", "Shut"], stopped: 0 } },
      { label: "Worked BRIDGE-1", value: { went: ["Up", "Down"], stopped: 0 } },
      { label: "Worked GANTRY-1", value: { went: ["Far end", "Near end", "Middle", "Middle", "Other end", "Cab end", "Up", "Down", "Halfway"], stopped: 0 } },
    ]);
  }, 120_000);

  it("check-steer-slew tells the four declared cases apart without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-steer-slew"] ?? "", { repoRoot: REPO_ROOT });
    expect(result.steps).toBe(0);
    expect(result.report?.map((row) => row.value)).toEqual(["clear", "blocked", "not proven", "clear"]);
  }, 120_000);

  it("check-held-track distinguishes the two declared cases without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-held-track"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ value: "met" }, { value: "short" }]);
  }, 120_000);

  it("check-loaded-handover distinguishes the two declared cases without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-loaded-handover"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ value: "met" }, { value: "short" }]);
  }, 120_000);

  it("check-trailer-hitch tells the three declared paths apart without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-trailer-hitch"] ?? "", { repoRoot: REPO_ROOT });
    expect(result.steps).toBe(0);
    expect(result.report?.map((row) => row.value)).toEqual(["within_declared_limit", "outside_declared_limit", "not_proven"]);
  }, 120_000);

  it("check-driven-arm independently replays the G-451 stick at the peg without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-driven-arm"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ value: { verdict: "blocked", body: "stick-tip", obstacle: "PEG-A" } }]);
  }, 120_000);

  it("check-joint-path finds the stick striking the peg between clear poses on G-451 without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-joint-path"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ value: { state: "blocked", link: "stick", meets: "PEG-A" } }]);
    const hit = result.report?.[0]?.value;
    if (!hit || typeof hit !== "object" || !("atS" in hit) || typeof hit.atS !== "number") throw Error("Missing contact position.");
    // Equal and opposite turns keep the 240 mm stick pointing east. Its tip
    // must reach beyond the peg's near face and the two 40 mm widths must overlap.
    expect(hit.atS).toBeGreaterThan(0);
    expect(hit.atS).toBeLessThan(1);
    const angle = hit.atS * Math.PI / 2;
    expect(480 * Math.cos(angle) + 240).toBeGreaterThan(569 - 20);
    expect(Math.abs(480 * Math.sin(angle) - 339)).toBeLessThan(40);
  }, 120_000);

  it("check-showcase-moves names what stops each move on G-451 without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-showcase-moves"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      ...["RAIL-A", "COLUMN-A", "PALLET-A1"].map((meets) => ({ value: { state: "blocked", meets } })),
      { label: "Fire apparatus route on the site plan", value: {
        id: "fl-swept-fire", grade: "reference", reason: "truck-path-is-a-drawn-study-line", unresolved: false,
      } },
      { value: {
        part: "PLAY-1", grade: "outer", reason: "saved-modeled-convex-extrusion-envelope",
        unresolved: false, contacts: 0,
      } },
    ]);
  }, 120_000);

  it("check-turn-supports excuses both supports and reports the post on G-451 without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["check-turn-supports"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { value: { state: "not-proven", supportsExcused: ["LOW-A", "HIGH-A"], touchingByDeg: null } },
      { value: { state: "blocked", supportsExcused: ["LOW-A", "HIGH-A"], meets: "POST-A" } },
    ]);
  }, 120_000);

  it("yard-race names what stops each machine on G-452 and finishes the race without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["yard-race"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ value: { state: "blocked", meets: "LOWBEAM-1" } }, { value: { state: "blocked", meets: "BARRIER-2" } }, { value: { phase: "complete", laps: 3 } }]);
  }, 120_000);

  it("carry-a-load says what the crate meets on G-456 and the empty truck doesn't, without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["carry-a-load"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { value: { state: "not-proven", confirmedAtMm: null, stopsMm: null } },
      { value: { state: "blocked", hits: "CRATE-1 meets LOWBEAM-2", confirmedAtMm: 7170, stopsMm: null } },
    ]);
  }, 120_000);

  it("digger-stress reports a refusal instead of zero percent when the ram passes through its pin", async () => {
    const model = freshShowcase();
    const type = model.elements["showcase-digger-type"];
    if (type?.kind !== "part_type") throw new Error("Missing Showcase digger type");
    const behaviors = (type.definition.behaviors ?? []).map((behavior) => {
      if (behavior.kind !== "struct.arm") return behavior;
      const links = behavior.links as readonly { pin: readonly number[]; ram: Record<string, unknown> }[];
      return { ...behavior, links: links.map((link, i) => i === 0 ? { ...link, ram: { ...link.ram, base: link.pin } } : link) };
    });
    const changed = { ...type, definition: { ...type.definition, behaviors } };
    const start = { ...model, elements: { ...model.elements, [type.id]: changed } };
    const result = await runExample(KIT_EXAMPLE_SOURCES["digger-stress"] ?? "", { repoRoot: REPO_ROOT, start });
    expect(result.steps).toBe(0);
    expect(result.report).toHaveLength(3);
    for (const row of result.report as readonly { value: unknown }[]) {
      expect(row.value).toMatchObject({ noReading: expect.stringContaining("passes too close to Boom's pin") });
      expect(row.value).not.toHaveProperty("shareOfYield");
    }
  }, 120_000);

  it("digger-stress works out the arm on G-453 far out and held close without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["digger-stress"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    // The arm's own test works these out by hand and a second way.
    expect(result.report).toMatchObject([
      { label: "DIGGER-1, as placed", value: { boomMpa: 50.735, stickMpa: 27.632, liftRamsKn: 487.85 } },
      { label: "DIGGER-1, load far out", value: { boomMpa: 75.885, stickMpa: 78.564, stickRamKn: -243.7, leavesOut: expect.stringContaining("Not a rating.") } },
      { label: "DIGGER-1, load held close", value: { boomMpa: 32.497, stickMpa: 13.195, liftRamsKn: 338.97, stickRamKn: 38.66 } },
    ].map(({ label, value }) => ({ label, value: Object.fromEntries(Object.entries(value).map(([key, v]) => [key, typeof v === "number" ? expect.closeTo(v, 2) : v])) })));
  }, 120_000);

  it("inspect-decision records four Showcase clash decisions across three edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["inspect-decision"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.model.elements["review-bollard"]).toMatchObject({ position: { x: 181350 } });
    expect(result.model.elements["review-guide"]).toMatchObject({ position: { x: 178380 } });
    expect(result.model.elements["review-duct"]).toMatchObject({ offsetMm: 3490 });
    expect(result.report).toMatchObject([{ label: "Receiving Hall", value: {
      decisions: [
        { sequence: 0, subjectId: "review-load", obstacleId: "review-bollard", verdict: "blocked" },
        { sequence: 1, subjectId: "review-load", obstacleId: "review-guide", verdict: "blocked" },
        { sequence: 2, subjectId: "review-load", obstacleId: "review-duct", verdict: "blocked" },
        { sequence: 3, subjectId: "review-load", obstacleId: "review-duct", verdict: "clear" },
      ],
      paths: Array.from({ length: 4 }, () => expect.objectContaining({ fps: 30, loop: false, keyframes: expect.any(Array) })),
      remaining: 0,
    } }]);
  }, 120_000);

  it("draco-coffee-table finds the compressed Showcase asset without editing the model", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["draco-coffee-table"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const table = result.model.elements["showcase:coffee-table-marble@1"];
    if (table?.kind !== "part_type" || !table.definition.visualAsset) throw new Error("Missing Showcase coffee table mesh");
    const glb = Buffer.from(table.definition.visualAsset.uri.split(",")[1] ?? "", "base64");
    const json = JSON.parse(glb.toString("utf8", 20, 20 + glb.readUInt32LE(12)));
    expect(json.extensionsRequired).toContain("KHR_draco_mesh_compression");
    expect(result.report).toEqual([{ label: "Coffee table", value: { typeId: table.id, format: "glb", solids: 4 } }]);
  }, 120_000);

  it("ai-summary-check compares against the saved Showcase without any provider", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ai-summary-check"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Check the AI summary", value: {
      levelNames: ofKind(result.model, "level").map((l) => field<string>(l, "name")).sort(),
      walls: ofKind(result.model, "wall").length,
    } }]);
  }, 120_000);

  it("track-supply saves two heads with one shared branch", async () => {
    const { model, report } = await run("track-supply");
    expect(report?.filter(row => row.label === "Track circuit")).toMatchObject([{ value: { linkId: "sample-track", inventory: { va: 100 } } }]);
    expect(report?.find(row => row.label === "Track circuit")?.value).not.toHaveProperty("incomplete");
    expect(model.elements["sample-track"]).toMatchObject({ members: [{ elementId: "sample-rail" }] });
    for (const id of ["sample-head-1", "sample-head-2"]) {
      expect(model.elements[id]).toMatchObject({ host: { kind: "part", elementId: "sample-rail" }, values: { "electrical.supply_from_host": true } });
    }
  });

  it("effective-device-load converts the selected connection type and refuses an incomplete catalog", async () => {
    const changed = withUpgradePolicy(() => true, () => executeCommand(freshShowcase(), {
      type: "set_parameters", id: "rec-105", scope: "instance", values: { connection_type: "E.600" },
    }));
    if (!changed.ok) throw new Error(changed.error.message);
    const panel = changed.model.elements["lp-1"];
    if (panel?.kind !== "part") throw new Error("Missing Showcase panel");
    // A parameter named load is not evidence of a device's apparent power.
    const start = { ...changed.model, elements: {
      ...changed.model.elements, [panel.id]: { ...panel, values: { ...panel.values, load: 89 } },
    } };
    const source = `import { defineScript, electrical, units } from "@permitzip/bim-script";
      export default defineScript({
        kind: "layout",
        reads: { kinds: ["part", "part_type", "service_link", "service_catalog"] },
        parameters: {},
        run(ctx) {
          const load = electrical.deviceLoadVa(ctx, "rec-105");
          ctx.report("Load", {
            kind: load?.kind,
            kva: load === null ? null : units.in_(load, "kVA"),
            panel: electrical.deviceLoadVa(ctx, "lp-1"),
          });
        },
      });`;
    const demo = await runExample(source, { repoRoot: REPO_ROOT, start });
    expect(demo.steps).toBe(0);
    expect(demo.report?.[0]?.value).toEqual({ kind: "power_apparent", kva: 0.6, panel: null });
    const partial = source.replace(', "service_catalog"', "");
    await expect(runExample(partial, { repoRoot: REPO_ROOT, start })).rejects.toThrow(/service_catalog/);
  }, 120_000);

  it("effective-device-load reads the same VA as the Showcase circuit without edits", async () => {
    const demo = await runExample(KIT_EXAMPLE_SOURCES["effective-device-load"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(demo.steps).toBe(0);
    expect(demo.report?.[0]?.value).toEqual({ device: "rec-105", needsVa: 180, circuitId: "ckt-lp-rec", memberVa: 180 });
  }, 120_000);

  // #2323: declared simultaneous-load scenarios, read on a sample panel and placed as a live block.
  it("panel-load-scenarios totals two declared scenarios on a sample panel and places them live on E-171", async () => {
    const { model: m, report } = await run("panel-load-scenarios");
    const rows = report?.find((r) => r.label === "Declared load scenarios on SC-1")?.value as { name: string; simultaneousVa: number | null; unresolved: string[] }[];
    expect(rows.map((r) => r.unresolved)).toEqual([[], []]);
    const [both, first] = rows.map((r) => r.simultaneousVa ?? NaN);
    // Both: 4 receptacles x 0.75 + 300 VA; first: 2 receptacles x 1.
    expect(both).toBeCloseTo((first ?? 0) * 2 * 0.75 + 300, 1);
    const sheet = ofKind(m, "sheet").find((s) => field<string>(s, "number") === "E-171");
    expect(sheet).toBeTruthy();
    const words = buildSheetSceneFor(m, sheet!.id, { projectName: "Example" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
    expect(words).toContain("Both circuits");
    expect(words).toContain(Math.round(both ?? 0).toLocaleString("en-US"));
    expect(words).not.toContain("UNRESOLVED");
  }, 120_000);

  it("panel-load-scenarios reads LP-1's saved circuits on the Showcase without edits, the totals sheet E-170 prints", async () => {
    const start = freshShowcase();
    const demo = await runExample(KIT_EXAMPLE_SOURCES["panel-load-scenarios"] ?? "", { repoRoot: REPO_ROOT, start });
    expect(demo.steps).toBe(0);
    const rows = demo.report?.[0]?.value as { name: string; simultaneousVa: number | null; perPhase: { phase: string; simultaneousVa: number; simultaneousA: number }[] | null; unresolved: string[] }[];
    expect(rows.map((r) => r.unresolved)).toEqual([[], []]);
    expect(rows.every((r) => (r.perPhase?.length ?? 0) > 0)).toBe(true);
    const words = buildSheetSceneFor(start, "sheet-e170-load-scenarios", { projectName: "Showcase" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
    for (const r of rows) expect(words).toContain(Math.round(r.simultaneousVa ?? NaN).toLocaleString("en-US"));
    expect(demo.report?.[1]?.value).toBe("Receptacles with EF-1 starting");
  }, 120_000);

  it("panel-load-scenarios does not draft the first row when the comparison circuit was renumbered", async () => {
    // Its id still resolves in the first scenario, but LP-1-3 no longer resolves in the second.
    const moved = withUpgradePolicy(() => true, () => executeCommand(freshShowcase(), {
      type: "edit_service_link", linkId: "ckt-lp-rec", positions: [19],
    }));
    if (!moved.ok) throw new Error(moved.error.message);
    const source = KIT_EXAMPLE_SOURCES["panel-load-scenarios"] ?? "";
    const comparison = await runScriptThroughCoreTools(moved.model, source, { repoRoot: REPO_ROOT, apply: false, acceptReports: true });
    expect(comparison.preview).toMatchObject({ status: "reported", report: [
      { value: [{ name: "Receptacles with EF-1 starting", unresolved: [] }, { simultaneousVa: null, perPhase: null }] },
      { label: "Largest", value: "none named" },
    ] });
    const draft = await runScriptThroughCoreTools(moved.model, source, { repoRoot: REPO_ROOT, apply: false, values: { recordDraft: true } });
    expect(draft.preview?.status).toBe("stopped");
    expect(draft.preview?.message).toMatch(/no unique largest/i);
    expect(draft.preview?.apply_with).toBeUndefined();
    expect(draft.applied).toBeNull();
  }, 120_000);

  it("panel-load-scenarios with recordDraft: true saves the largest scenario as a draft decision on LP-1", async () => {
    const start = freshShowcase();
    const demo = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["panel-load-scenarios"] ?? "", {
      repoRoot: REPO_ROOT, apply: true, values: { recordDraft: true },
    });
    expect(demo.ok).toBe(true);
    const report = demo.preview?.report as { label: string; value: unknown }[] | undefined;
    const draftReport = report?.find((r) => r.label === "Draft decision")?.value as { determinationId: string; status: string; panelId: string; scenario: string } | undefined;
    expect(draftReport).toMatchObject({ status: "draft", panelId: "lp-1", scenario: "Receptacles with EF-1 starting" });
    const det = demo.model.elements[draftReport!.determinationId];
    expect(det?.kind).toBe("determination");
    if (det?.kind === "determination") {
      expect(det.determination).toMatchObject({ subject: { kind: "element", id: "lp-1" }, key: "electrical.load_scenario", status: "draft", unit: "VA" });
    }
  }, 120_000);

  it("bollard-reader moves the device with its post", async () => {
    const { model } = await run("bollard-reader");
    expect(model.elements["demo-reader"]).toMatchObject({
      position: { x: -19500, y: 2095 }, offsetMm: 900,
      host: { kind: "part", elementId: "demo-post", at: { x: 0, y: 95 }, heightMm: 900 },
    });
  });

  it("point-component-reader moves the device with its point component", async () => {
    const { model } = await run("point-component-reader");
    expect(model.elements["point-reader"]).toMatchObject({
      position: { x: -19500, y: 4095 }, offsetMm: 1000,
      host: { kind: "point_component", elementId: "point-post", at: { x: 0, y: 95 }, heightMm: 900 },
    });
  });

  it("spot-elevation reports a duct midpoint and diffuser at +22 ft", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["spot-elevation"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    const expected = { kind: "length", value: expect.closeTo(6.7056) };
    expect(result.report).toEqual([{ label: "Duct midpoint", value: expected }, { label: "Part insertion", value: expected }]);
  }, 120_000);

  it("condensate-stack names CD-1 on a blank model and only lists it on a second run", async () => {
    const fresh = await run("condensate-stack");
    expect(fresh.report?.[0]?.value).toMatchObject([{ number: "CD-1", tag: '1-1/2"//CD//CD-1' }]);
    const again = await runExample(KIT_EXAMPLE_SOURCES["condensate-stack"] ?? "", {
      repoRoot: REPO_ROOT, start: fresh.model,
    });
    expect(again.steps).toBe(0);
    expect(again.report).toEqual(fresh.report);
  }, 120_000);

  it("condensate-stack lists Showcase stacks with their fixture loads and makes no edits", async () => {
    const demo = await runExample(KIT_EXAMPLE_SOURCES["condensate-stack"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(demo.steps).toBe(0);
    // Each P-111 stack carries two 4 DFU water closets, one on each floor.
    expect(demo.report?.[0]?.value).toEqual(expect.arrayContaining(
      ["a", "b", "c"].map((suffix) => expect.objectContaining({
        stack_id: `stack-p109-${suffix}`, pipe_id: expect.any(String), dfu_at_base: 8,
      })),
    ));
  }, 120_000);
  it("typed-detail-lengths keeps both zeroes in the saved endpoints", async () => {
    const { model } = await run("typed-detail-lengths");
    expect(model.elements["length-150"]).toMatchObject({ shape: "line", points: [{ x: 0, y: 0 }, { x: 150, y: 0 }] });
    expect(model.elements["length-204"]).toMatchObject({ shape: "line", points: [{ x: 0, y: 23 }, { x: 204, y: 23 }] });
  });
  it("zone-airflow-splits reports a shortfall or insufficient data without edits", async () => {
    const result = await run("zone-airflow-splits");
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { label: "With splits", value: { unitComparison: "short", votCfm: 481.25 } },
      { label: "Missing splits", value: { unitComparison: "insufficient_data", votCfm: null } },
    ]);
  }, 120_000);

  it("gas-pressure-pair refuses the two impossible inputs without writing anything", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["gas-pressure-pair"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const refusal = { sizing: "refused", pair: { ok: false, input: "drop" }, reason: expect.stringMatching(/drop: .*absolute outlet/) };
    expect(result.report).toMatchObject([
      { label: "1 psi drop", value: { sizing: "calculated", pair: { ok: true, outletPsig: 1 } } },
      { label: "20 psi drop", value: refusal },
      { label: "40 psi drop", value: refusal },
    ]);
  }, 120_000);

  it("anchor-drill-points lists RS-1's two rod holes at the Level 2 slab underside without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["anchor-drill-points"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([
      { label: "Anchor points", value: [
        expect.objectContaining({ point: "hp1-saddle#1", support: "RS-1", run: "hp1-raceway-s1", slab: "slab-l2-main", beam: null, drill: { x_mm: 261, y_mm: 1722, elevation_mm: 3455 }, flags: ["clear"] }),
        expect.objectContaining({ point: "hp1-saddle#2", drill: { x_mm: 349, y_mm: 1722, elevation_mm: 3455 }, flags: ["clear"] }),
      ] },
      // The two trunk bearers and four rods on three P-147 hangers are outside the building.
      { label: "No structure above", value: ["A-S", "B-S", "p147-h1", "p147-h2", "p147-h3", "p147-h3"].map(mark => `${mark}: No slab or deck above this point.`) },
    ]);
    const wide = await runScriptThroughCoreTools(freshShowcase(), KIT_EXAMPLE_SOURCES["anchor-drill-points"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { zoneIn: 12 } });
    const rows = (wide.preview?.report as { value: { point: string; flags: string[] }[] }[] | undefined)?.[0]?.value ?? [];
    expect(rows.map((p) => [p.point, p.flags])).toEqual([
      ["hp1-saddle#1", ["near_beam", "slab_edge"]], ["hp1-saddle#2", ["near_beam"]],
    ]);
    const spaced = await runScriptThroughCoreTools(freshShowcase(), KIT_EXAMPLE_SOURCES["anchor-drill-points"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { maxSpacingFt: 8 } });
    const spacingReport = (spaced.preview?.report as { label: string; value: { segment: string; supports: number }[] }[] | undefined)?.find((r) => r.label === "Run support spacing");
    expect(spacingReport?.value.find((r) => r.segment === "hp1-raceway-s1")).toMatchObject({ segment: "hp1-raceway-s1", supports: 1 });
  }, 120_000);

  it("anchor-drill-points with onSheet puts RS-1's holes on a new sheet as a live block, not typed rows", async () => {
    const run = await runScriptThroughCoreTools(freshShowcase(), KIT_EXAMPLE_SOURCES["anchor-drill-points"] ?? "", { repoRoot: REPO_ROOT, apply: true, values: { onSheet: true, zoneIn: 12 } });
    expect(run.preview?.status).toBe("previewed");
    const sheet = ofKind(run.model, "sheet").find((s) => field(s, "number") === "E-ANCHOR");
    if (!sheet) throw new Error("No E-ANCHOR sheet");
    const blocks = Object.values(run.model.elements).filter((e) => e.kind === "drawing_item" && e.shape === "field_block" && e.ownerId === sheet.id);
    expect(blocks).toEqual([expect.objectContaining({ block: expect.objectContaining({ template: expect.stringContaining("{anchor_points.edgeMm"), subjectId: "hp1-saddle", title: "RS-1 ANCHOR POINTS" }) })]);
    const scene = buildSheetSceneFor(run.model, sheet.id, { projectName: "Showcase" });
    const text = (scene.textBlocks ?? []).flatMap((b) => b.layout.lines.map((l) => l.pieces.map((p) => p.text).join(""))).join(" ");
    expect(text.replace(/\s+/g, " ")).toContain("NEAR BEAM, SLAB EDGE");
    expect(text).toContain("hp1-saddle#1: drill 11'-4\" el. into slab-l2-main");
  }, 120_000);

  it("undo-delete-keeps-phase inspects the untouched Showcase fixture without saving", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["undo-delete-keeps-phase"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Undo exercise wall membership", value: expect.objectContaining({
      present: true, storedGroup: "bulk-review-target", storedPhase: "phase-esc-1",
    }) }]);
  }, 120_000);

  it("discard-branch-changes inspects the untouched Showcase fixture on Main without saving (#1335)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["discard-branch-changes"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Discard exercise", value: { branch: "Main", wallPresent: true, viewName: "Undo exercise wall", addedLevelPresent: false } }]);
  }, 120_000);

  it("undo-own-revision inspects the untouched Showcase fixture without saving (#1335)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["undo-own-revision"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Undo exercise", value: expect.objectContaining({ wallPresent: true, mine: [] }) }]);
  }, 120_000);

  it("reviews the matching wall segments on Showcase A-103 without edits", async () => {
    const model = freshShowcase();
    const result = await runExample(KIT_EXAMPLE_SOURCES["seam-review"] ?? "", {
      repoRoot: REPO_ROOT, start: model,
    });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([{ value: {
      total: 1, by_severity: { info: 1, warning: 0, error: 0 },
      findings: [{ rule: "architecture.continuous_surface_split", elementIds: ["split-wall-a", "split-wall-b"] }],
    } }]);
    // Both endpoints can be present in a slice while an opening is absent.
    const onlyRules = ["architecture.continuous_surface_split"];
    for (const scope of ["all", "touched"] as const) {
      const touched = ["split-wall-a"];
      expect(evaluateClashReport(model, { onlyRules, scope }, touched).total).toBe(1);
      expect(evaluateClashReport(model, { onlyRules, scope, partialModel: true }, touched)).toMatchObject({
        total: 0, warning: expect.stringContaining("limited to a level or zone"),
      });
    }
  }, 120_000);

  it("gutter-coverage finds the break on Showcase A-106 without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["gutter-coverage"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report?.map(r => r.value)).toMatchObject([
      { status: "warning", gutterIds: ["gutter-east", "gutter-west"], uncovered: [
        { from: { value: 5.8 }, to: { value: 6.087 }, length: { kind: "length", value: expect.closeTo(0.287, 10) } },
      ] },
      { status: "pass", excludedLength: { value: expect.closeTo(0.287, 10) }, uncovered: [] },
    ]);
  }, 120_000);

  it("floor-finish-coverage checks the saved pavers on Showcase A-101 without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["floor-finish-coverage"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    expect(result.report?.map(r => r.value)).toMatchObject([
      { status: "pass", expectedArea: { value: 3 }, regions: [] },
      { status: "fail", uncoveredArea: { kind: "area", value: 0.3 }, regions: [{ area: { value: 0.3 } }] },
      { status: "pass", coveredArea: { value: expect.closeTo(2.7, 10) }, regions: [] },
    ]);
  }, 120_000);

  it("ifc-pipe-choices reads what the person chose for the imported pipes on Showcase G-919, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-pipe-choices"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Runs that came in by a choice"]).toEqual([
      { run: "imp.g919.g919-d1", file: "g919-d1", chosen: ['PVC DWV, schedule 40 for "Plastic"'] },
      { run: "imp.g919.g919-d2", file: "g919-d2", chosen: ['PVC DWV, schedule 40 for "Plastic"'] },
      { run: "imp.g919.g919-w1", file: "g919-w1", chosen: ["Copper tube, type L 12.7 mm, drawn 12.7 mm across, now 15.875 mm"] },
    ]);
    expect(report["First one's size in the model"]).toEqual({ shape: "pipe", nominalMm: 38.1, material: "pvc", spec: "dwv_sch40" });
  }, 120_000);

  it("ifc-kept reads what the imported partition on Showcase G-912 kept from its IFC file, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-kept"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Kept sets"]).toEqual([
      { set: "Pset_ManufacturerTypeInformation", kind: "properties", properties: ["Manufacturer", "ModelLabel"] },
      { set: "Pset_WallCommon", kind: "properties", properties: ["FireRating", "AcousticRating", "IsExternal"] },
      { set: "Pset_FieldData", kind: "properties", properties: ["Finishes", "InstallTolerance", "Finish", "TransmissionLoss", "Inspection"] },
      { set: "Qto_WallBaseQuantities", kind: "quantities", properties: ["Length", "Width", "Height", "NetSideArea", "NetVolume"] },
    ]);
    expect(report["Fire rating"]).toEqual({ kind: "single", value: "2 HR", measure: "IFCLABEL" });
    expect(report["Finishes (a list)"]).toEqual({ kind: "list", values: ["Primer", "Two coats latex"], measure: "IFCLABEL" });
    expect(report["Transmission loss (a table)"]).toMatchObject({ kind: "table", defining: [125, 500, 2000], defined: [36, 48, 56] });
    expect(report["Net side area"]).toEqual({ kind: "quantity", quantity: "area", value: 11.148, unit: "m2" });
    expect(report["Quantities still describe the wall"]).toBe(true);
    expect(report["Quantities still describe the duct"]).toBe(true);
  }, 120_000);

  it("ifc-mesh reads the mesh files of the objects imported as triangles on Showcase G-921, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-mesh"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Planter mesh"]).toMatchObject({ triangles: 12, vertices: 8, volumeM3: expect.closeTo(0.399, 9), bounds: { min: [-450, -450, 0], max: [450, 450, 700] } });
    expect(report["Planters share one file"]).toBe(true);
    expect(report["Boulder mesh"]).toMatchObject({ triangles: 8, volumeM3: expect.closeTo((1200 * 800 * 600) / 6 / 1e9, 9) });
    expect(report["Shape editable"]).toBe(false);
  }, 120_000);

  it("imported-object-disciplines reports whose plans draw the objects imported on Showcase G-921 in ink", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["imported-object-disciplines"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    const unidentified = { storedUnder: "general", drawnFor: ["general", "all"], tones: { architecture: "ink", structure: "ink", plumbing: "ink" } };
    expect(report["PL-1"]).toEqual(unidentified);
    expect(report["PL-2"]).toEqual(unidentified);
    expect(report["BL-1"]).toEqual(unidentified);
    expect(report["RP-1"]).toEqual({ storedUnder: "general", drawnFor: ["general", "architecture", "structure"], tones: { architecture: "ink", structure: "ink", plumbing: "halftone" } });
  }, 120_000);

  it("ifc-imports lists the import behind the partition on Showcase G-912, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-imports"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Partition from another tool"]).toEqual({ schema: "IFC4", digest: expect.stringMatching(/^sha384:[0-9a-f]{96}$/), movedBy: { dx: -200_000, dy: 250_000, dz: 0, rotationDeg: 0 }, objectsLeft: 1 });
    expect(report["Partition from another tool: storeys"]).toEqual([{ storey: "showcase-ifc-level-1", level: "Level 1" }]);
  }, 120_000);

  it("ifc-holes lists the holes the imported wall and slab on Showcase G-914 came in with, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-holes"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Wall openings"]).toEqual([
      { kind: "opening", globalId: "3hOlEsPaSs0dQX3x8vUa1L", from: 900, to: 2100, bottom: 0, top: 2400 },
      { kind: "opening", globalId: "3hOlEsDuCt0dQX3x8vUa1L", from: 3000, to: 3400, bottom: 1800, top: 2100 },
      { kind: "opening", globalId: "3hOlEsArCh0dQX3x8vUa1L", from: 4900, to: 6000, bottom: 0, top: 2100 },
    ]);
    expect(report["Wall recesses"]).toHaveLength(2);
    expect(report["Wall recesses"]).toEqual(expect.arrayContaining([
      { id: "3hOlEsNiCh0dQX3x8vUa1L", face: "right", from: 3700, to: 4500, bottom: 700, top: 2000, depth: 80 },
      { id: "3hOlEsWaLl0dQX3x8vUa1L.R2300.0", face: "right", from: 2300, to: 4700, bottom: 0, top: 400, depth: 50 },
    ]));
    expect(report["Slab holes"]).toEqual(expect.arrayContaining([{ corners: 4, areaM2: 1.5 }, { corners: 6, areaM2: 3.69 }]));
  }, 120_000);

  it("ifc-flex reads the flex the imported duct on Showcase M-720 came back with, on the file's axis and joined to its duct, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-flex"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Flex"]).toMatchObject({
      globalId: "2fLeXdUcTaXiS0dQX3x8vUa", diameterMm: 203.2,
      start: { x: 773_000, y: 470_000, z: 3000 }, end: { x: 774_200, y: 470_600, z: 2500 },
      joined: { start: { elementId: "imp.showcase-ifc-flex.2fLeXrIgIdDuCt0dQX3x8vU", port: "end" }, end: null },
    });
    expect((report["Flex"] as { points: number }).points).toBeGreaterThan(3);
    expect((report["Flex"] as { lengthMm: number }).lengthMm).toBeGreaterThan(Math.hypot(1200, 600, 500));
    // The same curve, proven from a tube with no axis.
    expect(report["Flex drawn as a tube"]).toMatchObject({
      globalId: "2mEsHfLeXdUcT0dQX3x8vU", diameterMm: expect.closeTo(203.2, 3), lengthMm: expect.closeTo((report["Flex"] as { lengthMm: number }).lengthMm, 2),
      joined: { start: { elementId: "imp.showcase-ifc-flex.2mEsHrIgIdDuCt0dQX3x8v", port: "end" }, end: null },
    });
    expect(report["Rigid duct"]).toBe("A rigid run: no curve to read.");
  }, 120_000);

  it("ifc-profiles reads both sections and checks continuity on G-941 without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-profiles"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report.Tray).toMatchObject({ widthMm: 450, heightMm: 100, openWallMm: 2, standing: "continuous_selection" });
    expect(report.Busway).toMatchObject({ widthMm: 200, heightMm: 120, openWallMm: null, standing: "continuous_selection" });
  }, 120_000);

  it("ifc-fittings lists the end cap and off-centre takeoffs the imported supply duct on Showcase G-937 came in with, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-fittings"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Supply trunk fittings"]).toEqual([
      { kind: "cap", on: "start", globalId: "3fItTiNgEnDcAp0dQX3x8v", at: { x: 760_975, y: 420_000, z: 3150 } },
      { kind: "tap", on: "branch", globalId: "3fItTiNgSiDeTaP0dQX3x8", along: 2000, face: "left", across: -60, tapDepthMm: 50 },
      { kind: "tap", on: "branch", globalId: "3fItTiNgToPtAp0dQX3x8v", along: 4000, face: "top", across: -150, tapDepthMm: 50 },
    ]);
    // 600 east-west and 300 north-south, as the file draws it.
    expect(report["Upright duct"]).toEqual({ size: { shape: "rect", width: 300, height: 600 }, plumb: true, widthAxis: { x: 0, y: 1, z: 0 } });
  }, 120_000);

  it("ifc-flat-drain reads the slope the file drew a flat drain at on Showcase G-937, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-flat-drain"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["At the least slope"]).toMatchObject({ importedRatio: null });
    expect(report["Flatter, as the file draws it"]).toMatchObject({ modelledRatio: expect.closeTo(1 / 192, 6), importedRatio: expect.closeTo(1 / 192, 8) });
  }, 120_000);

  it("ifc-pitched-reducer reads the native reducer the imported drain on Showcase G-938 came in with, pitched along its fall, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-pitched-reducer"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Drain fittings"]).toEqual([
      { kind: "transition", on: "end", globalId: "2pItChDReDuCeR0dQX3x8v", at: { x: 760_600, y: 450_000, z: -940 }, pitchInPerFt: 0.25 },
    ]);
    expect(report["Reducer"]).toMatch(/^A native .+ on the drain's end, pitched 0\.25" per ft along the drain \(GlobalId 2pItChDReDuCeR0dQX3x8v\)\.$/);
  }, 120_000);

  it("ifc-tap-insulation reads the shell on G-939's bare-trunk tap and the named reason on its wrapped-trunk tap, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-tap-insulation"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    const insulation = { kind: "wrap", thicknessMm: expect.closeTo(38.1, 8) };
    expect(report["North takeoff, bare trunk"]).toEqual({ tap: "g939-bare-t-f1", family: "duct.tap.conical", insulation, shell: "conical_tap", reason: null });
    expect(report["South takeoff, wrapped trunk"]).toEqual({ tap: "g939-wrapped-t-f1", family: "duct.tap.conical", insulation, shell: null, reason: "the trunk wrap is exported without a cutout for this tap" });
    const all = report["Every insulated fitting"] as { withShell: number; withoutShape: string[] };
    expect(all.withShell).toBeGreaterThan(0);
    expect(all.withoutShape).toContain("g939-wrapped-t-f1: the trunk wrap is exported without a cutout for this tap");
    expect(all.withoutShape.some((line) => line.startsWith("g939-bare-t-f1"))).toBe(false);
  }, 120_000);

  it("room-body reads the height and floor offset of the imported rooms on Showcase G-916, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["room-body"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase(),
    });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Room bodies"]).toEqual([
      { room: "imp.showcase-ifc-rooms.0rOoMmEzZaNiNe0fFiCe01", floorOffsetMm: 450, heightMm: 2700 },
      { room: "imp.showcase-ifc-rooms.0rOoMsUnKeNlOuNgE00002", floorOffsetMm: -400, heightMm: 3200 },
      { room: "imp.showcase-ifc-rooms.0rOoMrOuNdReAdInG00003", floorOffsetMm: 0, heightMm: 3000 },
    ]);
    expect(report["Rooms below their level"]).toEqual(["imp.showcase-ifc-rooms.0rOoMsUnKeNlOuNgE00002"]);
  }, 120_000);

  it("ifc-classification reads each wall's codes, its own over its type's, as an IFC export writes them", async () => {
    const result = await run("ifc-classification");
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Partition, its type's code"]).toEqual([{ list: "firm:csi_2018", edition: null, code: "09 21 16", title: null, from: "type", inIfcOn: "type object" }]);
    expect(report["Partition, its own code wins"]).toEqual([{ list: "firm:csi_2018", edition: null, code: "09 22 16", title: null, from: "instance", inIfcOn: "element" }]);
    expect(report["Wall, firm cost code"]).toEqual([{ list: "Firm cost codes", edition: "1", code: "PL-01", title: null, from: "instance", inIfcOn: "element" }]);
  });

  it("ifc-classification reads the coded data hall equipment on Showcase G-933, without edits", async () => {
    const result = await runScriptThroughCoreTools(freshShowcase(), KIT_EXAMPLE_SOURCES["ifc-classification"] ?? "", { repoRoot: REPO_ROOT, apply: false, values: { showcase: true } });
    expect(result.preview?.status).toBe("reported");
    const rows = (result.preview?.report as { label: string; value: unknown }[] | undefined) ?? [];
    const report = Object.fromEntries(rows.map((r) => [r.label, r.value])) as Record<string, Array<{ list: string; code: string; from: string }>>;
    expect(report["Showcase wh-1"]).toEqual(expect.arrayContaining([expect.objectContaining({ list: "firm:csi_2018", code: "22 30 00", from: "instance" })]));
    expect(report["Showcase rtu-1"]).toEqual(expect.arrayContaining([expect.objectContaining({ list: "firm:csi_2018", code: "23 74 00", from: "instance" })]));
  }, 120_000);

  it("ifc-classification-import reads the codes the two partitions on Showcase G-952 brought from their file, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-classification-import"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["W-CODE-1 codes"]).toEqual([
      { list: "ifc:uniformat_ii", code: "C1010", title: null, status: "unknown_system" },
      { list: "ifc:masterformat_2018", code: "04 22 00", title: null, status: "unknown_system" },
    ]);
    expect(report["W-CODE-2 codes"]).toEqual([
      { list: "ifc:uniformat_ii", code: "C1010", title: null, status: "unknown_system" },
      { list: "ifc:masterformat_2018", code: "04 22 19", title: null, status: "unknown_system" },
    ]);
    expect(report["Code lists from the file"]).toEqual(["ifc:masterformat_2018", "ifc:uniformat_ii"]);
  }, 120_000);

  it("ifc-classification-import reports and stops on a model without the walls", async () => {
    const result = await run("ifc-classification-import");
    expect(result.steps).toBe(0);
    expect((result.report ?? []).map((r) => r.label)).toEqual(["No imported walls"]);
  });

  it("ifc-import-checks compares the six imported objects on Showcase G-934 with what their file says, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-import-checks"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    const id = (g: string) => `imp.showcase-ifc-checks.${g}`;
    expect(report["Object checks"]).toEqual([
      { element: id("0cHeCkWaLlOnE0dQX3x8v1"), checks: ["class: preserved", "storey: not_carried"] },
      { element: id("0cHeCkWaLlTwIcE0dQX3x2"), checks: ["class: changed", "storey: unread"] },
      { element: id("0cHeCkFlOoRsLaB0dQX3x3"), checks: ["class: preserved", "storey: not_carried", "slab_bottom: preserved", "slab_thickness: preserved"] },
      { element: id("0cHeCkSuNkEnSlAb0dQX34"), checks: ["class: preserved", "storey: not_carried", "slab_bottom: preserved", "slab_thickness: preserved"] },
      { element: id("0cHeCkDuCtSuPpLy0dQX35"), checks: ["class: preserved", "storey: not_carried", "system: preserved"] },
      { element: id("0cHeCkPiPeReTuRn0dQX36"), checks: ["class: preserved", "storey: not_carried", "system: preserved"] },
    ]);
    expect(report["What the pipe's system came in as"]).toEqual({ name: "Domestic Hot Water Return", kind: "domestic_hot_water_return" });
    expect(report["Not kept as the file says"]).toContainEqual({ element: id("0cHeCkWaLlTwIcE0dQX3x2"), field: "class", status: "changed", file: "IfcWallStandardCase", landed: "IfcWall" });
  }, 120_000);

  it("ifc-import-placement-repair previews and applies restoring sunken slab F-CHK-2 on Showcase G-934 as one edit, with fail-closed refusals", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-import-placement-repair"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    // 1 native set_element_placement edit + 1 strict-provenance Storybook note
    expect(result.steps).toBe(2);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Preview: sunken slab top"]).toMatchObject({
      status: "proposed",
      field: "slab_top",
      currentOffsetMm: -300,
      targetOffsetMm: 0,
      deltaMm: 300,
    });
    expect(report["Refusals (not_offered)"]).toMatchObject({
      unknownUnits: { status: "not_offered" },
      alreadyAtLevel: { status: "not_offered" },
      notImported: { status: "not_offered" },
    });
    expect(report["Applied repair"]).toMatchObject({
      field: "slab_top",
      fromOffsetMm: -300,
      toOffsetMm: 0,
      deltaMm: 300,
    });
    const postChecks = (report["Post-repair check"] as { checks: { field: string; status: string; landed: number | string | null }[] }).checks;
    expect(postChecks.find((c) => c.field === "slab_bottom")).toMatchObject({ status: "preserved", landed: -200 });
    expect(postChecks.find((c) => c.field === "slab_thickness")).toMatchObject({ status: "preserved", landed: 200 });
  }, 120_000);

  it("ifc-member-clash finds the imported rafter on Showcase S-604 clear of its walls and hit by the duct, without edits", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["ifc-member-clash"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Clashes on the rafter"]).toEqual([{ rule: "clash-hard", between: ["RA-1", "SA-HIGH"] }]);
    expect(report["Clear of the walls it is let into"]).toBe(true);
  }, 120_000);

  it("ifc.importChecks reports a moved slab as changed, checks a run's system it didn't name, and refuses a drawn element and a bad value", async () => {
    const source = `import { defineScript, ifc } from "@permitzip/bim-script";
const SLAB = "imp.showcase-ifc-checks.0cHeCkFlOoRsLaB0dQX3x3";
const DUCT = "imp.showcase-ifc-checks.0cHeCkDuCtSuPpLy0dQX35";
export default defineScript({
  kind: "layout",
  reads: { ids: ["imp.showcase-ifc-checks.0cHeCkFlOoRsLaB0dQX3x3", "imp.showcase-ifc-checks.0cHeCkDuCtSuPpLy0dQX35", "w-l1-core"], levels: true },
  parameters: {},
  run(ctx) {
    const slab = ifc.importChecks(ctx, SLAB, { entity: "IfcSlab", slabBottomMm: -150, slabThicknessMm: 200 });
    ctx.report("Slab", slab.checks.map((c) => [c.field, c.status, c.file, c.landed]));
    const refusal = (f: () => unknown) => { try { f(); return null; } catch (e) { return e instanceof Error ? e.message : String(e); } };
    ctx.report("Drawn", refusal(() => ifc.importChecks(ctx, "w-l1-core", { entity: "IfcWall" })));
    ctx.report("System", ifc.importChecks(ctx, DUCT, { systemId: "0cHeCkSuPpLyAiRdQX3x81" }).checks.find((c) => c.field === "system")?.status ?? null);
    ctx.report("Bad value", refusal(() => ifc.importChecks(ctx, SLAB, { slabBottomMm: "low" as unknown as number })));
  },
});`;
    const result = await runExample(source, { repoRoot: REPO_ROOT, start: freshShowcase() });
    const report = Object.fromEntries((result.report ?? []).map((r) => [r.label, r.value]));
    expect(report["Slab"]).toEqual([
      ["class", "preserved", "IfcSlab", "IfcSlab"],
      ["storey", "unread", null, null],
      ["slab_bottom", "changed", -150, -200],
      ["slab_thickness", "preserved", 200, 200],
    ]);
    expect(report["Drawn"]).toMatch(/was drawn here/);
    // The duct's system isn't named in reads; the run still reads it, so the check is made, not misread as not carried.
    expect(report["System"]).toBe("preserved");
    expect(report["Bad value"]).toMatch(/slabBottomMm must be a number of mm or null/);
  }, 120_000);

  it("element-checks-listed lists the check on each beam, one met and one not, though neither is in a room", async () => {
    const result = await run("element-checks-listed");
    expect(result.report).toEqual([{
      label: "Checks on the beams",
      value: {
        checks: [
          { mark: "B-1", says: expect.stringContaining("has 0.82, at most 1") },
          { mark: "B-2", says: expect.stringContaining("has 1.14, at most 1") },
        ],
        more: 0,
      },
    }]);
  }, 120_000);

  it("beam-concrete-volume schedules plain beams' concrete: rectangles, a named section, and a blank for the unsized beam", async () => {
    const result = await run("beam-concrete-volume");
    expect(result.model.elements).toBeDefined();
    expect(result.report).toEqual([{
      label: "Beam concrete takeoff",
      value: {
        rows: [
          { mark: "CIP-B1", cubicYards: 2.07, measuredFrom: expect.stringContaining("Volume: width × vertical depth × plan length") },
          { mark: "CIP-G1", cubicYards: 4.17, measuredFrom: expect.stringContaining("Volume: width × vertical depth × plan length") },
          { mark: "CIP-G2", cubicYards: 4.17, measuredFrom: expect.stringContaining("Volume: width × vertical depth × plan length") },
          { mark: "CIP-IT1", cubicYards: 10.67, measuredFrom: expect.stringContaining("Volume: section area × length") },
          { mark: "CIP-X1", cubicYards: null, measuredFrom: expect.not.stringContaining("Volume") },
        ],
        // Add the exact volumes before rounding to two decimal places.
        totalCubicYards: Math.round((18 * 30 * 360 * 2 + 14 * 24 * 288 + 1152 * 432) / 46656 * 100) / 100,
      },
    }]);
    expect(ofKind(result.model, "beam")).toHaveLength(5);
    expect(ofKind(result.model, "view").map((v) => field<string>(v, "name"))).toEqual(["Beam Concrete Takeoff"]);
  }, 120_000);

  it("beam-concrete-volume runs on the Showcase beside S-503's own beam concrete schedule, and lists only its own beams", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["beam-concrete-volume"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report).toEqual([{
      label: "Beam concrete takeoff",
      value: {
        rows: ["CIP-B1", "CIP-G1", "CIP-G2", "CIP-IT1", "CIP-X1"].map((mark) => expect.objectContaining({ mark })),
        totalCubicYards: 21.07,
      },
    }]);
    expect(ofKind(result.model, "view").filter((v) => /beam concrete takeoff/i.test(field<string>(v, "name") ?? "")).map((v) => field<string>(v, "name")).sort())
      .toEqual(["Beam Concrete Takeoff", "Precast Bay Beam Concrete Takeoff"]);
  }, 180_000);

  it("steel-section-outline draws members with their own section, measured by its area, weighed only when named", async () => {
    const result = await run("steel-section-outline");
    const [report] = result.report as [{ label: string; value: { rows: { mark: string; sectionAreaIn2: number; weightLb: number | null; measuredFrom: string }[] } }];
    expect(report.label).toBe("Steel members with their own section");
    expect(report.value.rows.map((r) => [r.mark, r.sectionAreaIn2])).toEqual([
      ["OS-B1", Math.round((2 * 6.49 * 0.38 + 0.23 * (12.2 - 0.76)) * 100) / 100],
      ["OS-C1", 19.25],
      ["OS-L1", Math.round((3 * 0.375 + 0.375 * 3.625) * 100) / 100],
    ]);
    // Only the W12X26 names a catalogue section: 26 lb/ft over 20 ft.
    expect(report.value.rows.map((r) => r.weightLb)).toEqual([520, null, null]);
    const own = [...ofKind(result.model, "beam"), ...ofKind(result.model, "column")].filter((e) => "sectionOutline" in e && e.sectionOutline);
    expect(own).toHaveLength(3);
    // The exact model sent through the script tools must keep both quantities through STEP.
    const before = own.find((e) => e.kind === "beam" && e.values?.["struct.section"] === "W12X26")!;
    const out = exportIfc({ model: result.model, project: { id: "steel", name: "Steel" }, timeStamp: "2026-01-01T00:00:00Z" });
    const target = starterModel("steel-readback");
    const plan = importIfc(out.text, { model: target, referenceId: "ref", sourceKey: "rt", sourceId: "rt", label: "Steel", disciplines: ["structure"] });
    const back = landImport(target, plan.records).model;
    const after = ofKind(back, "beam").find((e) => "provenance" in e && e.provenance?.ifcGlobalId === out.report.globalIds[before.id])!;
    expect(after).toMatchObject({ values: { "struct.section": "W12X26" } });
    const measured = measureElement(result.model.elements, before)!.values;
    const readback = measureElement(back.elements, after)!.values;
    expect(readback["qto.volume"]).toBeCloseTo(measured["qto.volume"]!, 8);
    expect(readback["qto.mass"]).toBeCloseTo(measured["qto.mass"]!, 6);
  }, 120_000);

  it("steel-section-outline refuses a W12X26 name on a solid block of the same size", async () => {
    const source = (KIT_EXAMPLE_SOURCES["steel-section-outline"] ?? "")
      .replace("outline: iSection(6.49, 12.2, 0.23, 0.38)", "outline: [p(0, 0), p(6.49, 0), p(6.49, -12.2), p(0, -12.2)]");
    expect(source).toContain("p(6.49, -12.2)");
    await expect(runExample(source, { repoRoot: REPO_ROOT })).rejects.toThrow(/outline does not match W12X26/);
  }, 120_000);

  it("steel-section-outline runs on the Showcase beside S-533 and lists only its own members", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["steel-section-outline"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [report] = result.report as unknown as [{ value: { rows: { mark: string }[] } }];
    expect(report.value.rows.map((r) => r.mark)).toEqual(["OS-B1", "OS-C1", "OS-L1"]);
  }, 180_000);

  it("a script's outline that touches itself is refused in words (a hole cut in through a slit)", async () => {
    const source = (KIT_EXAMPLE_SOURCES["steel-section-outline"] ?? "")
      .replace(/building\.beam\(ctx, \{ level: l1, from: at\(0, 0\)[^\n]*\n/, 'building.beam(ctx, { level: l1, from: at(0, 0), to: at(12, 0), outline: [p(0, 0), p(8, 0), p(8, -8), p(4, -8), p(4, -6), p(6, -6), p(6, -2), p(2, -2), p(2, -6), p(4, -6), p(4, -8), p(0, -8)], mark: "KEY" });\n');
    expect(source).toContain('mark: "KEY"');
    await expect(runExample(source, { repoRoot: REPO_ROOT })).rejects.toThrow(/section outline touches itself/);
  }, 120_000);

  it("footing-concrete-volume schedules a pad's and a strip footing's concrete, and a blank for the strip footing with no thickness", async () => {
    const result = await run("footing-concrete-volume");
    expect(result.report).toEqual([{
      label: "Footing concrete takeoff",
      value: {
        rows: [
          { mark: "FV-P1", cubicYards: 1.85 },
          { mark: "FV-S1", cubicYards: 2.22 },
          { mark: "FV-S2", cubicYards: null },
        ],
        totalCubicYards: Math.round((5 * 5 * 2 + 30 * 2 * 1) / 27 * 100) / 100,
      },
    }]);
    expect(ofKind(result.model, "component").map((c) => field<string>(c, "classId")).sort()).toEqual(["struct.footing", "struct.footing", "struct.footing_pad"]);
  }, 120_000);

  it.each([false, true])("timber-post-and-beam-stages counts four upper posts on posts and one on a beam (on the Showcase: %s)", async (onShowcase) => {
    const result = onShowcase
      ? await runExample(KIT_EXAMPLE_SOURCES["timber-post-and-beam-stages"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() })
      : await run("timber-post-and-beam-stages");
    expect(result.report).toEqual([
      // The Showcase holds more kinds than the script reads, and the kit says so.
      ...(onShowcase ? [{ label: "Clash check scope", value: expect.stringContaining("omitted elements") }] : []),
      {
        label: "What each upper post stands on",
        value: {
          stages: [{ stage: "Timber footings", members: 4 }, { stage: "Timber ground posts", members: 4 }, { stage: "Timber floor beams", members: 4 }, { stage: "Timber upper posts", members: 5 }],
          posts: [...["U-1", "U-2", "U-3", "U-4"].map((post) => ({ post, standsOn: "a post" })), { post: "U-5", standsOn: "beam B-S" }],
          onPosts: 4,
          onBeams: 1,
          onNothing: 0,
          findings: ["warning: U-5 stands on B-S; check the transfer beam and bearing seat"],
        },
      },
      // Four beams, two ends each, half a 105 mm post: short by the precast rule the example warns about.
      { label: "Beam seats, by a precast concrete rule (not timber)", value: { findings: 8, messages: expect.arrayContaining([expect.stringContaining('B-S bears 2.063" on P-1')]) } },
    ]);
  }, 180_000);

  it("timber-post-and-beam-stages with loadPathStudy transfers U-5's counted weight across B-S to TF-1 and TF-2", async () => {
    const result = await runScriptThroughCoreTools(starterModel("timber-transfer-study"), KIT_EXAMPLE_SOURCES["timber-post-and-beam-stages"] ?? "", {
      repoRoot: REPO_ROOT,
      apply: true,
      acceptReports: true,
      values: { loadPathStudy: true },
    });
    expect(result.ok).toBe(true);
    const reports = (result.preview?.report ?? []) as { label: string; value: unknown }[];
    const transfer = reports.find((r) => r.label === "Transfer load path (U-5 on B-S)");
    // 2.6 m (= 8.53018 ft) of W8x31 (31 plf) weighs 264.44 lbf, split 132.22 lbf to each end of B-S and onto TF-1 and TF-2.
    expect(transfer?.value).toEqual({
      bearsOn: { kind: "beam", member: "B-S", stationM: 1.82 },
      postLoadLbf: 264.44,
      beamPointLoads: [{ from: "U-5 reaction", loadCase: "dead", loadLbf: 264.44, atM: 1.82 }],
      beamReactionsLbf: { start: 132.22, end: 132.22 },
      footingLoadsLbf: [
        { footing: "TF-1", totalLbf: 132.22 },
        { footing: "TF-2", totalLbf: 132.22 },
        { footing: "TF-3", totalLbf: null },
        { footing: "TF-4", totalLbf: null },
      ],
    });
  }, 60_000);

  it("footing-concrete-volume runs on the Showcase, beside S-505's own footing takeoff", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["footing-concrete-volume"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report).toEqual([{
      label: "Footing concrete takeoff",
      value: {
        rows: [
          { mark: "FV-P1", cubicYards: 1.85 },
          { mark: "FV-S1", cubicYards: 2.22 },
          { mark: "FV-S2", cubicYards: null },
        ],
        totalCubicYards: Math.round((5 * 5 * 2 + 30 * 2 * 1) / 27 * 100) / 100,
      },
    }]);
    const schedules = ofKind(result.model, "view").filter((v) => field<string>(v, "viewType") === "schedule").map((v) => field<string>(v, "name"));
    expect(schedules).toEqual(expect.arrayContaining(["Footing Concrete Takeoff", "Footing Concrete Example"]));
  }, 120_000);

  it("part-on-its-side: a pipe in the open corner of an L laid on its side is clear, one through its foot clashes", async () => {
    const result = await run("part-on-its-side");
    expect(result.report).toEqual([{ label: "L unit on its side", value: { "OS-1 in the open corner": 0, "OS-2 through the foot": 1 } }]);
    expect(ofKind(result.model, "part").map((p) => field<string>(p, "mount"))).toEqual(["on_side"]);
  }, 120_000);

  it("turned-part-clearance: the space a panel keeps clear is above, below or beside it as the panel is placed", async () => {
    const result = await run("turned-part-clearance");
    expect(result.report).toEqual([
      { label: "CP-1, as drawn", value: { "pipe in the space is reported": true } },
      { label: "CP-2, turned_over", value: { "pipe in the space is reported": true, "pipe over it as drawn is reported": false } },
      { label: "CP-3, on_side", value: { "pipe in the space is reported": true, "pipe over it as drawn is reported": false } },
    ]);
  }, 120_000);

  it("rect-duct-transition: the preview draws one trapezoid in plan, no crease across a side", async () => {
    const result = await runScriptThroughCoreTools(starterModel("rect-duct-transition"), KIT_EXAMPLE_SOURCES["rect-duct-transition"] ?? "", { repoRoot: REPO_ROOT, apply: false });
    expect(result.preview).toMatchObject({ types: [{ type_id: "example.rect-duct-transition", name: "Rectangular transition 800x100-350x250", connectors: ["Inlet (duct, rect)", "Outlet (duct, rect)"] }] });
    const plan = field<string>((result.preview?.types as BimElement[] | undefined)?.[0], "plan_svg") ?? "";
    // Every line of the picture, by its two ends. The top and bottom sides fall on each other in plan.
    const lines = new Set([...plan.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g)].map(([, x1, y1, x2, y2]) => [`${x1},${y1}`, `${x2},${y2}`].sort().join(" ")));
    expect(lines.size).toBe(4);
    // The inlet edge is 800 mm and the outlet edge 350 mm, 600 mm apart: the four lines' ends are the trapezoid's four corners.
    expect(new Set([...lines].flatMap((line) => line.split(" "))).size).toBe(4);
    const saved = await run("rect-duct-transition");
    expect(saved.savedPartIds).toEqual(["example.rect-duct-transition"]);
    expect(saved.model.elements).toEqual({});
  }, 120_000);

  it("railing-pieces: a pipe under a sloped stair rail is clear, one through the rail clashes", async () => {
    const result = await run("railing-pieces");
    expect(result.report).toEqual([{ label: "Stair railing of pieces", value: { pieces: 6, "sloped pieces": 1, "SR-1 under the rail": 0, "SR-2 through the rail": 1 } }]);
  }, 120_000);

  it("part-on-its-side runs on the Showcase, beside its own parts on their side", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["part-on-its-side"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report?.find((r) => r.label === "L unit on its side")?.value).toEqual({ "OS-1 in the open corner": 0, "OS-2 through the foot": 1 });
  }, 120_000);

  it("campus-ifc reads the three Showcase samples and writes nothing until asked", async () => {
    for (const start of ["starter", "showcase"] as const) {
      const result = await runExample(KIT_EXAMPLE_SOURCES["campus-ifc"] ?? "", start === "showcase" ? { repoRoot: REPO_ROOT, start: freshShowcase() } : { repoRoot: REPO_ROOT, start });
      expect(result.steps).toBe(0);
      expect(result.report).toEqual(["studio", "data-hall", "studio-fit-out"].map((label) => ({ label, value: expect.objectContaining({ ready: start === "showcase" }) })));
    }
  }, 120_000);

  it("cad-revision-pair-check marks the CAD-only A-101 partition on native Showcase underlays", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["cad-revision-pair-check"] ?? "", { repoRoot: REPO_ROOT, start: "showcase" });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "CAD and PDF revision pair", value: expect.objectContaining({
      sheet: "A-101", revision: result.model.revision, scope: "stored_segments_only", agreed: 2, cadOnlyCount: 1, sheetOnlyCount: 0,
    }) }]);
  }, 120_000);

  it("pdf-gantt-anchors reads G-949's programme page by confirmed dates and applies nothing", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["pdf-gantt-anchors"] ?? "", { repoRoot: REPO_ROOT, start: "showcase" });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Programme from a PDF Gantt", value: expect.objectContaining({
      confirmed: 2, pending: 1, invalid: 0, scope: "person_confirmed_dates_only",
      rows: [
        expect.objectContaining({ id: "survey", status: "confirmed", start: "2026-02-02", endExclusive: "2026-02-09" }),
        expect.objectContaining({ id: "slab-pour", status: "confirmed", start: "2026-02-09", endExclusive: "2026-02-23" }),
        expect.objectContaining({ id: "equipment-delivery", status: "pending", pending: ["endExclusive"] }),
      ],
    }) }]);
  }, 120_000);

  it("pdf-gantt-to-stages suggests vector bars on G-949 and stages only confirmed bands in one batch", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["pdf-gantt-to-stages"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    // 1 publicNote + 2 add_construction_stage steps (equipment-delivery stays pending and is skipped).
    expect(result.steps).toBe(3);
    const suggestedReport = result.report?.find((r) => r.label === "Suggested vector bars")?.value as {
      count: number; scope: string; bands: Array<{ id: string; startState: string; endState: string }>;
    };
    expect(suggestedReport.count).toBe(3);
    expect(suggestedReport.scope).toBe("unconfirmed_bar_geometry_only");
    expect(suggestedReport.bands.map((b) => [b.id, b.startState, b.endState])).toEqual([
      ["survey", "pending", "pending"],
      ["slab-pour", "pending", "pending"],
      ["equipment-delivery", "pending", "pending"],
    ]);
    const stagedReport = result.report?.find((r) => r.label === "Staged construction stages")?.value as {
      appliedCount: number; createdCount: number; skippedCount: number; endConvention: string;
      staged: Array<{ stageId: string; plannedStart: string; plannedFinish: string; predecessorId?: string; citation: { note: string } }>;
      skipped: Array<{ id: string; status: string }>;
    };
    expect(stagedReport.appliedCount).toBe(2);
    expect(stagedReport.createdCount).toBe(2);
    expect(stagedReport.skippedCount).toBe(1);
    expect(stagedReport.endConvention).toBe("exclusive");
    expect(stagedReport.staged.map((s) => [s.stageId, s.plannedStart, s.plannedFinish, s.predecessorId])).toEqual([
      ["g949-survey", "2026-02-02", "2026-02-09", undefined],
      ["g949-slab-pour", "2026-02-09", "2026-02-23", "g949-survey"],
    ]);
    expect(stagedReport.staged[0]!.citation.note).toContain("Programme issue 1 (synthetic).pdf p.1");
    expect(stagedReport.skipped).toEqual([expect.objectContaining({ id: "equipment-delivery", status: "pending" })]);
    const stages = ofKind(result.model, "construction_stage");
    expect(stages.some((s) => s.id === "g949-survey")).toBe(true);
    expect(stages.some((s) => s.id === "g949-slab-pour")).toBe(true);
    expect(stages.some((s) => s.id === "g949-equipment-delivery")).toBe(false);
  }, 120_000);

  it("budget reconciliation reports pinned line outcomes without applying anything", async () => {
    const result = await run("budget-reconciliation");
    expect(result.steps).toBe(0);
    expect(result.model.revision).toBe(0);
    expect(result.model.elements).toEqual({});
    expect(result.report).toEqual([{ label: "Budget reconciliation", value: expect.objectContaining({
      lines: expect.arrayContaining([
        expect.objectContaining({ line: "Framing", status: "within_rounding" }),
        expect.objectContaining({ line: "Lining", status: "missing_estimate" }),
        expect.objectContaining({ line: "Equipment", status: "material_difference" }),
      ]),
      overall: expect.objectContaining({ netStatus: "incomplete", difference: null }),
    }) }]);
  }, 120_000);

  it("rate-table-pricing imports a pasted rate table, lists its rejected rows, breakdown gaps and model coverage, and prices the Showcase with it, writing nothing", async () => {
    const start = freshShowcase("rate-table-pricing");
    const run = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["rate-table-pricing"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true });
    expect(run.preview?.status).toBe("reported");
    expect(run.model.revision).toBe(start.revision);
    const report = run.preview?.report as { label: string; value: unknown }[];
    expect(report.find((r) => r.label === "Rate table import")?.value).toEqual({
      rows: 9, accepted: 7, rounded: 1, digest: expect.stringMatching(/^sha384:[0-9a-f]{96}$/),
      rejected: ["row 9 (27 11 16): rate is blank", 'row 10 (26 05 19): unit "SY" isn\'t a bim-units code and isn\'t in unitSpellings'],
      spellings: ["CY → yd3", "LF → ft", "EA → ea", "SF → ft2"],
      breakdownGaps: ["22 30 00: gap 25000 minor"],
      unmatchedModelKeys: ["23 64 26", "27 05 36", "27 11 16"],
      unusedTableRows: ["row 8 (09 91 00)"],
    });
    expect(report.find((r) => r.label === "Remove the concrete rate")?.value).toMatchObject({
      code: "03 30 00", recorded: true, change: "not given",
      missing: expect.arrayContaining([expect.objectContaining({ code: "03 30 00", reason: "no_price_now" })]),
    });
    expect(report.find((r) => r.label === "Priced with the table")?.value).toMatchObject({
      coverage: "partial",
      priced: ["03 30 00 qto.volume", "05 12 00 qto.length", "22 30 00 qto.count", "23 74 00 qto.count", "26 24 00 qto.count", "26 25 00 qto.length"],
      noRate: ["23 64 26", "27 05 36", "27 11 16"],
      breakdownGaps: ["22 30 00"],
      hasBreakdownTotals: true,
      total: { currency: "USD" },
    });
  }, 300_000);

  it("estimate-arithmetic reports each arithmetic finding by source row without applying anything", async () => {
    const result = await run("estimate-arithmetic");
    expect(result.steps).toBe(0);
    expect(result.model.revision).toBe(0);
    expect(result.model.elements).toEqual({});
    expect(result.report).toEqual([{ label: "Estimate arithmetic", value: {
      status: "findings",
      counts: { amount_mismatch: 1, unit_missing: 0, negative_not_deduction: 1, possible_subtotal: 1, subtotal_mismatch: 2, malformed_classification: 0, missing_classification: 0, mixed_classification_system: 0, unknown_classification_code: 0 },
      findings: [
        { kind: "amount_mismatch", severity: "error", sourceLine: "BOQ!A12:F12" },
        { kind: "negative_not_deduction", severity: "error", sourceLine: "BOQ!A15:F15" },
        { kind: "possible_subtotal", severity: "warning", sourceLine: "BOQ!A23:F23" },
        { kind: "subtotal_mismatch", severity: "error", sourceLine: "BOQ!F16" },
        { kind: "subtotal_mismatch", severity: "error", sourceLine: "BOQ!F24" },
      ],
      subtotals: [
        { category: "03 Concrete", sourceLine: "BOQ!F16", status: "material_difference" },
        { category: "05 Metals", sourceLine: "BOQ!F24", status: "material_difference" },
      ],
    } }]);
  }, 120_000);

  it("reconcile-check-report carries each report's arithmetic beside the line standings without applying anything", async () => {
    const result = await run("reconcile-check-report");
    expect(result.steps).toBe(0);
    expect(result.model.revision).toBe(0);
    expect(result.model.elements).toEqual({});
    expect(result.report).toEqual([{ label: "Reconciled, with each report's arithmetic", value: {
      overall: "incomplete",
      lines: [
        { line: "03 Concrete / credit-rebar", status: "match", findings: [] },
        { line: "03 Concrete / footings", status: "match", findings: [] },
        { line: "03 Concrete / formwork", status: "material_difference", findings: ["negative_not_deduction"] },
        { line: "03 Concrete / slab-on-grade", status: "material_difference", findings: ["amount_mismatch"] },
        { line: "05 Metals / columns", status: "match", findings: [] },
        { line: "05 Metals / girders", status: "match", findings: [] },
        { line: "05 Metals / metals-total", status: "missing_budget", findings: ["possible_subtotal"] },
      ],
      arithmetic: { status: "findings", budget: "clean",
        estimate: { amount_mismatch: 1, unit_missing: 0, negative_not_deduction: 1, possible_subtotal: 1, subtotal_mismatch: 2, malformed_classification: 0, missing_classification: 0, mixed_classification_system: 0, unknown_classification_code: 0 } },
    } }]);
  }, 120_000);

  it("change-order-quote-check checks a quote's arithmetic beside the owner's own pricing of the same lines without applying anything", async () => {
    const result = await run("change-order-quote-check");
    expect(result.steps).toBe(0);
    expect(result.model.revision).toBe(0);
    expect(result.model.elements).toEqual({});
    expect(result.report).toEqual([{ label: "Change order quote, checked", value: {
      lines: [
        { line: "23 HVAC / chw-piping", status: "missing_budget", findings: [] },
        { line: "23 HVAC / crah-units", status: "match", findings: [] },
        { line: "26 Electrical / busway", status: "material_difference", findings: ["amount_mismatch"] },
        { line: "26 Electrical / cable-tray-credit", status: "match", findings: ["negative_not_deduction"] },
      ],
      ownerArithmetic: "clean",
      ownerNotPriced: ["+140 ft of 23 21 13 (CHW header piping) (no_rate)"],
      quoteArithmetic: { amount_mismatch: 1, unit_missing: 0, negative_not_deduction: 1, possible_subtotal: 0, subtotal_mismatch: 0, malformed_classification: 0, missing_classification: 0, mixed_classification_system: 0, unknown_classification_code: 0 },
    } }]);
  }, 120_000);

  it("design-option-brief measures existing Showcase outlines without editing", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["design-option-brief"]!, {
      repoRoot: REPO_ROOT, start: freshShowcase("design-option-brief"),
    });
    expect(result.steps).toBe(0);
    expect(result.model.elements["sheet-design-option-brief"]).toMatchObject({ kind: "sheet", number: "G-905" });
    expect(result.model.elements["sheet-design-option-brief-outline-0-0"]).toMatchObject({ shape: "polyline", closed: true });
    expect(result.model.elements["sheet-design-option-brief-outline-1-0"]).toMatchObject({ shape: "polyline", closed: true });
    expect(result.report).toMatchObject([{ label: "Native plan-outline evidence", value: { status: "measured",
      briefDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      program: [{ id: "sp-102", status: "met" }, { id: "sp-104", status: "met", shape: { area: { kind: "area", value: 50.958506 } } }],
    } }]);
  }, 120_000);

  it("site-summary-sheet prints Parcel B-1's four blocks on one sheet, withholds the amounts and proofs clean", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["site-summary-sheet"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [blocks, proof, hash] = result.report ?? [];
    expect(blocks?.value).toMatchObject([
      { block: "zoning", state: "not_set", rows: expect.arrayContaining([
        "Floor area ratio: Check model areas against parcel (unverified)",
        "Parking stalls: 42 provided (not_set)",
        "Accessible stalls: 4 (1 van) provided (computed)",
      ]) },
      { block: "yield", state: "computed" },
      { block: "cost", state: "withheld", rows: ["Total development cost: Withheld (withheld)", "Yield on cost: Withheld (withheld)", "Residual land value: Withheld (withheld)"] },
      { block: "carbon", state: "not_estimated", rows: ["Embodied carbon, A1 to A3: Not estimated (not_estimated)"] },
    ]);
    expect(proof?.value).toMatchObject({ collision: 0, note_overhang: 0, title_block_overflow: 0 });
    expect(String(hash?.value)).toMatch(/^sha384:/);
    const sheet = ofKind(result.model, "sheet").find((el) => field<string>(el, "number") === "G-011A");
    expect(sheet).toBeDefined();
    // The amounts stay in the script: nothing in the model prints a dollar figure from this pro forma.
    const notes = ofKind(result.model, "drawing_item").filter((el) => field<string>(el, "ownerId") === sheet!.id);
    expect(notes).toHaveLength(7);
    expect(JSON.stringify(notes)).not.toMatch(/\$\d/);
  }, 120_000);

  it("development-pro-forma works each stage from the drawn floors, units and stalls, and keeps the money out of the model", async () => {
    const result = await run("development-pro-forma");
    const [byStage, sources, warnings] = result.report ?? [];
    // Phase 1, by hand: 3 × 14,400 SF residential × $185 + 120 stalls × $22,000 = $10,632,000 hard.
    // Rent 48 units × $2,600 × 12 + 120 stalls × $90 × 12 = $1,627,200; less 5% and 10% vacancy, less 35% opex: NOI $1,000,584.
    // Phase 2: 9 units and 56 stalls from the assumptions; NOI $266,760 × 0.65 + $54,432 × 0.65 = $208,774.80.
    expect(byStage?.value).toMatchObject([
      { stage: "Phase 1 — Wrap and garage", gsf_sf: 64_800, units: 48, stalls: 120, noi: { minor: 100_058_400, currency: "USD" } },
      { stage: "Phase 2 — Liner and garage", gsf_sf: 18_900, units: 9, stalls: 56, noi: { minor: 20_877_480, currency: "USD" } },
    ]);
    expect(sources?.value).toEqual(expect.arrayContaining([
      "stage-pf-phase-1 residential units: model (48)", "stage-pf-phase-1 parking_garage stalls: model (120)",
      "stage-pf-phase-2 residential units: input (9)", "stage-pf-phase-2 parking_garage stalls: input (56)",
    ]));
    expect(warnings?.value).toEqual([]);
    const note = ofKind(result.model, "drawing_item").find((el) => el.id === "note-schematic-pro-forma");
    expect(JSON.stringify(note)).toContain("PLACEHOLDER ASSUMPTIONS");
    expect(JSON.stringify(note)).toContain("$1,000,584.00");
    // The assumptions live in the script: the saved floors and rooms carry areas, uses and counts, never a rate.
    const saved = JSON.stringify([...ofKind(result.model, "slab"), ...ofKind(result.model, "room")]);
    expect(saved).not.toMatch(/minor|capRate|USD/);
    expect(ofKind(result.model, "room")).toHaveLength(48);
  }, 120_000);

  it("renovation-pricing prices new work and demolition apart, and existing walls not at all", async () => {
    const result = await run("renovation-pricing");
    // The first lines are the warnings for phases put before New construction. 30 ft new at $180, 20 ft out at $35; two existing walls stay.
    const existing = ["2 × arch.wall"];
    expect(result.report?.slice(-3)).toEqual([
      { label: "Whole job", value: expect.objectContaining({ coverage: "complete", total: { minor: 610_000, currency: "USD" }, noRate: [], existing }) },
      { label: "Phase 1 only", value: expect.objectContaining({ coverage: "complete", total: { minor: 70_000, currency: "USD" }, existing }) },
      { label: "Whole job, no demolition rate", value: expect.objectContaining({ coverage: "partial", total: { minor: 540_000, currency: "USD" }, noRate: ["demolition: arch.wall"], existing }) },
    ]);
  }, 120_000);

  it("change-order-pricing prices each party's own book and names the unpriced line, without applying anything", async () => {
    const result = await run("change-order-pricing");
    expect(result.steps).toBe(0);
    expect(result.model.revision).toBe(0);
    expect(result.report).toEqual([
      { label: "Owner estimate", value: expect.objectContaining({ coverage: "partial", total: { minor: 21_328_000, currency: "USD" }, noPrice: ["+140 ft of 23 21 13 (CHW header piping)", "+1 ea of 26 24 00 to demolish (old switchboard)", "+60 ft of pipe"] }) },
      // The GC rates cold-water pipe only: 40 ft × $34 more, and the sanitary share is named.
      { label: "GC bid", value: expect.objectContaining({ coverage: "partial", total: { minor: 24_026_000, currency: "USD" }, noPrice: ["+20 ft of pipe (Sanitary)"] }) },
    ]);
  }, 120_000);

  it("pcf-linework reports three pipes, separate bore units and the skipped components (#2388)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["pcf-linework"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report?.[0]?.value).toMatchObject({
      pipes: [expect.objectContaining({ boreMm: 101.6 }), expect.objectContaining({ boreMm: 101.6 }), expect.objectContaining({ boreMm: 50.8 })],
      skipped: { ELBOW: 1, PIPE: 1 },
    });
    expect(result.report?.[1]?.value).toMatchObject({ pipes: [expect.objectContaining({ start: [-319000, 722000, 3000] }), expect.anything(), expect.anything()] });
  }, 120_000);

  it("compare-to-base withholds comparison when saved branches are unavailable (#2353)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["compare-to-base"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Options not compared", value: expect.objectContaining({ reason: "unavailable" }) }]);
  }, 120_000);

  it("compare-to-base-metrics withholds metric comparison when saved branches are unavailable (#2353 / #2262)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["compare-to-base-metrics"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Option branch metrics not compared", value: expect.objectContaining({ reason: "unavailable" }) }]);
  }, 120_000);

  it("option-review-sheet draws the four views on G-983 and says the Showcase's Main is not a saved option (#2353)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["option-review-sheet"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.report?.[0]).toEqual({ label: "Option sheet", value: expect.objectContaining({ sheet: "G-983", branch: "Main", notTied: "This run reads Main, not an option branch." }) });
    expect((result.report?.[1]?.value as { number: string }[]).map((r) => r.number)).toEqual(["101", "102", "103", "104"]);
    const sheet = Object.values(result.model.elements).find((e) => e.kind === "sheet" && (e as { number?: string }).number === "G-983");
    expect(sheet).toBeDefined();
    const placed = Object.values(result.model.elements).filter((e) => e.kind === "viewport" && (e as { sheetId?: string }).sheetId === sheet?.id);
    expect(placed.map((v) => result.model.elements[(v as { viewId: string }).viewId]?.kind === "view" ? (result.model.elements[(v as { viewId: string }).viewId] as { viewType: string }).viewType : "").sort()).toEqual(["elevation", "floor_plan", "schedule", "three_d"]);
    const note = Object.values(result.model.elements).find((e) => e.kind === "drawing_item" && (e as { ownerId?: string }).ownerId === sheet?.id);
    expect(JSON.stringify(note)).toContain("DRAFT, NOT TIED TO A SAVED OPTION");
  }, 300_000);

  it("version-delta says why it can't compare on a model server without saved versions, without applying anything (#2274)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["version-delta"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    expect(result.report).toEqual([{ label: "Version change", value: { compared: false, reason: expect.stringContaining("doesn't keep saved versions") } }]);
  }, 120_000);

  it("quantity-change-block with showcase reads the storm network's quantity change and places it as a live block on G-936 (version-delta, #2274)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["quantity-change-block"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [read] = result.report as unknown as [{ label: string; value: { notInModel: string[]; lines: { change: string; elements: string[] }[]; addedByKind: string[] } }];
    expect(read.label).toBe("Quantity change");
    expect(read.value.notInModel).toEqual([]);
    expect(read.value.addedByKind).toEqual(["4 part", "3 run_segment"]);
    expect(read.value.lines.map((l) => l.change)).toEqual(["+1 manhole", "+1 outfall", "+2 storm inlet", '+106 ft of 15" reinforced concrete pipe', '+18 ft of 18" reinforced concrete pipe']);
    const sheet = Object.values(result.model.elements).find((e) => e.kind === "sheet" && (e as { number?: string }).number === "G-936");
    expect(sheet).toBeDefined();
    const placed = Object.values(result.model.elements).find((e) => e.kind === "drawing_item" && (e as { block?: { calc?: { template?: string } } }).block?.calc?.template === "kernel.quantity_change" && e.id !== "block-g935-version-change");
    expect((placed as { block: { calc: { options: Record<string, string> } } }).block.calc.options).toEqual({ from: "Issue 1", to: "Issue 2", added: "ci-1,ci-2,smh-1,of-1,st-101-s1,st-102-s1,st-103-s1" });
  }, 120_000);

  it("change-summary-sheet builds G-936A with withheld cost by default, partial A1-A3 carbon delta, sheet-set attachment, and clean Print Proof (#2274)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["change-summary-sheet"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [summary] = result.report as unknown as [{
      label: string;
      value: {
        sheetNumber: string;
        costState: string;
        costTotal: string | null;
        carbonState: string;
        carbonTotalKgCO2e: number | null;
        unfactoredLines: string[];
        attachedSheetSet: { id: string; name: string; sheetIds: string[] };
        proofCounts: { collision: number; note_overhang: number };
      };
    }];
    expect(summary.label).toBe("Change summary");
    expect(summary.value.sheetNumber).toBe("G-936A");
    expect(summary.value.costState).toBe("withheld");
    expect(summary.value.costTotal).toBeNull();
    expect(summary.value.carbonState).toBe("partial");
    expect(summary.value.carbonTotalKgCO2e).toBeGreaterThan(0);
    expect(summary.value.unfactoredLines).toEqual(["+1 outfall"]);
    expect(summary.value.attachedSheetSet.name).toBe("Issue 2 Revised Set");
    expect(summary.value.proofCounts).toMatchObject({ collision: 0, note_overhang: 0 });
    const sheet = Object.values(result.model.elements).find((e) => e.kind === "sheet" && (e as { number?: string }).number === "G-936A");
    expect(sheet).toBeDefined();
  }, 120_000);

  it("bid-packages with showcase splits Building B into five packages, finds CRAH-1 in none, and places the live check on G-991 (#2284)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["bid-packages"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [read] = result.report as unknown as [{ label: string; value: { packages: { id: string; elements: number; unmatchedCodes: string[] }[]; inNoPackage: { elements: string[] }[]; inTwoOrMore: unknown[]; empty: string[]; namedProblems: unknown[] } }];
    expect(read.label).toBe("Bid packages");
    expect(read.value.packages.map((p) => [p.id, p.elements])).toEqual([["BP-03", 28], ["BP-05", 62], ["BP-23", 27], ["BP-26", 62], ["BP-27", 62]]);
    expect(read.value.packages.every((p) => p.unmatchedCodes.length === 0)).toBe(true);
    expect(read.value.inNoPackage.flatMap((l) => l.elements)).toEqual(["dc-crah-1"]);
    expect(read.value.inTwoOrMore).toEqual([]);
    expect(read.value.empty).toEqual([]);
    expect(read.value.namedProblems).toEqual([]);
    const sheet = Object.values(result.model.elements).find((e) => e.kind === "sheet" && (e as { number?: string }).number === "G-991");
    expect(sheet).toBeDefined();
    const placed = Object.values(result.model.elements).find((e) => e.kind === "drawing_item" && (e as { block?: { calc?: { template?: string } } }).block?.calc?.template === "kernel.bid_packages" && e.id !== "block-g990-bid-packages");
    expect((placed as { block: { calc: { options: Record<string, string> } } }).block.calc.options).toMatchObject({ "package.3.id": "BP-23", "package.3.codes": "23", "package.3.exclude": "dc-crah-1", phaseId: "phase-2-data-center" });
    expect(JSON.stringify(result.report)).not.toMatch(/USD|\$/);
  }, 120_000);

  it("bids-per-package with showcase levels two HVAC bids within BP-23: other trades are no gap there, bid B's part line is (#2284)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["bids-per-package"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    const [whole, within] = result.report as unknown as [
      { label: string; value: { gaps: number; codes: string[] } },
      { label: string; value: { package: { id: string; elements: number; unmatchedCodes: string[] }; lines: { code: string }[]; gaps: { code: string; missingIn: string[]; partialIn: string[] }[] } },
    ];
    expect(whole.label).toBe("Against the whole phase");
    expect(whole.value.codes.some((c) => !c.startsWith("23"))).toBe(true);
    expect(within.label).toBe("Within the HVAC package");
    expect(within.value.package).toEqual({ id: "BP-23", label: "HVAC", elements: 28, unmatchedCodes: [] });
    expect(within.value.lines.every((l) => l.code.startsWith("23"))).toBe(true);
    expect(within.value.gaps).toEqual([{ code: "firm:csi_2018:23 64 26", missingIn: [], partialIn: ["hvac-b"] }]);
    expect(whole.value.gaps).toBeGreaterThan(within.value.gaps.length);
  }, 120_000);

  it("bid-package-scope with showcase marks a deliberate furnish/install split, reads drawings & questions, and places G-992 (#2284)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["bid-package-scope"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [splitReport, scopeReport] = result.report as unknown as [
      { label: string; value: { deliberateSplits: { element: string; packages: string[] }[]; doubleAssigned: unknown[] } },
      { label: string; value: { package: string; splitRole: string | null; elements: number; sheets: { number: string; shown: number }[]; unshownElements: number } },
    ];
    expect(splitReport.label).toBe("Deliberate furnish/install split");
    expect(splitReport.value.deliberateSplits.length).toBe(28);
    expect(splitReport.value.doubleAssigned).toEqual([]);
    expect(scopeReport.label).toBe("Package scope bundle");
    expect(scopeReport.value.splitRole).toBe("furnish");
    expect(scopeReport.value.elements).toBe(28);
    expect(scopeReport.value.sheets.map((s) => s.number)).toEqual(["A-1147", "M-152", "M-621", "M-622"]);
    expect(scopeReport.value.unshownElements).toBe(0);
    const sheet = Object.values(result.model.elements).find((e) => e.kind === "sheet" && (e as { number?: string }).number === "G-992");
    expect(sheet).toBeDefined();
    const placed = Object.values(result.model.elements).find((e) => e.kind === "drawing_item" && (e as { block?: { calc?: { template?: string } } }).block?.calc?.template === "kernel.bid_package_scope");
    expect((placed as { block: { calc: { options: Record<string, string> } } }).block.calc.options).toMatchObject({
      "package.id": "BP-23-F",
      "package.splitRole": "furnish",
      phaseId: "phase-2-data-center",
      discipline: "mechanical",
    });
    expect(JSON.stringify(result.report)).not.toMatch(/USD|\$/);
  }, 120_000);

  it("bid-package-ledger with showcase evaluates award baseline, change orders, drift, and private pricing with 0 edits (#2284)", async () => {
    const result = await runExample(KIT_EXAMPLE_SOURCES["bid-package-ledger"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(result.steps).toBe(0);
    const [awardReport, pricingReport] = result.report as unknown as [
      { label: string; value: { package: string; status: string; approvedCOs: string[]; pendingCOs: string[]; rejectedCOs: string[]; scopeDriftLines: number } },
      { label: string; value: { currency: string; baselineMinor: number | null; approvedChangeOrdersMinor: number | null; revisedContractMinor: number | null; pendingExposureMinor: number | null } },
    ];
    expect(awardReport.label).toBe("Award & Change Orders");
    expect(awardReport.value.package).toBe("BP-23 HVAC");
    expect(awardReport.value.status).toBe("awarded");
    expect(awardReport.value.approvedCOs).toEqual(["CO-001"]);
    expect(awardReport.value.pendingCOs).toEqual(["CO-002"]);
    expect(awardReport.value.rejectedCOs).toEqual(["CO-003"]);
    expect(awardReport.value.scopeDriftLines).toBeGreaterThan(0);
    expect(pricingReport.label).toBe("Private In-Memory Valuation");
    expect(pricingReport.value.currency).toBe("USD");
    expect(pricingReport.value.approvedChangeOrdersMinor).toBe(1_280_000); // 40 ft * $320/ft = $12,800
    expect(pricingReport.value.pendingExposureMinor).toBe(2_425_000); // 1 ea * $24,250 = $24,250
    expect(pricingReport.value.revisedContractMinor).toBe((pricingReport.value.baselineMinor ?? 0) + 1_280_000);
  }, 120_000);

  it("blocking-input asks for the pad height every option waits on and ranks none, without applying anything", async () => {
    const result = await run("blocking-input");
    expect(result.steps).toBe(0);
    expect(result.model.revision).toBe(0);
    expect(result.report).toEqual([
      { label: "Ask first", value: 'Every one of the 6 results waits on "pad height". Enter it first: ranking them before it is known would mean nothing.' },
      { label: "Missing inputs", value: [{ input: "pad height", blocks: 6, of: 6 }, { input: "breaker rating", blocks: 2, of: 6 }] },
      { label: "Ranked options", value: "Not ranked: every option is waiting on the same input." },
    ]);
  }, 120_000);

  it("seismic-base-shear works the ASCE 7-22 base shear, says the S1 floor is not checked without S1, and places the live block", async () => {
    const result = await run("seismic-base-shear");
    // Hand check: Ta = 0.028 × 100^0.8 = 1.1147 s; Cs = min(1.0/8 = 0.125, 0.6/(1.1147 × 8) = 0.067283), above 0.044; V = 0.067283 × 6,000 = 403.70 kip.
    expect(result.report).toEqual([
      { label: "Seismic base shear (ASCE 7-22 §12.8)", value: { ta: "1.1147 s", t: "1.1147 s", cs: "0.067283", cs_governs: "Eq. 12.8-4", base_shear: "403.7 kip", s1_floor: "not applicable (S1 < 0.6g)", method: expect.stringMatching(/^Method 2 of ASCE 7-22 §12\.8\.1\.1/), reference_cases: 3, warnings: [] } },
      { label: "Without S1", value: [expect.stringMatching(/^Not checked: S1 was not given/)] },
    ]);
    const sheet = ofKind(result.model, "sheet").find((s) => field<string>(s, "number") === "S-791");
    expect(sheet).toBeDefined();
    const block = Object.values(result.model.elements).find((e) => e.kind === "drawing_item" && field<string>(e, "shape") === "field_block");
    expect(field<{ calc?: { template: string; options: Record<string, unknown> } }>(block, "block")?.calc).toMatchObject({ template: "struct.asce7_seismic_base_shear", options: { r: 8, r_source: "ASCE 7-22 Table 12.2-1, steel special moment frame (example value)", hn_ft: 100 } });
    const svg = sceneToSvg(buildSheetSceneFor(result.model, sheet!.id, { projectName: "Example" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("403.696");
    expect(svg).toContain("SETS CS");
  }, 120_000);

  it("seismic-vertical-distribution works ASCE 7-22 §12.8.3 forces, shears, overturning and diaphragm F_px, and places the live block", async () => {
    const result = await run("seismic-vertical-distribution");
    expect(result.report).toEqual([
      {
        label: "Seismic vertical distribution (ASCE 7-22 §12.8.3)",
        value: {
          k: "1.5",
          total_weight: "1500 kip",
          base_shear: "396 kip",
          story_forces: ["32 kip", "108 kip", "256 kip"],
          story_shears: ["396 kip", "364 kip", "256 kip"],
          overturning_moments: ["14448 kip.ft", "7168 kip.ft", "0 kip.ft"],
          base_overturning_moment: "20784 kip.ft",
          diaphragm_f_px: ["132 kip", "160 kip", "160 kip"],
          peak_f_px: "160 kip",
          reference_cases: 3,
        },
      },
      {
        label: "Without SDS and Ie",
        value: {
          f_px_kip: "not checked",
          warnings: [expect.stringMatching(/^Not checked: SDS and Ie were not given/)],
        },
      },
    ]);
    const sheet = ofKind(result.model, "sheet").find((s) => field<string>(s, "number") === "S-792");
    expect(sheet).toBeDefined();
    const block = Object.values(result.model.elements).find((e) => e.kind === "drawing_item" && field<string>(e, "shape") === "field_block");
    expect(field<{ calc?: { template: string; options: Record<string, unknown> } }>(block, "block")?.calc).toMatchObject({
      template: "struct.asce7_seismic_vertical_distribution",
      options: { base_shear_kip: 396, period_s: 1.5, sds_g: 0.8, ie: 1 },
    });
    const svg = sceneToSvg(buildSheetSceneFor(result.model, sheet!.id, { projectName: "Example" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("20,784");
    expect(svg).toContain("12.8-11");
    expect(svg).toContain("12.10-1");
  }, 120_000);

  it("lateral-wind-diaphragm-shearwall runs wind MWFRS, diaphragm shear and shear wall calcs and places live blocks", async () => {
    const result = await run("lateral-wind-diaphragm-shearwall");
    expect(result.report).toEqual([
      { label: "Wind MWFRS directional (ASCE 7-22 Ch. 27)", value: { qh_psf: 23.7, internal_pressure_psf: 3.63, max_positive_psf: 17.32, max_suction_psf: -19.04, governing_surface: "Roof (+GCpi)" } },
      { label: "Diaphragm shear", value: { end_reaction_kip: 12, unit_shear_plf: 400, max_moment_kip_ft: 180, chord_force_kip: 6, shear_utilization: 0.8, chord_utilization: null, warnings: [expect.stringMatching(/^Not checked: Chord capacity/)] } },
      { label: "Shear wall unit shear", value: { total_length_ft: 24, unit_shear_plf: 500, max_hold_down_tension_kip: 3.8, governing_segment: "SW-1", max_shear_utilization: 0.833, max_hold_down_utilization: 0.76 } },
    ]);
    const sheet = ofKind(result.model, "sheet").find((s) => field<string>(s, "number") === "S-792");
    expect(sheet).toBeDefined();
    const svg = sceneToSvg(buildSheetSceneFor(result.model, sheet!.id, { projectName: "Example" })).replace(/\u00a0/g, " ");
    expect(svg.toUpperCase()).toContain("-19.04 (+GCPI)");
    expect(svg).toContain("0.800");
    expect(svg).toContain("3.80");
  }, 120_000);

  it("geotech-bearing-settlement runs read-only and returns hand-verified bearing capacity and settlement values", async () => {
    const result = await run("geotech-bearing-settlement");
    expect(result.steps).toBe(0);
    expect(result.model.revision).toBe(0);
    expect(result.report).toEqual([
      {
        label: "General bearing capacity (Vesic)",
        value: { gamma_eff: "88.8 lb/ft3", q_ult: "14742.23 psf", q_allow: "4914.08 psf", q_net_allow: "4794.08 psf", utilization: "0.7122" },
      },
      {
        label: "Primary consolidation settlement (1D Terzaghi)",
        value: { layer_1_settlement: "2.269 in", layer_2_settlement: "1.566 in", total_settlement: "3.8351 in", utilization: "0.9588" },
      },
      {
        label: "Immediate elastic settlement",
        value: { is_factor: "1.5317", immediate_settlement: "1.0036 in", utilization: "0.8029" },
      },
      {
        label: "Omitted q_applied_psf",
        value: { utilization: "not checked", warnings: [expect.stringMatching(/^Not checked: Applied gross bearing pressure/)] },
      },
      {
        label: "Reference cases",
        value: { "struct.geo_bearing_capacity_general": 3, "struct.geo_consolidation_settlement": 3, "struct.geo_immediate_settlement": 3 },
      },
    ]);
  }, 120_000);

  it("modeled-shear-wall extracts modeled walls and openings, checks unit shear and hold-down tension, and places a live block", async () => {
    const result = await run("modeled-shear-wall");
    expect(result.report).toEqual([
      {
        label: "Single modeled wall with openings (SW-A1)",
        value: {
          openings: "2",
          segments: "3",
          counted_segments: "2",
          effective_shear_length: "13 ft",
          unit_shear: "1000 plf",
          // 5 ft pier controls: 50 kip-ft / (5 - 2 x 0.5) ft - (0.6 x 200 - 100) x 5 / 2000 kip.
          max_hold_down_tension: "12.45 kip",
          utilization: "0.8333",
          reference_cases: 5,
        },
      },
      {
        label: "Full shear line by level + axis (SW-A1 + SW-A2)",
        value: {
          walls: "2",
          counted_segments: "3",
          effective_shear_length: "25 ft",
          unit_shear: "1000 plf",
          max_overturning_moment: "120 kip.ft",
          utilization: "0.8",
        },
      },
      {
        label: "Omitted capacity (SW-A2)",
        value: {
          unit_shear: "500 plf",
          utilization: "not checked",
          warnings: [
            expect.stringMatching(/^Not checked: aspect_ratio_limit/),
            expect.stringMatching(/^Not checked: uplift_plf/),
            expect.stringMatching(/^Full segment length assumed/),
            expect.stringMatching(/^Not checked: unit_shear_capacity_plf/),
          ],
        },
      },
    ]);
    const sheet = ofKind(result.model, "sheet").find((s) => field<string>(s, "number") === "S-792");
    expect(sheet).toBeDefined();
    const block = Object.values(result.model.elements).find((e) => e.kind === "drawing_item" && field<string>(e, "shape") === "field_block");
    expect(field<{ calc?: { template: string; options: Record<string, unknown> } }>(block, "block")?.calc).toMatchObject({
      template: "struct.shear_wall_from_model",
      options: { line_shear_kip: 25, unit_shear_capacity_plf: 1250, uplift_plf: 100, dead_load_factor: 0.6, hold_down_offset_in: 6 },
    });
    const svg = sceneToSvg(buildSheetSceneFor(result.model, sheet!.id, { projectName: "Example" })).replace(/\u00a0/g, " ");
    expect(svg).toContain("1,000");
    expect(svg).toContain("SUBTRACTED HOSTED OPENINGS");
    expect(svg).toContain("CHORD FORCES");
    expect(svg).toContain("12.45");
  }, 120_000);

  it("inverse trig part formulas resolve both atan2 quadrants and known values on the model", async () => {
    const result = await run("inverse-trig-part-formulas");
    expect(result.report).toEqual([{
      label: "Resolved inverse trig formulas (degrees)",
      value: {
        "inverse-trig.atan2-q1": { atan2_angle: 45, asin_angle: 30, acos_angle: 60, atan_angle: 45 },
        "inverse-trig.atan2-q2": { atan2_angle: 135, asin_angle: 30, acos_angle: 60, atan_angle: 45 },
      },
    }]);
    const parts = ofKind(result.model, "part");
    expect(parts.map((part) => field<string>(part, "id")).sort()).toEqual(["inverse-trig.atan2-q1", "inverse-trig.atan2-q2"]);
    const type = ofKind(result.model, "part_type").find((element) => field<string>(element, "id") === "example.inverse_trig_angle_marker");
    expect(type).toBeDefined();
    expect(field<{ instanceParams: readonly { name: string; formula?: string }[] }>(type, "definition")?.instanceParams)
      .toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "atan2_angle", formula: "atan2(atan2_y, atan2_x)" }),
        expect.objectContaining({ name: "asin_angle", formula: "asin(asin_input)" }),
        expect.objectContaining({ name: "acos_angle", formula: "acos(acos_input)" }),
        expect.objectContaining({ name: "atan_angle", formula: "atan(atan2_y)" }),
      ]));
    expect(field<{ symbol: readonly { kind: string; to?: readonly unknown[] }[] }>(type, "definition")?.symbol)
      .toContainEqual(expect.objectContaining({ kind: "line", to: [{ formula: "100*cos(atan2_angle)" }, { formula: "100*sin(atan2_angle)" }] }));
  }, 120_000);

  it("deliverable-matrix: reports and places only a synthetic review sheet through the core tools", async () => {
    const result = await run("deliverable-matrix");
    expect(result.steps).toBe(3);
    expect(ofKind(result.model, "sheet").map((row) => field<string>(row, "number"))).toEqual(["G-992"]);
    expect(result.label).toBe("Show the synthetic deliverable matrix");
  }, 120_000);

  it("review-assignments: keeps the reviewer on revision 2 and moves the old answer to history", async () => {
    const result = await run("review-assignments");
    expect(result.steps).toBe(3);
    expect(ofKind(result.model, "sheet").map((row) => field<string>(row, "number"))).toEqual(["G-966"]);
    expect(result.label).toBe("Show the reviewer on the revised plan");
    const text = JSON.stringify(result.model.elements);
    expect(text).toContain("Revision 1 — accepted (lead reviewer, sample-design-team)");
    expect(text).toContain("Revision 2 — awaiting-response (lead reviewer, sample-design-team)");
    expect(text).toContain("History: revision 1 accepted on 2026-03-03 — earlier-revision");
    expect(text).toContain("History: revision 2 accepted on 2026-03-11 — delegate-not-checked");
  }, 120_000);

  it("wall-junctions CLI reports plan coverage and its repair, then a wall clear under an off-centre gable ridge", async () => {
    const out = await mkdtemp(resolve(tmpdir(), "mutinybim-example-out-"));
    try {
      const { stdout } = await runExampleCli(process.execPath, [EXAMPLE_CLI, "wall-junctions", "--out", out], { cwd: REPO_ROOT, timeout: 60_000 });
      const saved = resolve(out, "wall-junctions.model.json");
      const model = JSON.parse(await readFile(saved, "utf8")) as ModelState;
      expect(stdout).toContain(`saved: ${saved}`);
      const json = stdout.match(/^wall-junctions: report [^\n]+\n([\s\S]*)$/m)?.[1];
      expect(json).toBeDefined();
      const report = JSON.parse(json!) as { label: string; value: ClashReport }[];
      const ridgeTop = [{ atMm: 0, baseMm: 0, topMm: 4400 }, { atMm: 1500, baseMm: 0, topMm: 4550 }, { atMm: 6000, baseMm: 0, topMm: 4100 }];
      expect(report).toEqual([
        { label: "Before roof extension", value: expect.objectContaining({ total: 1, by_rule: { "wall-junction-coverage": 1 } }) },
        { label: "After roof extension", value: expect.objectContaining({ total: 0 }) },
        { label: "Wall top under the gable", value: ridgeTop },
        { label: "Off-centre gable ridge", value: expect.objectContaining({ total: 0 }) },
      ]);

      expect(ofKind(model, "wall").map(({ id }) => id).sort()).toEqual(["wall-1", "wall-gable"]);
      expect(ofKind(model, "architecture.roof").map(({ id }) => id).sort()).toEqual(["roof-full", "roof-gable"]);
      expect(ofKind(model, "determination")).toHaveLength(0);
      expect(model.elements["wall-1"]).toMatchObject({ placement: { topSurface: { to: "roof", elementId: "roof-full" } } });
      expect(report[0]?.value.findings?.[0]).toMatchObject({
        elementIds: ["roof-1", "wall-1"], message: expect.stringContaining(lengthText(8 * 304.8, "imperial")),
      });
      expect(model.elements["roof-gable"]).toMatchObject({ form: "gable" });
      expect(model.elements["wall-gable"]).toMatchObject({
        end: { x: 6000, y: 10000 }, placement: { topSurface: { to: "roof", elementId: "roof-gable" } }, bodyProfile: ridgeTop,
      });
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }, 120_000);

  it("wall-junctions adds a work note when Showcase requires strict provenance", async () => {
    const { model, report } = await runExample(KIT_EXAMPLE_SOURCES["wall-junctions"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase("wall-junctions-showcase"),
    });
    expect(model.settings.strictProvenance).toBe(true);
    expect(ofKind(model, "determination")).toContainEqual(expect.objectContaining({
      determination: expect.objectContaining({
        key: "script.change_note",
        publicNote: "Demonstrated and verified the repair for roof coverage in plan, and clearance at an off-center gable ridge.",
      }),
    }));
    expect(report?.map(({ label, value }) => label === "Wall top under the gable" ? "profile" : (value as ClashReport).total)).toEqual([1, 0, "profile", 0]);
  }, 120_000);

  it("column-head-contact saves a check and reports both edges of the post", async () => {
    const { model, report } = await run("column-head-contact");
    const rule = "struct.column_head_contact";
    const contacts = ofKind(model, rule);
    expect(contacts).toHaveLength(1);
    // Replay the script's exact selection, including its search scope in the saved report.
    const saved = evaluateClashReport(model, { ids: [contacts[0]!.id], types: ["junctions"], detail: "full", toleranceIn: 2 / 25.4 });
    expect(saved.ids).toEqual({ given: 1, match: "near" });
    expect(saved.by_rule).toEqual({ [rule]: 2 });
    expect(report).toEqual([{ label: "Post edges", value: saved }]);
  }, 120_000);

  it("column-resection re-sections a column and a tee in place and reports the refusal in words", async () => {
    const { model, report } = await run("column-resection");
    const value = report?.[0]?.value as { columns: { mark: string; section: string; sizeIn: number[] }[]; beam: { section: string; sectionName: string; widthIn: number; depthIn: number }; refused: string };
    expect(value.columns.map((c) => [c.mark, c.section, c.sizeIn])).toEqual([["C1", "PC24X24", [24, 24]], ["C2", "PC24X36", [24, 36]]]);
    expect(value.beam).toMatchObject({ section: "IT42/24", sectionName: "IT42/24", widthIn: 36, depthIn: 42 });
    expect(value.refused).toContain(`"PC99X99" isn't a section in the Structural catalogue`);
    expect(value.refused).toContain("precast columns (PC18X18");
    // The edit landed on the same element: one column carries mark C2, at its first id.
    const c2 = Object.values(model.elements).filter((el) => el.kind === "column" && (el.values as Record<string, unknown> | undefined)?.["mark"] === "C2");
    expect(c2).toHaveLength(1);
    expect(c2[0]).toMatchObject({ size: { x: 609.6, y: 914.4 } });
  }, 120_000);

  it("own-wide-flange-section draws, weighs and re-sections members from sections given with their own dimensions", async () => {
    const { model, report } = await run("own-wide-flange-section");
    const value = report?.[0]?.value as { columns: { id: string; section: string; sizeIn: number[] }[]; beam: { id: string; section: string; sizeIn: number[] }; weightLb: number; deflection: number | null; missing: string[]; refused: string };
    expect(value.columns.map((c) => [c.section, c.sizeIn])).toEqual([["DW13X58", [10, 13]], ["DW13X58", [10, 13]]]);
    expect(value.beam).toMatchObject({ section: "DW15X39", sizeIn: [7, 15] });
    // Two 9 ft 9 in. columns at 58 lb/ft and a 20 ft beam at 39 lb/ft.
    expect(value.weightLb).toBe(Math.round(2 * 9.75 * 58 + 20 * 39));
    expect(value.deflection).toBeNull();
    expect(value.missing).toEqual([expect.stringContaining('deflection omitted: section "DW15X39" was given without its moment of inertia')]);
    expect(value.refused).toContain("check the dimensions, the weight and their units");
    expect((model.elements[value.columns[1]!.id] as { values?: Record<string, unknown> }).values?.["struct.section_definition"]).toEqual(expect.stringContaining("Made-up demonstration section"));
  }, 120_000);

  it("civil-spot-elevations builds a TIN from three spots and prints them on C-111", async () => {
    const { model, report } = await run("civil-spot-elevations");
    expect(report).toEqual([{ label: "Spot TIN", value: { tin: "gs-spot-demo", spots: ["spot-demo-tc", "spot-demo-fg", "spot-demo-me"], centroidElevationMm: 30653 } }]);
    const spots = Object.values(model.elements).filter((el) => String(el.kind) === "civil.spot_elevation");
    expect(spots.map((el) => (el as unknown as { label: string; basis: string }).label).sort()).toEqual(["FG", "ME", "TC"]);
    const sheet = Object.values(model.elements).find((el) => el.kind === "sheet" && el.number === "C-111");
    if (!sheet) throw new Error("Expected the spot elevation sheet C-111");
    const svg = sceneToSvg(buildSheetSceneFor(model, sheet.id, { projectName: "Spot example" })).replace(/\u00a0/g, " ");
    for (const label of ["TC 100.50'", "FG 101.30'", "ME 99.90'"]) expect(svg).toContain(">" + label + "<");
    expect(svg.toLowerCase()).toContain("project zero");
  }, 120_000);

  it("civil-bucket-cut cuts four 3 cubic yard bites, totals their loads and draws the cut pad on C-112", async () => {
    const { model, report } = await run("civil-bucket-cut");
    const value = report?.[0]?.value as { surfaces: { id: string; haul: { bites: number; bankM3: number; loadsLow: number; loadsHigh: number }[] }[] };
    // 12 cubic yards in place is 9.17 m³ and 16.3 t: two trucks by weight and by volume.
    expect(value.surfaces.find((s) => s.id === "gs-bucket-demo")?.haul).toEqual([expect.objectContaining({ bites: 4, loadsLow: 2, loadsHigh: 2, bankM3: expect.closeTo(12 * 0.764554858, 6) })]);
    const sheet = Object.values(model.elements).find((el) => el.kind === "sheet" && el.number === "C-112");
    if (!sheet) throw new Error("Expected the bucket cut sheet C-112");
    // The uncut pad runs from 100 to 101 ft. Contours at 97 to 99 ft are the cuts.
    const svg = sceneToSvg(buildSheetSceneFor(model, sheet.id, { projectName: "Bucket example" }));
    for (const label of ["FG 97'", "FG 98'", "FG 99'"]) expect(svg).toContain(">" + label + "<");
  }, 120_000);

  it("terrain-wall-contact distinguishes a lateral gap from a low point in the grade", async () => {
    const { model, report } = await run("terrain-wall-contact");
    expect(report).toEqual([
      { label: "Contact along the first 3 m", value: { status: "checked", findings: [expect.objectContaining({
        rule: "civil.terrain_wall_contact",
        span: expect.objectContaining({ kind: "gap", fromMm: 500, toMm: 2500, distanceMm: 50 }),
      })] } },
      { label: "Grade along the last 3 m", value: { status: "checked", findings: [expect.objectContaining({
        rule: "civil.terrain_wall_grade",
        span: expect.objectContaining({ kind: "grade-low", stationMm: 4500, distanceMm: 150 }),
      })] } },
    ]);
    const junctions = evaluateClashReport(model, { types: ["junctions"] });
    expect(junctions.by_rule).toMatchObject({ "civil.terrain_wall_contact": 1, "civil.terrain_wall_grade": 1 });
    const filtered = evaluateClashReport(model, { types: ["junctions"], skipRules: ["civil.terrain_wall_grade"] });
    expect(filtered.by_rule).toHaveProperty(["civil.terrain_wall_contact"], 1);
    expect(filtered.by_rule).not.toHaveProperty(["civil.terrain_wall_grade"]);
    const hard = evaluateClashReport(model, { types: ["hard"] });
    expect(hard.by_rule).not.toHaveProperty(["civil.terrain_wall_contact"]);
    expect(hard.by_rule).not.toHaveProperty(["civil.terrain_wall_grade"]);
    const incomplete = sliceModel(model, { kinds: ["civil.terrain_wall_contact"] });
    expect(() => evaluateClashReport(model, { types: ["junctions"] }, [], incomplete)).toThrow(/reads.kinds/);
  }, 120_000);

  it("site-dem-grid retains the full C-001 fixture and labels the proposed TIN", async () => {
    const { model, report } = await run("site-dem-grid");
    expect(report).toMatchObject([{ value: { pointCount: 441, peakM: 76, coarsePeakM: 54, missedRiseM: 22 } }]);
    const surface = model.elements["dem-ridge-fixture"];
    expect(surface).toMatchObject({ role: "proposed", name: expect.stringContaining("Synthetic DEM") });
    expect(field<unknown[]>(surface!, "points")).toHaveLength(441);
    expect(field<unknown[]>(surface!, "faces")).toHaveLength(800);
  }, 120_000);

  it("site-aerial-drape anchors the credited aerial and switches it on under the C-001 plan", async () => {
    const { model, report } = await run("site-aerial-drape");
    const site = ofKind(model, "site")[0];
    const drape = field<{ imageryDrape?: { uri: string; attribution?: string; license?: string } }>(site, "visualContext");
    expect(drape?.imageryDrape?.uri).toMatch(/^data:image\/jpeg;base64,/);
    expect(drape?.imageryDrape).toMatchObject({ license: "public-domain", attribution: expect.stringContaining("NAIP") });
    const plan = ofKind(model, "view").find((v) => field<string>(v, "name") === "Site Context - Aerial");
    expect(field<Record<string, unknown>>(plan, "props")?.siteImagery).toEqual({ show: true, opacityPct: 70, halftone: true });
    expect(ofKind(model, "sheet").map((s) => field<string>(s, "number"))).toContain("C-001");
    expect(report?.find((r) => r.label === "Plan settings")?.value).toEqual({ opacityPct: 70, halftone: true });
  }, 120_000);

  it("landscape-amenity-deck places the landscape library at real size, lit at dusk, with nothing passing through anything", async () => {
    const { model, report } = await run("landscape-amenity-deck");
    const parts = ofKind(model, "part");
    const types = new Set(parts.map((p) => field<string>(p, "typeId")));
    expect(parts).toHaveLength(23);
    expect([...types].every((t) => t?.startsWith("builtin:civil-"))).toBe(true);
    expect(types.size).toBe(17);
    expect(ofKind(model, "slab").some((s) => field<Record<string, unknown>>(s, "values")?.["material.id"] === "civil.groundcover")).toBe(true);
    const glow = report?.find((r) => r.label === "Dusk materials")?.value as { id: string }[];
    expect(glow.map((m) => m.id)).toEqual(expect.arrayContaining(["civil.uplight_2700k", "civil.uplight_3000k", "civil.string_light_bulb", "civil.pool_light", "civil.fire_glow"]));
    // Crowns clear each other, the seated figure sits on the bench, the pool light stands on the wall face.
    const clashes = evaluateClashReport(model, { types: ["hard", "self"], detail: "full" });
    expect((clashes.findings ?? []).map((f) => f.message)).toEqual([]);
    expect(clashes.total).toBe(0);
  }, 120_000);

  it("water-features puts each water material on a slab whose top is the water line, over its basin floor", async () => {
    const { model, report } = await run("water-features");
    const slabs = ofKind(model, "slab");
    const byMark = (mark: string) => slabs.find((s) => field<Record<string, unknown>>(s, "values")?.mark === mark);
    const top = (s: BimElement | undefined) => field<{ offsetMm: number }>(s, "placement")?.offsetMm;
    const material = (s: BimElement | undefined) => field<Record<string, unknown>>(s, "values")?.["material.id"];
    expect(material(byMark("POOL WATER"))).toBe("civil.water_pool");
    expect(material(byMark("FOUNTAIN WATER"))).toBe("civil.water_fountain");
    expect(material(byMark("POND WATER"))).toBe("civil.water_pond");
    for (const mark of ["POOL WATER", "FOUNTAIN WATER", "POND WATER"]) expect(byMark(mark)).toMatchObject({ classId: "civil.water_body" });
    expect(byMark("POOL DECK")).toMatchObject({ classId: "civil.site_surface" });
    expect(byMark("POOL FLOOR")).toMatchObject({ classId: "civil.basin_base" });
    // Generic site objects with explicit ObjectType labels, never IfcSlab floors.
    const { text } = exportIfc({ model, project: { id: "water", name: "Water", number: "01" }, timeStamp: "2026-01-01T00:00:00Z" });
    const file = readStep(text);
    expect(danglingReferences(file)).toEqual([]);
    expect(entityCounts(file).IFCSLAB ?? 0).toBe(0);
    const objects = [...file.entities.values()].filter((e) => e.type === "IFCGEOGRAPHICELEMENT");
    expect(objects).toHaveLength(8);
    expect(objects.filter((e) => e.args[4]?.kind === "string" && e.args[4].value === "WATER_BODY")).toHaveLength(3);
    // Pool: water line 6 in. under the deck, 4'-6" of water down to the tiled floor 5'-0" down.
    expect(top(byMark("POOL WATER"))).toBeCloseTo(-152.4, 1);
    expect(field<number>(byMark("POOL WATER"), "thickness")).toBeCloseTo(1371.6, 1);
    expect(top(byMark("POOL FLOOR"))).toBeCloseTo(-1524, 1);
    const materials = report?.find((r) => r.label === "Water materials")?.value as { id: string; supportsPlacement: boolean; ripples: string }[];
    expect(materials.every((m) => m.supportsPlacement === false)).toBe(true);
    expect(materials.find((m) => m.id === "civil.water_fountain")?.ripples).toBe("agitated");
    expect(materials.map((m) => m.id).sort())
      .toEqual(["civil.water_fountain", "civil.water_pond", "civil.water_pool", "civil.water_retention"]);
  }, 120_000);

  it("terrain-wall-contact asks for the omitted wall openings in a partial model read", async () => {
    const source = KIT_EXAMPLE_SOURCES["terrain-wall-contact"]!.replace('"wall", "opening"', '"wall"');
    const { report } = await runExample(source, { repoRoot: REPO_ROOT, start: freshShowcase("terrain-wall-partial") });
    for (const { value } of report ?? []) {
      expect(value).toEqual({ status: "unavailable", reason: expect.stringContaining("opening") });
    }
    expect(report).toHaveLength(2);
  }, 120_000);

  it("wall-end-attachments reports a broken tee until its saved attachment is cleared", async () => {
    const { model, report } = await run("wall-end-attachments");
    expect(report).toEqual([
      { label: "Joined tee", value: expect.objectContaining({ total: 0 }) },
      { label: "After thinning the main wall", value: expect.objectContaining({ total: 1, by_rule: { "wall-end-junction": 1 } }) },
      { label: "After accepting the gap", value: expect.objectContaining({ total: 0 }) },
    ]);
    const finding = (report?.[1]?.value as ClashReport).findings?.[0];
    expect(finding).toMatchObject({ elementIds: expect.arrayContaining(["tee-main-1", "tee-partition-1"]) });
    expect(model.elements["tee-partition-1"]).toMatchObject({ start: { x: 2000, y: 100 } });
  }, 120_000);

  it("wall-floor-junctions reports a stale wall base and saves the restored 40 mm slab offset", async () => {
    const { model, report } = await run("wall-floor-junctions");
    expect(report).toEqual([
      { label: "Before raising the slab", value: expect.objectContaining({ total: 0 }) },
      { label: "After raising the slab", value: expect.objectContaining({ total: 1, by_rule: { "wall-floor-junction-clearance": 1 } }) },
      { label: "After correcting the wall head", value: expect.objectContaining({ total: 0 }) },
    ]);
    const mismatch = (report?.[1]?.value as ClashReport).findings?.[0];
    if (!mismatch || !("at" in mismatch)) throw new Error("Expected the full wall-base finding");
    expect(mismatch.elementIds).toEqual(["junction-slab", "junction-slab-wall"]);
    expect(mismatch.message).toContain(`${lengthText(110, "imperial")} below the slab top`);
    expect(mismatch.message).toContain(`planned ${lengthText(40, "imperial")} above`);
    expect(mismatch.at.z_ft * 304.8).toBeCloseTo(1040, 2);
    expect(model.elements["junction-slab-wall"]).toMatchObject({ height: 2810, placement: {
      startOffsetMm: 1190, endOffsetMm: 1190, baseSurface: { to: "floor", elementId: "junction-slab", offsetMm: 40 },
    } });
    expect(model.elements["junction-slab-level"]).toMatchObject({ elevationMm: 1150 });
  }, 120_000);

  it("wall-top-slab-clearance reports the lowered underside and restores the designed head clearance", async () => {
    const { model, report } = await run("wall-top-slab-clearance");
    expect(report).toEqual([
      { label: "Before lowering the slab", value: expect.objectContaining({ total: 0 }) },
      { label: "After lowering the slab", value: expect.objectContaining({ total: 1, by_rule: { "wall-top-slab-clearance": 1 } }) },
      { label: "After restoring the slab", value: expect.objectContaining({ total: 0 }) },
    ]);
    const mismatch = (report?.[1]?.value as ClashReport).findings?.[0];
    if (!mismatch || !("at" in mismatch)) throw new Error("Expected the full wall-top finding");
    expect(mismatch.elementIds).toEqual(["slab-head-slab", "slab-head-wall-1"]);
    expect(mismatch.message).toContain(`${lengthText(100, "imperial")} above the slab underside`);
    expect(mismatch.message).toContain(`${lengthText(120, "imperial")} too high, planned ${lengthText(20, "imperial")} below`);
    expect(mismatch.at.z_ft * 304.8).toBeCloseTo(3780, 2);
    expect(model.elements["slab-head-wall-1"]).toMatchObject({ height: 100, placement: {
      topSurface: { to: "structure", elementId: "slab-head-slab", offsetMm: -20 },
    } });
    expect(model.elements["slab-head-slab-level"]).toMatchObject({ elevationMm: 4000 });
  }, 120_000);

  it("wall-top-structure-gap reports the slots under the slab and the roof, not the wall under the tee, and clears them by attaching the tops", async () => {
    const { model, report } = await run("wall-top-structure-gap");
    const rule = "wall-top-structure-gap";
    expect(report).toEqual([
      { label: "Before: tops tied to Level 2", value: expect.objectContaining({ total: 2, by_rule: { [rule]: 2 } }) },
      { label: "With a 3 in. allowance", value: [expect.stringContaining("Wall P-2 stops")] },
      { label: "After: tops attached to the structure above", value: expect.objectContaining({ total: 0 }) },
    ]);
    // Three stations on each 10 ft wall; the first, 1/6 of the way along, is reported.
    const found = (report?.[0]?.value as ClashReport).findings ?? [];
    expect(found.map((f) => [f.elementIds, f.message])).toEqual([
      [["gap-p-1-1", "gap-slab"], `Wall P-1 stops ${lengthText(2 * 25.4, "imperial")} short of the underside of slab S-1 over it, ${lengthText(10 * 304.8 / 6, "imperial")} from its start. Attach its top to the structure above.`],
      [["gap-p-2-1", "gap-roof"], `Wall P-2 stops ${lengthText(10 * 25.4, "imperial")} short of the underside of roof R-1 over it, ${lengthText(10 * 304.8 / 6, "imperial")} from its start. Attach its top to the structure above.`],
    ]);
    // Attached, each top runs to the underside it was short of: the slab's (Level 2 less 8 in.) and the roof's (Level 2).
    const level2 = Object.values(model.elements).find((e) => e.kind === "level" && e.name === "Level 2");
    if (level2?.kind !== "level") throw new Error("Expected Level 2");
    expect(model.elements["gap-p-1-1"]).toMatchObject({ height: Math.round(level2.elevationMm - 8 * 25.4), placement: { topSurface: { to: "structure" } } });
    expect(model.elements["gap-p-2-1"]).toMatchObject({ height: Math.round(level2.elevationMm), placement: { topSurface: { to: "structure" } } });
    // P-3 under the tee keeps its tied top.
    expect(model.elements["gap-p-3-1"]).toMatchObject({ height: Math.round(level2.elevationMm - 10 * 25.4), placement: { topLevelId: level2.id } });
  }, 120_000);

  it.each(["pipe clearance", "nominal pipe diameter"])("%s finds the coordination check", (query) => {
    expect(searchReference(query, 5).map(hit => hit.name)).toContain("checks.clashes");
  });

  it("ceiling-crossings reports the ladder through the ceiling and the VAV box below it, and nothing once both are fixed", async () => {
    const { report } = await run("ceiling-crossings");
    expect(report).toEqual([
      { label: "As drawn", value: expect.objectContaining({ total: 2, by_rule: { "ceiling-no-opening": 2 }, by_severity: { error: 0, warning: 2, info: 0 } }) },
      { label: "Both fixed", value: expect.objectContaining({ total: 0 }) },
    ]);
    expect(((report?.[0]?.value as ClashReport).findings ?? []).map((f) => f.message).sort()).toEqual([
      "L-1 passes through ceiling crossing-ceiling at 9'-0\" with no opening: it needs one at least 1'-8\" x 0'-2 1/2\"",
      "VAV-1 goes above the ceiling, but hangs 0'-3\" below ceiling crossing-ceiling at 9'-0\"",
    ]);
  }, 120_000);

  it("equipment-service-space reports the unit between trusses and the ceiling through filter access, and nothing once both are fixed", async () => {
    const { report } = await run("equipment-service-space");
    expect(report).toEqual([
      { label: "As drawn", value: expect.objectContaining({ total: 2, by_rule: { "equipment-service-space": 2 } }) },
      { label: "Both fixed", value: expect.objectContaining({ total: 0 }) },
    ]);
    const messages = ((report?.[0]?.value as ClashReport).findings ?? []).map((f) => f.message).join("\n");
    expect(messages).toContain(`AH-1 has no clear 2'-6" x 2'-6" service space beside or below it`);
    expect(messages).toContain("cuts through AH-2's filter access");
  });

  it("shell-crossings reports the ceiling through the roof, the truss through the brick and the tray through the sloped wall, and nothing once all three are fixed", async () => {
    const { report } = await run("shell-crossings");
    expect(report).toEqual([
      { label: "As drawn", value: expect.objectContaining({ total: 3, by_rule: { "ceiling-through-roof": 1, "clash-hard": 2 } }) },
      { label: "All three fixed", value: expect.objectContaining({ total: 0 }) },
    ]);
    const messages = ((report?.[0]?.value as ClashReport).findings ?? []).map((f) => f.message).join("\n");
    expect(messages).toContain("Ceiling shell-ceiling comes out through roof R-1");
    expect(messages).toMatch(/CT-1 passes .* into wall/);
    expect(messages).toContain(`T-1 runs through exterior wall BRICK, ${lengthText(20 * 25.4, "imperial")} past its outside face`);
  }, 120_000);

  it("indoor-deck-envelope leaves the deck and doors in a tall hall alone, and asks for an attic floor's layers until it has them", async () => {
    const { report } = await run("indoor-deck-envelope");
    expect(report).toEqual([
      { label: "Deck open to the hall", value: [] },
      { label: "Under an attic", value: [{ ids: [expect.any(String)], message: expect.stringContaining("under a roof with no room drawn between them, is missing material.layer_set") }] },
      { label: "Attic floor with its layers", value: [] },
    ]);
    // On the Showcase: the preview reads A-205's three bays, and the model keeps no rooms there.
    const { createShowcaseDemoModel } = await import("@permitzip/bim-first-party/seed");
    const { INDOOR_DECKS_FINDINGS } = await import("../../bim-first-party/src/seed/showcase-indoor-decks");
    const showcase = await runScriptThroughCoreTools(createShowcaseDemoModel("indoor-decks"), KIT_EXAMPLE_SOURCES["indoor-deck-envelope"] ?? "", { repoRoot: REPO_ROOT, apply: false, values: { showcase: true } });
    const rows = (showcase.preview?.report as { value: { ids: string[]; message: string }[] }[])[0]?.value ?? [];
    expect(rows.map((row) => row.ids[0]).sort()).toEqual(INDOOR_DECKS_FINDINGS.map(([id]) => id).sort());
    expect(showcase.model.elements["a205-room-1"]).toBeUndefined();
    expect(searchReference("attic floor thermal data", 5).map((hit) => hit.name)).toContain("checks.clashes");
  }, 120_000);

  it("structural-frame-parts: a frame of generic parts reports 22 hard clashes, and one once equipment.setClass classes it as structure", async () => {
    const { report, model } = await run("structural-frame-parts");
    expect(report?.[0]).toEqual({ label: "Frame as generic parts", value: { hardClashes: 22, againstWalls: 12 } });
    expect(report?.[1]).toMatchObject({
      label: "Frame classed as structure",
      value: {
        classId: "struct.framing_part",
        classed: ["BP-1", "BP-2", "BP-3", "BP-4", "BR-1", "BR-2", "FC-1", "FC-2", "FC-3", "FC-4"],
        // The duct through the brace rod is still found; the columns and plates in their walls and the frame's own joints are not.
        hardClashes: [{ between: ["BR-1", "SA-HIGH"], message: expect.stringMatching(/^SA-HIGH .* passes .* into BR-1/) }],
        clear: ["BP-1", "BP-2", "BP-3", "BP-4", "BR-2", "FC-1", "FC-2", "FC-3", "FC-4", "SA-LOW"],
      },
    });
    expect(ofKind(model, "part").map((p) => field<string>(p, "classId"))).toEqual(Array(10).fill("struct.framing_part"));
  }, 120_000);

  it("structural-visual-assets: a bay of parts drawn in detail at their own sizes, and a detail that doesn't fit refused", async () => {
    const { report, model } = await run("structural-visual-assets");
    const value = (label: string) => report?.find((r) => r.label === label)?.value;
    expect(value("Placed")).toMatchObject({ parts: 15, joists: 5 });
    expect(value("Structural pieces by category")).toMatchObject({
      "Dimensional lumber": 22, Trusses: 5, "Connection hardware": 14,
      Masonry: 8, Reinforcement: 5, "Cold-formed steel": 7,
    });
    expect(value("Refused")).toMatch(/can't show "Post cap"/);
    expect(ofKind(model, "part")).toHaveLength(15);
  }, 120_000);

  it("wood-trusses: nine trusses and a two-ply girder from their drawings, and every truss follows a revised web", async () => {
    const { report, model } = await run("wood-trusses");
    expect(report?.find((r) => r.label === "T1")?.value).toMatchObject({ placed: 9, check: [], members: { W2: expect.stringMatching(/^2x6/) } });
    expect(ofKind(model, "part").map((p) => field<string>(p, "classId"))).toEqual(Array(10).fill("struct.wood_truss"));
  }, 120_000);

  it("wood-trusses runs on the Showcase as shipped, and its trusses stay out of the S-606 schedule", async () => {
    const { model } = await runExample(KIT_EXAMPLE_SOURCES["wood-trusses"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const trusses = (name: string) => {
      const view = ofKind(model, "view").find((v) => field<string>(v, "name") === name);
      if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`No schedule named ${name}`);
      const rows = openScheduleWithFallback(model, view.props.scheduleV2, { viewId: view.id, revision: model.revision }).rows();
      return rows.rowElementIds?.map((ids) => ids.length);
    };
    expect(trusses("Wood Truss Schedule")).toEqual([9, 1]);
    expect(trusses("Example truss schedule")).toEqual([9, 1]);
  }, 120_000);

  it("hollow-metal-opening: one change to the wall moves the placed door, the frame apart and every flat blank", async () => {
    const { report, model } = await run("hollow-metal-opening");
    expect(report?.find((r) => r.label.startsWith("One change"))?.value).toEqual({
      before: { depth: 154, throat: 128, blank: 295.75, hole: "991 x 2182" }, after: { depth: 220, throat: 194, blank: 361.75, hole: "991 x 2182" },
    });
    expect(ofKind(model, "part")).toHaveLength(28);
    expect(ofKind(model, "opening")).toHaveLength(1);
  }, 120_000);

  it("from-scratch-to-shop-drawings, then change-the-wall: nothing clashes on either side of the change, and the frame, the blanks and the drawing agree", async () => {
    const built = await run("from-scratch-to-shop-drawings");
    const says = (from: ExampleRun["report"], label: string) => from?.find((r) => r.label.startsWith(label))?.value;
    expect(says(built.report, "Does the steel connect?")).toEqual({ findings: 0, says: [] });
    expect(says(built.report, "Whole-model check")).toEqual({ by_rule: {}, by_severity: { error: 0, warning: 0, info: 0 } });
    expect(ofKind(built.model, "sheet").map((sheet) => field<string>(sheet, "number")).sort()).toEqual(["A-101", "HM-101", "S-101"]);
    // The door's front view shows fine detail and no level lines.
    const front = field<{ hiddenElementIds?: string[]; detailLevel?: string }>(built.model.elements["shop-door-front"], "props");
    expect(front?.hiddenElementIds?.map((id) => built.model.elements[id]?.kind)).toEqual(["level", "level"]);
    expect(front?.detailLevel).toBe("fine");
    // A cut list counts what is laid flat, so every piece of the frame must be there.
    expect(ofKind(built.model, "part").filter((part) => part.id.startsWith("shop-flat-"))).toHaveLength(26);
    const steel = says(built.report, "Steel list") as { mark: string }[];
    expect(steel.map(({ mark }) => mark)).toEqual(["B1", "B1", "B2", "B2", "C1", "C1", "C1", "C1", "G1", "G1"]);

    const otherDimension = `import { defineScript, drafting, units } from "@permitzip/bim-script";
      export default defineScript({kind:"edit", reads:{all:true}, parameters:{}, run(ctx){
        drafting.dimension(ctx,{id:"unrelated-nearby-depth",view:"shop-jamb",from:{x:units.mm(2700),y:units.mm(-40)},to:{x:units.mm(2700),y:units.mm(40)},kind:"linear",direction:"vertical",prefix:"DEPTH "});
      }});`;
    const unrelated = await runScriptThroughCoreTools(built.model, otherDimension, { repoRoot: REPO_ROOT, apply: true });
    const changed = await runScriptThroughCoreTools(unrelated.model, KIT_EXAMPLE_SOURCES["change-the-wall"] ?? "", { repoRoot: REPO_ROOT, apply: true, values: { wall: 0.19 } });
    expect(changed.model.elements["unrelated-nearby-depth"]).toEqual(unrelated.model.elements["unrelated-nearby-depth"]);
    const report = changed.preview?.report as ExampleRun["report"];
    expect(says(report, "HM-26")).toEqual({ before: { throat: 128, depth: 154, blank: 295.75 }, after: { throat: 194, depth: 220, blank: 361.75 }, walls: 4 });
    expect(says(report, "The check, with only the wall changed")).toEqual([expect.stringMatching(/throat of 5\.039".*7\.48" thick/)]);
    expect(says(report, "The check, with the frame worked again")).toBe("Nothing found.");
    expect((says(report, "Cut list, what changed") as { is: string }[]).map((line) => line.is.split(",")[0])).toEqual(["1 x HM-26-HJ", "1 x HM-26-SJ", "1 x HM-26-HD", "8 x HM-26-A1", "2 x HM-26-A2"]);
    const at = (id: string) => field<{ x: number; y: number }>(changed.model.elements[id], "position");
    expect(at("shop-door")).toEqual({ x: 2438.4, y: -110 });
    for (const [name, size] of [["wall", 190], ["throat", 194], ["depth", 220]] as const) {
      const [from, to] = field<readonly { y: number }[]>(changed.model.elements[`shop-jamb-${name}`], "points") ?? [];
      expect((to?.y ?? 0) - (from?.y ?? 0)).toBeCloseTo(size, 6);
    }
    expect(evaluateClashReport(changed.model, { scope: "all" }).total).toBe(0);
  }, 240_000);

  it("change-the-wall leaves a nearby frame outside the original wall alone", async () => {
    const built = await run("from-scratch-to-shop-drawings");
    // The throat center is 80 mm from the wall axis, between the old and new half widths (62 and 95 mm).
    const source = `import { building, equipment, defineScript, units } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
        const level = ctx.model.levels().find(l => l.name === "Level 1").id;
        const frame = building.hollowMetalFrame(ctx, { id: "next-frame", mark: "HM-27", wall: units.mm(124) });
        equipment.place(ctx, { id: "next-door", level, type: frame.opening, mark: "HM-27", rotationDeg: 0, at: { x: units.ft(16), y: units.mm(3) } });
      }});`;
    const added = await runScriptThroughCoreTools(built.model, source, { repoRoot: REPO_ROOT, apply: true });
    expect(added.ok).toBe(true);
    const changed = await runScriptThroughCoreTools(added.model, KIT_EXAMPLE_SOURCES["change-the-wall"] ?? "", { repoRoot: REPO_ROOT, apply: true, values: { wall: 0.19 } });
    expect(changed.ok).toBe(true);
    expect(changed.model.elements["shop-wall-1"]).toMatchObject({ thickness: 190 });
    expect(changed.model.elements["next-door"]).toEqual(added.model.elements["next-door"]);
    expect(changed.model.elements["next-frame"]).toEqual(added.model.elements["next-frame"]);
  }, 240_000);

  it("change-the-wall refuses a manually chained shop dimension without saving anything", async () => {
    const built = await run("from-scratch-to-shop-drawings");
    const depth = built.model.elements["shop-jamb-depth"];
    if (depth?.kind !== "drawing_item" || !depth.dim || !depth.points[1]) throw new Error("Missing shop dimension");
    const last = depth.points[1];
    const edited = { ...built.model, elements: { ...built.model.elements, [depth.id]: { ...depth,
      points: [...depth.points, { x: last.x, y: last.y + 5 }], dim: { ...depth.dim, chain: "continuous" as const } } } };
    const result = await runScriptThroughCoreTools(edited, KIT_EXAMPLE_SOURCES["change-the-wall"] ?? "", { repoRoot: REPO_ROOT, apply: true, values: { wall: 0.19 } });
    expect(result.preview).toMatchObject({ status: "stopped" });
    expect(result.model).toEqual(edited);
  }, 240_000);

  it.each([false, true])("change-the-wall redraws HM-26 when a different frame is selected (joined wall: %s)", async (joined) => {
    const built = await run("from-scratch-to-shop-drawings");
    const source = `import { building, equipment, defineScript, units } from "@permitzip/bim-script";
      export default defineScript({kind:"layout", reads:{all:true}, parameters:{},run(ctx){
        const level=ctx.model.levels().find(l=>l.name==="Level 1").id;
        const frame=building.hollowMetalFrame(ctx,{id:"next-frame",mark:"HM-27",wall:units.mm(124)});
        building.wallOpening(ctx,{id:"next-hole",wall:"shop-wall-${joined ? 2 : 1}",along:units.ft(${joined ? 8 : 16}),width:frame.holeWidth,height:frame.holeHeight,sill:units.mm(0)});
        equipment.place(ctx,{id:"next-door",level,type:frame.opening,mark:"HM-27",rotationDeg:${joined ? 90 : 0},at:{x:${joined ? 'units.mm(7315.2+units.in_(frame.wallCenter,"mm"))' : 'units.ft(16)'},y:${joined ? 'units.ft(8)' : 'units.mm(-units.in_(frame.wallCenter,"mm"))'}}});
      }});`;
    const added = await runScriptThroughCoreTools(built.model, source, { repoRoot: REPO_ROOT, apply: true });
    expect(added.ok).toBe(true);
    const changed = await runScriptThroughCoreTools(added.model, KIT_EXAMPLE_SOURCES["change-the-wall"] ?? "", { repoRoot: REPO_ROOT, apply: true, values: { wall: 0.19, door: "HM-27" } });
    expect(changed.ok).toBe(true);
    for (const [name, size] of [["wall", 190], ["throat", 194], ["depth", 220]] as const) {
      const [from, to] = field<readonly { y: number }[]>(changed.model.elements[`shop-jamb-${name}`], "points") ?? [];
      expect((to?.y ?? 0) - (from?.y ?? 0)).toBeCloseTo(size, 6);
    }
  }, 240_000);

  it("from-scratch-to-shop-drawings refuses a stale thickness between staged door and blanks", async () => {
    const source = KIT_EXAMPLE_SOURCES["from-scratch-to-shop-drawings"] ?? "";
    let model = starterModel("staged-shop-wall");
    for (const step of ["ground", "shell", "door"]) {
      const result = await runScriptThroughCoreTools(model, source, { repoRoot: REPO_ROOT, apply: true, values: { step, wall: 0.19 } });
      expect(result.ok).toBe(true);
      model = result.model;
    }
    const changed = await runScriptThroughCoreTools(model, source, { repoRoot: REPO_ROOT, apply: true, values: { step: "blanks" } });
    expect(changed.preview).toMatchObject({ status: "stopped" });
    expect(changed.model).toEqual(model);
    const right = await runScriptThroughCoreTools(model, source, { repoRoot: REPO_ROOT, apply: true, values: { step: "blanks", wall: 0.19 } });
    expect(right.ok).toBe(true);
    expect(right.model.elements["shop-frame"]).toEqual(model.elements["shop-frame"]);
    expect(ofKind(right.model, "part").filter((part) => part.id.startsWith("shop-flat-"))).toHaveLength(26);
  }, 240_000);

  it("change-the-wall ignores a raised parapet with the same plan as the shop wall", async () => {
    const built = await run("from-scratch-to-shop-drawings");
    const source = `import { building, defineScript, units } from "@permitzip/bim-script";
      export default defineScript({kind:"layout", reads:{all:true}, parameters:{},run(ctx){
        const level=ctx.model.levels().find(l=>l.name==="Level 1").id;
        building.wall(ctx,{id:"raised-parapet",level,from:{x:units.ft(0),y:units.ft(0)},to:{x:units.ft(24),y:units.ft(0)},thickness:units.mm(124),base:{offset:units.ft(12)},height:units.ft(2)});
      }});`;
    const added = await runScriptThroughCoreTools(built.model, source, { repoRoot: REPO_ROOT, apply: true });
    expect(added.ok).toBe(true);
    const changed = await runScriptThroughCoreTools(added.model, KIT_EXAMPLE_SOURCES["change-the-wall"] ?? "", { repoRoot: REPO_ROOT, apply: true, values: { wall: 0.19 } });
    expect(changed.ok).toBe(true);
    expect(field<number>(changed.model.elements["shop-wall-1"], "thickness")).toBe(190);
    expect(field<number>(changed.model.elements["raised-parapet-1"], "thickness")).toBe(124);
  }, 240_000);

  it.each(["steel frame parts clash with the wall they stand in", "mark a part as structure"])("%s finds equipment.setClass or its example", (query) => {
    expect(searchReference(query, 5).map(hit => hit.name).some((name) => name === "equipment.setClass" || name === "structural-frame-parts")).toBe(true);
  });

  it("clashes-near-ids finds the crossing at the new pipes and not the one between them (#1240)", async () => {
    const { report } = await run("clashes-near-ids");
    const [west, east] = report?.[0]?.value as string[];
    const near = report?.[1]?.value as { rule: string; elements: string[] }[];
    expect(near).toHaveLength(1);
    expect(near[0]).toMatchObject({ rule: "clash-hard", elements: expect.arrayContaining([west]), message: expect.stringContaining("nominal pipe diameter") });
    expect(near[0]?.elements).not.toContain(east);
    expect(report?.slice(2)).toEqual([
      { label: "Report near the new pipes", value: expect.objectContaining({ scope: "all", total: 1, by_rule: { "clash-hard": 1 }, ids: { match: "near", given: 2 } }) },
      { label: "Clashes the new pipes are in", value: [near[0]?.elements] },
      { label: "Whole model", value: expect.objectContaining({ total: 2, by_rule: { "clash-hard": 2 } }) },
    ]);
  }, 120_000);

  it("design-options-side-by-side compares energy, quantities, first cost, embodied carbon and annual maintenance from one revision and says why a column isn't compared (#2262)", async () => {
    const { report, model, label } = await run("design-options-side-by-side");
    const table = report?.find((r) => r.label === "Design options side by side")?.value as {
      basis: { revision: number; overlayDigests: Record<string, string> };
      rows: {
        option: string;
        euiKbtuFt2: number | string;
        firstCost: string;
        costDelta: string;
        embodiedCarbonKg: number | string;
        carbonDeltaKg: number | string;
        annualMaintenance: string;
        maintenanceDelta: string;
        changed: number;
        notCompared: string[];
      }[];
      rankedBy: { energy: string[]; cost: string[]; carbon: string[]; maintenance: string[] };
    };
    expect(table.rows.map((r) => [r.option, r.firstCost, r.costDelta, r.embodiedCarbonKg, r.carbonDeltaKg, r.annualMaintenance, r.maintenanceDelta, r.changed])).toEqual([
      ["Baseline", "$2,550", "$0", 420, 0, "$195/yr", "$0/yr", 0],
      ["Triple glazing", "$3,750", "$1,200", 630, 210, "$135/yr", "$-60/yr", 3],
      ["Special window", "not compared", "not compared", "not compared", "not compared", "not compared", "not compared", 3],
    ]);
    expect(table.rows.every((r) => typeof r.euiKbtuFt2 === "number")).toBe(true);
    // Triple glazing uses less energy and less annual maintenance than double, at higher first cost and embodied carbon; special window is ranked on energy only.
    expect(table.rankedBy.energy[table.rankedBy.energy.length - 1]).toBe("baseline");
    expect(table.rankedBy.cost).toEqual(["baseline", "triple"]);
    expect(table.rankedBy.carbon).toEqual(["baseline", "triple"]);
    expect(table.rankedBy.maintenance).toEqual(["triple", "baseline"]);
    expect(table.rows[2]?.notCompared).toEqual([
      "cost: The option changes lines the price book can't price: Special glazed window (3, no rate).",
      "carbon: The option changes lines the carbon source can't factor: Special glazed window (3, no carbon factor).",
      expect.stringMatching(/^maintenance: The option moves elements in or out of what the maintenance rates cover/),
    ]);
    expect(Object.keys(table.basis.overlayDigests)).toEqual(["triple", "special"]);
    expect(label).toMatch(/Triple glazing: \$1,200 first cost, \+210 kgCO2e, \$-60\/yr; special window: cost not compared/);
    // The sheet's block holds the options, so it is drawn from the model each time.
    const block = Object.values(model.elements).find((e) => e.kind === "drawing_item" && Reflect.get(e, "block")?.calc?.template === "mech.design_option_comparison");
    expect(Object.keys(Reflect.get(block ?? {}, "block")?.calc?.options ?? {})).toEqual(["option1", "option2"]);
  });

  it("design-value-report reads what each recorded decision changed, with payback, carbon, maintenance, live sheet and metrics-json export (#2296)", async () => {
    const { report, model, label, exported } = await run("design-value-report");
    const value = report?.find((r) => r.label === "Design value report")?.value as {
      basis: { overlayDigests: Record<string, string> };
      rows: { decision: string; firstCost: string; annualKwh: number | string; annualEnergyCost: string; payback: string; carbonKgCo2e: number | string; annualMaintenanceCost: string; notCompared: string[] }[];
      totals: { firstCost: string; firstCostLeftOut: string[]; payback: string; paybackLeftOut: string[]; carbonKgCo2e: number | string; carbonLeftOut: string[]; annualMaintenanceCost: string; annualMaintenanceLeftOut: string[] };
    };
    expect(value.rows.map((r) => [r.decision, r.firstCost, r.carbonKgCo2e, r.annualMaintenanceCost])).toEqual([
      ["Triple glazing on the south windows", "$1,200", 150, "$30/yr"],
      ["Special window on the south wall", "not compared", "not compared", "not compared"],
      ["Shading film instead of new windows", "$0", 0, "$0/yr"],
    ]);
    // Triple glazing costs more and saves energy: a payback in years. The film costs nothing extra.
    expect(value.rows[0]?.annualKwh).toBeLessThan(0);
    expect(value.rows[0]?.payback).toMatch(/^\d+(\.\d)? years$/);
    expect(value.rows[1]?.payback).toBe("not compared");
    expect(value.rows[1]?.notCompared[0]).toMatch(/^firstCost: The option changes lines the price book can't price: Special glazed window/);
    expect(value.rows[2]?.payback).toBe("no extra first cost");
    expect(value.totals).toEqual({
      firstCost: "$1,200",
      firstCostLeftOut: ["dvr-dec-special"],
      payback: "not compared",
      paybackLeftOut: ["dvr-dec-special"],
      carbonKgCo2e: 150,
      carbonLeftOut: ["dvr-dec-special"],
      annualMaintenanceCost: "$30/yr",
      annualMaintenanceLeftOut: ["dvr-dec-special"],
    });
    expect(Object.keys(value.basis.overlayDigests)).toEqual(["triple", "special", "film"]);
    expect(label).toMatch(/^Triple glazing: \$1,200 first cost, payback \d+(\.\d)? years$/);
    // The sheet's block holds the decisions, carbon factors, and opted-in rates, so it is drawn from the model each time.
    const block = Object.values(model.elements).find((e) => e.kind === "drawing_item" && Reflect.get(e, "block")?.calc?.template === "mech.design_value_ledger");
    const opts = Reflect.get(block ?? {}, "block")?.calc?.options ?? {};
    expect(Object.keys(opts)).toEqual(expect.arrayContaining(["decision1", "decision2", "decision3", "carbon0", "maintenance0", "currency", "electricityPerKwh", "fuelPerKwh", "showAmounts"]));
    // Also exports the design value ledger in a metrics-json package.
    const metricsFile = exported?.find((e) => e.target === "metrics-json" && e.fileName === "design-value-metrics.json");
    expect(metricsFile?.filePath).toBeDefined();
    const pkg = JSON.parse(await readFile(metricsFile!.filePath!, "utf8")) as { sections?: { kind: string; data: { rows: unknown[] } }[]; values: { id: string; state: string; value?: number }[] };
    expect(pkg.sections?.map((s) => s.kind)).toEqual(["mech.design_value_ledger"]);
    expect(pkg.sections?.[0]?.data.rows).toHaveLength(3);
    expect(pkg.values.find((v) => v.id === "triple_carbon")).toMatchObject({ state: "computed", value: 150 });
  });

  it("measured-energy compares a year of bills with a run month by month, skips the missing month and flags the weather (#2297)", async () => {
    const { report, model, label } = await run("measured-energy");
    const value = report?.find((r) => r.label === "Measured against predicted")?.value as {
      storedRecords: { id: string; recordVersion: number; year: number; fuel: string }[];
      measuredYear: number;
      weatherMismatch: string | null;
      annualRaw: { fuel: string; monthsCompared: number; percent: number | null }[];
      annualNormalized?: { fuel: string; monthsNormalized: number; normalizedPercent: number | null }[];
      bySystem: { system: string; fuel: string; meters: string[] }[];
      skipped: string[];
    };
    expect(value.storedRecords.map((r) => [r.id, r.fuel, r.recordVersion])).toEqual([
      ["me-example-elec-2026", "electricity", 1],
      ["me-example-gas-2026", "natural_gas", 1],
    ]);
    expect(value.measuredYear).toBe(2026);
    expect(value.weatherMismatch).toMatch(/typical-year weather .*readings are from 2026/);
    expect(value.annualRaw.map((a) => [a.fuel, a.monthsCompared])).toEqual([["electricity", 11], ["natural_gas", 12]]);
    expect(value.annualNormalized?.map((a) => [a.fuel, a.monthsNormalized])).toEqual([["electricity", 11], ["natural_gas", 12]]);
    expect(value.skipped).toEqual(["2026-04 electricity EM-1 (synthetic): no reading (null)"]);
    expect(label).toMatch(/^Electricity [\d.]+% raw over 11 months; 1 skipped; \d+ linked system\(s\)$/);
    // The block binds to the stored measured-energy record with opt-in weather normalization.
    const block = Object.values(model.elements).find((e) => e.kind === "drawing_item" && Reflect.get(e, "block")?.calc?.template === "mech.measured_energy_comparison");
    const options = Reflect.get(block ?? {}, "block")?.calc?.options ?? {};
    expect(options).toMatchObject({ recordId: "me-example-elec-2026" });
  });

  it("equipment-air-clearance: a unit with one service zone is reported for its air, and its declared zones find the screen", async () => {
    const { report } = await run("equipment-air-clearance");
    const [before, after] = (report ?? []).map((r) => r.value as { findings: string[]; notChecked: unknown[] });
    expect(before).toEqual({ findings: ["equipment-air-clearance-missing: AIR-1 declares no clearance at its outdoor air intake (front) or where its condenser air enters and leaves, so that space isn't checked"], notChecked: [] });
    expect(after?.findings).toHaveLength(1);
    expect(after?.findings[0]).toMatch(/^clearance-intrusion: .* into AIR-1's outdoor air hood \(3'-0" front\)$/);
  }, 120_000);

  it("design-risk-report puts each clash and open question once in its room, else its level, and hatches the plan by density (#2282)", async () => {
    const { report, model } = await run("design-risk-report");
    const risk = report?.find((r) => r.label === "Where findings cluster")?.value as { totals: Record<string, number>; buckets: { roomNumber?: string; levelName: string; total: number; area: number | null; counts: Record<string, number>; density: Record<string, number> | null }[]; unlocated: { total: number } };
    expect(risk.totals).toEqual({ clashes: 3, "questions:open": 2 });
    expect(risk.unlocated.total).toBe(0);
    expect(risk.buckets.map((b) => [b.roomNumber ?? b.levelName, b.counts.clashes, b.counts["questions:open"], b.area, b.density?.total ?? null])).toEqual([
      ["R-1", 2, 1, 400, 7.5],
      ["Risk sample level", 1, 0, null, null],
      ["R-2", 0, 1, 400, 2.5],
    ]);
    expect(report?.find((r) => r.label === "Hatch by room")?.value).toEqual({ "R-1": "crosshatch", "Risk sample level": null, "R-2": "dots" });
    const regions = ofKind(model, "drawing_item").filter((d) => field<string>(d, "shape") === "region");
    expect(regions.map((d) => field<{ pattern?: string }>(d, "fill")?.pattern).sort()).toEqual(["crosshatch", "dots"]);
    expect(ofKind(model, "sheet").map((s) => field<string>(s, "number"))).toEqual(["G-994"]);
  }, 120_000);

  it("design-risk-changes says it read no saved versions, then counts the sample's revision once in its room, else its level, beside the findings (#2282)", async () => {
    const { report, model } = await run("design-risk-changes");
    expect(report?.find((r) => r.label === "Saved versions")?.value).toEqual({ read: false, reason: expect.stringContaining("cost.versionDelta") });
    const read = report?.find((r) => r.label === "Findings and changes by room")?.value as { changes: Record<string, unknown>; buckets: { where: string; findings: number; changed: number }[] };
    expect(read.changes).toMatchObject({ label: "This sample's revision", given: 5, located: 5, unlocated: 0, removed: 0, notRead: 0, outside: 0 });
    expect(read.buckets.map((b) => [b.where, b.findings, b.changed])).toEqual([
      ["C-1 Plant", 3, 2],
      ["Risk changes level (no room)", 1, 2],
      ["C-2 Store", 1, 0],
      ["C-3 Office", 0, 1],
    ]);
    expect(report?.find((r) => r.label === "Rooms boxed as changed")?.value).toEqual(["C-1", "C-3"]);
    const dashed = ofKind(model, "drawing_item").filter((d) => field<{ pattern?: string; weight?: string }>(d, "lineStyle")?.pattern === "dashed");
    expect(dashed).toHaveLength(8);
    expect(ofKind(model, "sheet").map((s) => field<string>(s, "number"))).toEqual(["G-998"]);
  }, 120_000);

  it("design-risk-trend says it read no saved versions, then tracks sample milestone deltas and directions with checks.riskTrend (#2282)", async () => {
    const { report } = await run("design-risk-trend");
    expect(report?.find((r) => r.label === "Saved versions")?.value).toEqual({ read: false, reason: expect.stringContaining("checks.riskTrend") });
    const trend = report?.find((r) => r.label === "Risk trend by room")?.value as {
      milestones: { label: string; total: number }[];
      overall: { latestTotal: number; netDeltaTotal: number; direction: string };
      buckets: { where: string; direction: string; latestTotal: number; netDeltaTotal: number }[];
    };
    expect(trend.milestones.map((m) => [m.label, m.total])).toEqual([
      ["Sample Issue 1", 4],
      ["Sample Issue 2", 3],
    ]);
    expect(trend.overall).toMatchObject({ latestTotal: 3, netDeltaTotal: -1, direction: "down" });
    expect(trend.buckets.map((b) => [b.where, b.latestTotal, b.netDeltaTotal, b.direction])).toEqual([
      ["T-1 Plant", 2, -1, "down"],
      ["T-3 Office", 1, 1, "new"],
      ["T-2 Store", 0, -1, "resolved"],
    ]);
  }, 120_000);

  it("finding-trace reads the duct-through-beam clash open, linked to its RFI and the determination answering it, and the RFI reaches the clash (#2261)", async () => {
    const { report, model } = await run("finding-trace");
    const ledger = report?.find((r) => r.label === "Finding ledger")?.value as { finding: string; rule: string; standing: string; decidedBy: string | null; questions: string[]; determinations: string[] }[];
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({ rule: "clash-hard", standing: "Open", decidedBy: null, questions: ["TRACE-RFI-1 (linked)"], determinations: ["Duct drops 300 mm under beam B-1 (answers)"] });
    const reach = report?.find((r) => r.label === "What the RFI reached")?.value as { elements: string[]; findings: string[]; determinations: string[] };
    expect(reach.findings).toEqual([ledger[0]?.finding]);
    expect(reach.elements.map((id) => ofKind(model, "beam").some((b) => b.id === id) ? "beam" : ofKind(model, "run_segment").some((r) => r.id === id) ? "duct" : id)).toEqual(["beam", "duct"]);
    expect(reach.determinations).toEqual(["Duct drops 300 mm under beam B-1"]);
    // Nobody decided it: a script never records a decision on a finding.
    expect(ofKind(model, "finding_disposition")).toEqual([]);
  }, 120_000);

  it("gate-compare leaves an empty project alone and reads the existing G-963 gates on Showcase (#2261)", async () => {
    const empty = await run("gate-compare");
    expect(empty.report?.find((r) => r.label === "Gate comparison")?.value).toMatch(/two frozen gates/);
    expect(ofKind(empty.model, "gate")).toEqual([]);
    const start = freshShowcase();
    const result = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["gate-compare"] ?? "", { repoRoot: REPO_ROOT, apply: false, acceptReports: true });
    expect(result.preview?.status).toBe("reported");
    expect(result.model.revision).toBe(start.revision);
    const report = result.preview?.report as { label: string; value: unknown }[];
    const gates = report.find((r) => r.label === "Gates")?.value as { id: string; copy: string; intact: boolean }[];
    expect(gates.filter((g) => g.id.startsWith("gate-g963-")).map((g) => [g.id, g.copy, g.intact])).toEqual([
      ["gate-g963-design-record", "main", true], ["gate-g963-as-built", "as-built", true],
    ]);
    const cmp = report.find((r) => r.label === "Gate comparison")?.value as { sameCopy: boolean; lines: { group: string; measure: string; before: number; after: number; change: number }[] };
    expect(cmp.sameCopy).toBe(false);
    const line = (measure: string) => cmp.lines.find((l) => l.group === "G963-OFFICE" && l.measure === measure);
    expect(line("qto.count")).toMatchObject({ before: 4, after: 5, change: 1 });
    expect(line("qto.length")?.change).toBeCloseTo(6.096, 6);
    expect(report.find((r) => r.label === "Live block")?.value).toEqual({
      template: "kernel.gate_comparison", options: { from: "gate-g963-design-record", to: "gate-g963-as-built" },
    });
  }, 120_000);

  it("duct-through-wall-opening: ducts in openings made for them are penetrations; a duct at a too-small opening is still a hard clash", async () => {
    const { report, label } = await run("duct-through-wall-opening");
    const ducts = report?.find((r) => r.label === "Ducts")?.value as { outsideAir: string; exhaust: string; tooBig: string };
    const found = report?.find((r) => r.label === "Wall findings")?.value as { rule: string; elements: string[]; message: string }[];
    const of = (id: string) => found.filter((f) => f.elements.includes(id)).map((f) => f.rule);
    expect(of(ducts.outsideAir)).toEqual(["penetration"]);
    expect(of(ducts.exhaust)).toEqual(["penetration"]);
    expect(of(ducts.tooBig)).toEqual(["clash-hard"]);
    expect(found.find((f) => f.rule === "clash-hard")?.message).toMatch(/opening OA-2 is too small for it/);
    expect(label).toBe("Ducts through wall openings: 2 penetration(s), 1 hard clash(es)");
  }, 120_000);

  it("rooftop-drop-through-curb: a plumb rectangular drop is checked in the section it is drawn with, not turned to plan X", async () => {
    const { report, label } = await run("rooftop-drop-through-curb");
    type Drop = { cap: string; unit: string; duct: string };
    const drops = report?.find((r) => r.label === "Drops")?.value as { clear: Drop; tight: Drop };
    const found = report?.find((r) => r.label === "Hard clashes")?.value as { rule: string; elements: string[]; message: string }[];
    const of = (id: string) => found.filter((f) => f.elements.includes(id)).map((f) => [f.rule, [...f.elements].sort()]);
    // 600 mm north to south in an opening 500 x 800 mm: 100 mm clear all round. Turned to X it read 50 mm into the slab.
    expect(of(drops.clear.duct)).toEqual([]);
    // The opening turned a quarter turn is too small for it. Turned to X the drop read clear.
    expect(of(drops.tight.duct)).toEqual([["clash-hard", [drops.tight.duct, drops.tight.cap].sort()]]);
    expect(label).toBe("Rooftop unit drops through framed openings: 1 hard clash(es)");
  }, 120_000);

  it("rooftop-drop-through-curb reads the same on the Showcase, where a new supply air duct gets a 2 in. wrap", async () => {
    const { report, model } = await runExample(KIT_EXAMPLE_SOURCES["rooftop-drop-through-curb"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    type Drop = { cap: string; unit: string; duct: string };
    const drops = report?.find((r) => r.label === "Drops")?.value as { clear: Drop; tight: Drop };
    const found = report?.find((r) => r.label === "Hard clashes")?.value as { rule: string; elements: string[] }[];
    expect(field<{ thicknessMm: number }>(model.elements[drops.clear.duct], "insulation")?.thicknessMm).toBeGreaterThan(0);
    expect(found.map((f) => [f.rule, [...f.elements].sort()])).toEqual([["clash-hard", [drops.tight.duct, drops.tight.cap].sort()]]);
  }, 120_000);

  it("window-trim-on-wall-face: wall-face trim is in the building and clear of its wall; a kit too wide for its window still clashes", async () => {
    const { report, label } = await run("window-trim-on-wall-face");
    const parts = report?.find((r) => r.label === "Parts")?.value as { surround: string; kit: string; tooWide: string; bench: string };
    const found = report?.find((r) => r.label === "Findings")?.value as { rule: string; elements: string[]; message: string }[];
    const of = (id: string) => found.filter((f) => f.elements.includes(id)).map((f) => f.rule);
    expect(of(parts.surround)).toEqual([]);
    expect(of(parts.kit)).toEqual([]);
    expect(of(parts.tooWide)).toEqual(["clash-hard"]);
    expect(found.find((f) => f.rule === "clash-hard")?.message).toMatch(/^IK-2 passes .* into wall .*: window W-2 is too small for it/);
    expect(of(parts.bench)).toEqual(["outside-building"]);
    expect(label).toBe("Window trim on a facade's outside face: 2 finding(s)");
  }, 120_000);

  it("facade-bracket-placement: a free bracket row bearing on a turned facade's outside face is in the building; 300 mm off, it is not", async () => {
    const { report, label } = await run("facade-bracket-placement");
    const parts = report?.find((r) => r.label === "Parts")?.value as { onFace: string; offWall: string; bench: string; fascia: string; siteLight: string };
    const found = report?.find((r) => r.label === "Findings")?.value as { rule: string; elements: string[]; message: string }[];
    const of = (id: string) => found.filter((f) => f.elements.includes(id)).map((f) => f.rule);
    expect(of(parts.onFace)).toEqual([]);
    expect([...of(parts.fascia), ...of(parts.siteLight)]).toEqual([]);
    expect(of(parts.offWall)).toEqual(["outside-building"]);
    expect(found.find((f) => f.elements.includes(parts.offWall))?.message).toMatch(/^EB-2 is outside the modeled footprint/);
    expect(of(parts.bench)).toEqual(["outside-building"]);
    expect(label).toBe("Eave bracket row on a facade's outside face: 2 finding(s)");
  }, 120_000);

  it("pipe-iso-in-context fits its 3D view to the branch and leaves the other pipes out (#1279)", async () => {
    const { model, report } = await run("pipe-iso-in-context");
    const { view, fitted, leftOut } = report?.[0]?.value as { view: string; fitted: string[]; leftOut: string[] };
    const v = model.elements[view];
    if (!v || v.kind !== "view") throw new Error("no 3D view");
    const box = v.props!.cropBox3d!;
    const inside = (id: string) => {
      const b = elementsAabb(model, [id])!;
      return b.min.x >= box.center.x - box.halfSize.x - 1 && b.max.x <= box.center.x + box.halfSize.x + 1 &&
        b.min.y >= box.center.y - box.halfSize.y - 1 && b.max.y <= box.center.y + box.halfSize.y + 1 &&
        b.min.z >= box.center.z - box.halfSize.z - 1 && b.max.z <= box.center.z + box.halfSize.z + 1;
    };
    expect(fitted.every(inside)).toBe(true);
    expect(leftOut.some(inside)).toBe(false);
    expect(v.props!.camera3d!.target).toEqual(box.center);
    expect(v.props!.camera3d!.eye.x).toBeGreaterThan(box.center.x);
  }, 120_000);

  it("shaded-3d-order prints three mats on a floor, every face in order", async () => {
    // The host renders a sheet during preview, then runs the script again for the approved save.
    const { model, report } = await run("shaded-3d-order");
    expect(report?.[0]?.value).toMatchObject({ mats: 3, unordered: 0 });

    // An empty viewport also has zero unordered faces. Trace the printed fills to each mat and its floor.
    const sheet = ofKind(model, "sheet").find(s => s.kind === "sheet" && s.number === "A-951");
    const view = ofKind(model, "view").find(v => v.kind === "view" && v.viewType === "three_d");
    if (!sheet || !view) throw new Error("Expected A-951 with its shaded 3D view");
    expect(report?.[0]?.value).toMatchObject({ view: view.id });
    expect(view).toMatchObject({ props: { visualStyle: "shaded_edges" } });
    const viewport = ofKind(model, "viewport").find(v => v.kind === "viewport" && v.sheetId === sheet.id && v.viewId === view.id);
    if (!viewport) throw new Error("The shaded view is missing from A-951");
    const scene = buildSheetSceneFor(model, sheet.id, { projectName: "Example", traceSources: true });
    const faces = scene.primitives.filter(p => p.kind === "fill" && p.source?.viewportId === viewport.id);
    expect(faces.map(p => p.source?.elementId)).toEqual(expect.arrayContaining(["mat-floor", "equipment-mat-1", "equipment-mat-2", "equipment-mat-3"]));
  }, 120_000);

  it("printed-3d-floors prints the floor, roof and ceiling as solids that hide what is behind them", async () => {
    const { model, report } = await run("printed-3d-floors");
    const ids = report?.[0]?.value as { whole: string; cut: string; floor: string; roof: string; ceiling: string };
    const lines = (viewId: string, m: ModelState = model) => buildViewScene(m, viewId).scene.primitives.filter((p) => p.kind === "line" && !p.dash).length;
    expect(lines(ids.whole)).toBeGreaterThan(30);
    // Each frame must be empty before the example runs on Showcase. A
    // camera at the project origin used to include the campus building.
    const campus = freshShowcase();
    for (const id of [ids.whole, ids.cut]) {
      const camera = model.elements[id]!;
      expect(lines(id, { ...campus, elements: { ...campus.elements, [id]: camera } })).toBe(0);
    }
    // Each of the floor, roof and ceiling changes what the views print: they draw, and they hide.
    for (const id of [ids.floor, ids.roof, ids.ceiling]) {
      const without = executeCommand(model, { type: "delete_elements", ids: [id], policy: "disconnect" });
      if (!without.ok) throw new Error(without.error.message);
      const after = without.model;
      expect([lines(ids.whole, after), lines(ids.cut, after)]).not.toEqual([lines(ids.whole), lines(ids.cut)]);
    }
  }, 120_000);

  it("foundation-anchors keeps plan direction and both footing side references", async () => {
    const { model } = await run("foundation-anchors");
    const dimensions = ofKind(model, "drawing_item").filter(e => field<string>(e, "shape") === "dimension");
    expect(dimensions).toHaveLength(2);
    for (const item of dimensions) expect(item).toMatchObject({ dim: { kind: "linear", direction: "horizontal" } });
    expect(dimensions).toContainEqual(expect.objectContaining({
      dim: expect.objectContaining({ refs: [expect.objectContaining({ anchor: "edge_minx" }), expect.objectContaining({ anchor: "edge_maxx" })] }),
    }));
  }, 120_000);

  it("ring-grid draws true arcs and stands a column where each radial crosses the middle ring", async () => {
    const { model, report } = await run("ring-grid");
    const arcs = ofKind(model, "grid").flatMap((g) => (g.kind === "grid" ? [gridArcOf(g)] : [])).flatMap((arc) => (arc ? [[Math.round(arc.radiusMm / 304.8), arc.full]] : []));
    expect(arcs).toEqual([[20, true], [40, false], [55, false]]);
    expect(ofKind(model, "column")).toHaveLength(8);
    expect(report).toEqual(expect.arrayContaining([
      { label: "Columns", value: { count: 8, "feet from the centre": Array.from({ length: 8 }, () => 40) } },
      { label: "Footing", value: "attached" },
      { label: "West crossing, feet from the centre", value: -18.478 },
    ]));
  }, 120_000);

  it("annotated-3d-detail tags, notes and dimensions a locked isometric, and the annotation follows the view to another scale", async () => {
    const { model, report } = await run("annotated-3d-detail");
    const out = report?.[0]?.value as { view: string; sheet: string; viewport: string; parts: Record<"unit" | "curb" | "disconnect" | "trap", string>; tagged: number; skipped: unknown[]; notes: string[]; dimensions: { length: string; curbHeight: string } };
    const view = model.elements[out.view]!;
    if (view.kind !== "view") throw new Error("no view");
    expect(view.props).toMatchObject({ locked: true, projection: "orthographic" });
    expect({ tagged: out.tagged, skipped: out.skipped }).toEqual({ tagged: 4, skipped: [] });
    // Everything belongs to the view, none of it to the sheet.
    const owned = ofKind(model, "drawing_item").filter((i) => !field<boolean>(i, "deleted"));
    expect(owned.map((i) => field<string>(i, "ownerId"))).toEqual(owned.map(() => out.view));
    expect(owned.map((i) => field<string>(i, "shape")).sort()).toEqual(["dimension", "dimension", "tag", "tag", "tag", "tag", "text", "text"]);
    // The dimensions read the model (a 10 ft unit, a 14 in curb), not the shortened picture.
    const item = (id: string) => model.elements[id] as DrawingItem;
    expect([out.dimensions.length, out.dimensions.curbHeight].map((id) => dimensionLabels(model, view, item(id)))).toEqual([[`10'-0"`], [`1'-2"`]]);
    // One viewport is left, at the second scale, and the sheet prints every tag, note and dimension with it.
    const viewports = ofKind(model, "viewport").filter((v) => !field<boolean>(v, "deleted"));
    expect(viewports.map((v) => [v.id, field<number>(v, "scale")])).toEqual([[out.viewport, 16]]);
    const scene = buildSheetSceneFor(model, out.sheet, { projectName: "Sample" });
    const texts = scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(texts).toEqual(expect.arrayContaining(["RTU-1", "RC-1", "DS-1", "CT-1", `10'-0"`, `1'-2"`]));
    expect((scene.textBlocks ?? []).map((b) => b.itemId).sort()).toEqual([...out.notes].sort());
    // Printed sheets stay black on white: the annotation carries no colour of its own (the only greys are the view's cut roof deck).
    const marks = scene.primitives.filter((p) => (p.kind === "text" && /^(RTU|RC|DS|CT)-1$|^1\d?'-\d"$/.test(p.text)) || "noteId" in p);
    expect(marks.length).toBeGreaterThan(8);
    expect(marks.filter((p) => "color" in p && p.color)).toEqual([]);
    expect(new Set(sceneToSvg(scene).match(/(?:stroke|fill)="#[0-9a-fA-F]+"/g))).toEqual(new Set(['fill="#fff"', 'stroke="#000"', 'fill="#000000"', 'fill="#e0e0e0"', 'stroke="#808080"']));
    // Locked: the camera stays where the annotation was placed for it, and the refusal says how to change it.
    const turned = executeCommand(model, { type: "set_3d_view_camera", viewId: out.view, camera: { ...view.props!.camera3d!, fovDeg: 60 } });
    expect(turned.ok ? "" : turned.error.message).toMatch(/is locked, so its camera can't change: it holds 8 notes, tags or dimensions.*Unlock the view to change it/);
    // Hidden in the view, a part takes its tag off the print; the others stay.
    const hidden = withUpgradePolicy(() => true, () => executeCommand(model, { type: "set_view_properties", viewId: out.view, props: { hiddenElementIds: [out.parts.disconnect] } }));
    if (!hidden.ok) throw new Error(hidden.error.message);
    const after = buildSheetSceneFor(hidden.model, out.sheet, { projectName: "Sample" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(after).not.toContain("DS-1");
    expect(after).toEqual(expect.arrayContaining(["RTU-1", "RC-1", "CT-1"]));
  }, 120_000);

  it("stair-arrival checks the gap across the exit and saves the restored opening", async () => {
    const { model, report } = await run("stair-arrival");
    const flush = { arrival: { status: "valid", arrivalMm: 3000 }, junctions: { total: 0 } };
    expect(report).toMatchObject([
      { label: "Flush arrival", value: flush },
      { label: "Opening extended by 500 mm", value: {
        arrival: { status: "invalid", gapMm: 500, uncoveredWidthMm: 1000 },
        junctions: { total: 1, findings: [{
          rule: "architecture.stair_arrival", elementIds: ["arrival-slab", "arrival-stair"],
        }] },
      } },
      { label: "Opening restored", value: flush },
    ]);
    expect(model.elements["arrival-stair"]).toMatchObject({
      start: { x: 0, y: 0 }, end: { x: 4760, y: 0 }, values: { "architecture.arrival_slab": "arrival-slab" },
    });
    const slab = model.elements["arrival-slab"];
    expect(slab?.kind === "slab" && slab.placement?.kind === "area" && slab.placement.holes?.[0]?.[1]?.x).toBe(4760);
  }, 120_000);

  it("stair-given-sizes draws 9 + 15 risers at the sizes measured and reports the treads", async () => {
    const { model, report } = await run("stair-given-sizes");
    // Flight 1's 8 treads of 10 in. set the run, whatever length `to` gave the direction.
    const saved = model.elements["existing-stair"] as unknown as { start: { x: number }; end: { x: number } };
    expect(saved.end.x - saved.start.x).toBeCloseTo(8 * 254, 1);
    expect(saved).toMatchObject({
      widthMm: 1219.2, landingDepthMm: 1219.2, wellGapMm: 101.6, risers: 24, flight1Risers: 9,
      values: { "architecture.tread_depth_mm": 254 },
    });
    expect(report?.find((r) => r.label === "Under today's code")?.value).toEqual([
      "Stair flight 1: treads 10 in. are under 11 in. (IBC 2021 1011.5.2).", "Stair flight 2: treads 10 in. are under 11 in. (IBC 2021 1011.5.2).",
    ]);
  }, 120_000);

  it("project-materials-assemblies saves project materials and assemblies, assigns them, and reports R/U against its declared targets", async () => {
    const { model, report } = await run("project-materials-assemblies");
    const assemblies = report?.find((r) => r.label === "Assemblies")?.value as { wall: { rImperial: number; missing: string[] }; roof: { rImperial: number; missing: string[] }; checks: Record<string, { meets: boolean }> };
    expect(assemblies.wall.rImperial).toBeGreaterThan(10);
    expect(assemblies.roof.rImperial).toBeGreaterThan(20);
    expect(assemblies.wall.missing).toEqual([]);
    expect(Object.values(assemblies.checks).every((c) => c.meets)).toBe(true);
    const records = ofKind(model, "service_catalog").map((r) => (r as unknown as { entry: { type: string; id: string } }).entry).filter((e) => e.type === "material" || e.type === "material_layer_set");
    expect(records.map((e) => e.id).sort()).toEqual([
      "project.cool_roof_membrane", "project.cool_roof_polyiso", "project.fluid_air_barrier", "project.polyiso_roof", "project.stucco_cmu_ci", "project.white_stucco", "project.xps_ci",
    ]);
    expect(ofKind(model, "wall").every((w) => field<Record<string, unknown>>(w, "values")?.["material.layer_set"] === "project.stucco_cmu_ci")).toBe(true);
    expect(field<Record<string, unknown>>(ofKind(model, "architecture.roof")[0]!, "values")?.["material.layer_set"]).toBe("project.cool_roof_polyiso");
    const entry = report?.find((r) => r.label === "Library entry")?.value as Record<string, unknown>;
    expect(entry).toMatchObject({ scope: "personal", license: "Apache-2.0", author: "Example designer" });
    expect(JSON.stringify(entry)).not.toContain("project-materials-assemblies");
  }, 120_000);

  it("roof-opening keeps the courtyard, the curb opening and the chase, closes the wrong cut and takes the R2 thickness", async () => {
    const { model, report } = await run("roof-opening");
    expect(model.elements["courtyard-roof"]).toMatchObject({ typeId: "courtyard-r2", thicknessMm: 240 });
    expect(report).toEqual([{ label: "Roof coverage", value: { courtyardOpen: true, deckPresent: true, openings: 3 } }]);
  }, 120_000);

  it("valley-flashing clears the flashing in the roofs' thickness and reports the tube that dips out of it", async () => {
    const { report } = await run("valley-flashing");
    expect(report?.find((r) => r.label === "Hard clashes")?.value).toEqual({ "VF-1 in the roofs' thickness": [], "ST-9 out of the underside at its low end": ["valley-east", "valley-north"] });
  }, 120_000);

  it("skylight-energy reads a skylight, a hatch, a duct and an empty opening in the energy model", async () => {
    const { report } = await run("skylight-energy");
    const value = report?.find((r) => r.label === "Roof openings in the energy model")?.value as { roofGrossM2: number; roofNetM2: number; openings: Record<string, unknown>[]; countedAsRoof: Record<string, unknown>[]; envelope: Record<string, unknown>[] };
    expect(value.openings.map((o) => [o.in, o.as, o.u, o.shgc])).toEqual([["SK-1", "skylight", 2.8, 0.35], ["RH-1", "door", 1.1, null]]);
    expect(value.countedAsRoof.map((o) => [o.in === "nothing", o.why]).sort()).toEqual([[false, "unstated"], [true, "empty"]]);
    // Two 4 x 4 ft openings come out of the roof; the duct's and the empty one stay in it.
    expect(value.roofGrossM2 - value.roofNetM2).toBeCloseTo(2 * 16 * 0.3048 ** 2, 2);
    expect(value.envelope.map((r) => r.category)).toEqual(["Roof", "Skylight", "Exterior Door"]);
  }, 120_000);

  it("roof-drains saves a roof whose four slope zones fall to the drain", async () => {
    const { model, report } = await run("roof-drains");
    expect(report).toEqual([{ label: "Roof underside (mm)", value: { drain: 4000, south: 4100, east: 4100, north: 4100, west: 4100 } }]);
    const roof = model.elements["roof-to-drain"] as unknown as { zones?: readonly { rise: number }[]; values?: Record<string, unknown> };
    expect(roof.zones?.map((z) => z.rise)).toEqual([0.02, 0.02, 0.02, 0.02]);
    expect(Object.keys(roof.values ?? {}).filter((k) => k.startsWith("architecture.slope_zone_"))).toEqual([]);
  }, 120_000);

  it("wall-marks keeps each wall's label as its mark, and the plan tags print it", async () => {
    const { model, report } = await run("wall-marks");
    const marks = ["CW-1", "GW-1", "GW-1", "GW-2"];
    expect(report?.find((r) => r.label === "Walls tagged by mark")?.value).toBe(4);
    const sheet = ofKind(model, "sheet").find((s) => s.kind === "sheet" && s.number === "A-111");
    if (!sheet) throw new Error("The wall marks sheet is missing");
    const scene = buildSheetSceneFor(model, sheet.id, { projectName: "Sample" });
    // One occurrence per wall on the plan and one in its schedule row.
    const printed = scene.primitives.flatMap((p) => p.kind === "text" && marks.includes(p.text) ? [p.text] : []);
    expect(printed.sort()).toEqual([...marks, ...marks].sort());
  });

  it("wall-type-swap retypes a partition to the 8 in CMU and the saved wall is 194 mm thick", async () => {
    const { model, report } = await run("wall-type-swap");
    expect(report).toEqual([{ label: "Wall type swap", value: {
      before: { type: 'Interior partition 4 7/8"', thicknessMm: 124 },
      after: { type: 'Exterior 8" CMU', thicknessMm: 194 },
      unchanged: { type: 'Interior partition 4 7/8"', thicknessMm: 124 },
    } }]);
    const walls = ofKind(model, "wall").map((w) => [field<string>(w, "typeId"), field<number>(w, "thickness"), field<string>(w, "wallType")]);
    expect(walls).toHaveLength(2);
    expect(walls).toEqual(expect.arrayContaining([["architecture.type.exterior_cmu_8", 194, 'Exterior 8" CMU'], ["architecture.type.interior_partition", 124, 'Interior partition 4 7/8"']]));
  }, 120_000);

  it("report-only CLI prints the report without saving a model", async () => {
    const out = await mkdtemp(resolve(tmpdir(), "mutinybim-example-report-"));
    try {
      const source = resolve(out, "report-only.ts");
      await writeFile(source, `import { defineScript } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { levels: true }, parameters: {},
  run(ctx) { ctx.report("Report only", ctx.model.levels().length); },
});\n`);
      const { stdout } = await runExampleCli(process.execPath, [EXAMPLE_CLI, source, "--out", out], { cwd: REPO_ROOT, timeout: 60_000 });
      expect(stdout).toContain('"label": "Report only"');
      expect(await readdir(out)).toEqual(["report-only.ts"]);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  }, 120_000);

  it("fire-rating-durations preserves the written door ratings and leaves a bare 90 unitless", async () => {
    const { model, report } = await run("fire-rating-durations");
    const doors = ofKind(model, "opening");
    const written = ["60 min", "1 h", "1-hour", "90"];
    for (const [index, source] of written.entries()) {
      expect(doors.find(door => field(door, "mark") === "R" + (index + 1))).toMatchObject({ values: { "arch.fire_rating": source } });
    }
    expect(report?.[0]?.value).toMatchObject([
      ...written.slice(0, 3).map(source => ({ source, s: "minutes", minutes: 60 })),
      { source: "90", s: "no_unit", number: 90 },
    ]);
    expect(report?.[1]?.value).toBe(true);
  }, 120_000);

  it("door-schedule-handing: flips the saved door and puts its editable add-on field on A-103", async () => {
    const { model, label } = await run("door-schedule-handing");
    const door = ofKind(model, "opening").find((e) => field(e, "mark") === "DEMO-1");
    expect(door).toMatchObject({ values: { "architecture.door_handing": "RHR", "architecture.glazed_leaf": true,
      "architecture.glazing_dividers": '{"horizontal":[0.4],"vertical":[0.5]}' } });
    expect(ofKind(model, "view").find((e) => field(e, "name") === "Door Schedule")).toMatchObject({ props: { scheduleV2: {
      columns: expect.arrayContaining([expect.objectContaining({ id: "handing", path: "architecture.door_handing" }),
        expect.objectContaining({ id: "leaf", path: "architecture.glazed_leaf" })]),
    } } });
    expect(ofKind(model, "sheet")).toEqual(expect.arrayContaining([expect.objectContaining({ number: "A-103" })]));
    expect(label).toBe("Flip DEMO-1 and verify the Door Schedule handing");
  }, 120_000);

  it("door-trim: rounds two 96 in jambs and a 42 in head to 20 feet", async () => {
    const result = await run("door-trim");
    expect(result.report).toEqual([{ label: "Door trim", value: { mark: "TRIM-1", trim: "20.00 ft" } }]);
  }, 120_000);

  it("grouped-lengths: reads the grouped metric width from the A-103 Window Schedule", async () => {
    const { showcaseInUnits } = await import("@permitzip/bim-first-party/seed");
    const start = showcaseInUnits(freshShowcase(), "metric");
    const revision = start.revision;
    expect(start.elements["vp-sched-windows"]).toMatchObject({ sheetId: "sheet-a103", viewId: "view-sched-windows" });
    const result = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["grouped-lengths"]!, {
      repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true },
    });
    if (!result.ok) throw new Error(JSON.stringify(result.preview ?? result.checked));
    expect(result.preview).toMatchObject({
      status: "reported",
      report: [{ label: "Grouped lengths", value: { text: "1 524 mm", widthMm: 1524, distanceFt: 1250.5 } }],
    });
    expect(result.applied).toBeNull();
    expect(result.model.revision).toBe(revision);
  }, 120_000);

  describe("A-103 Door Schedule examples", () => {
    // The Showcase schedule filters rows by group_id, which reads the model's organization.
    let start: ModelState;
    beforeAll(() => { start = freshShowcase(); });

    it.each([
      { name: "door-schedule-handing", status: "previewed", label: "Door handing", value: {
        mark: "D102", before: "LHR", after: "RHR", glazedLeaf: true, glazingDividers: { horizontal: [0.4], vertical: [0.5] },
      } },
      { name: "door-trim", status: "reported", label: "Door trim", value: { mark: "D104", trim: "20.00 ft" } },
      { name: "pocket-and-casing", status: "reported", label: "Opening operations", value: [
        { mark: "CO201", operation: "No leaf" }, { mark: "D201", operation: "Pocket, sliding to right" },
      ] },
    ])("$name reads the filtered Showcase schedule", async ({ name, status, label, value }) => {
      const revision = start.revision;
      expect(start.elements["sheet-a103"]).toMatchObject({ number: "A-103" });
      expect(start.elements["vp-sched-doors"]).toMatchObject({ sheetId: "sheet-a103", viewId: "view-sched-doors" });
      const result = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES[name]!, {
        repoRoot: REPO_ROOT, apply: false, acceptReports: true, values: { showcase: true },
      });
      if (!result.ok) throw new Error(JSON.stringify(result.preview ?? result.checked));
      expect(result.preview?.status).toBe(status);
      expect(result.preview?.report).toEqual([{ label, value }]);
      expect(result.applied).toBeNull();
      expect(result.model.revision).toBe(revision);
      expect(result.model.elements["d-102"]).toMatchObject({ values: { "architecture.door_handing": "LHR" } });
    }, 120_000);
  });

  it("zone-ceiling-evidence: reads exact native hosts and leaves the saved zone unchanged", async () => {
    const { model } = await run("zone-ceiling-evidence");
    const reviewed = await runScriptThroughCoreTools(model, KIT_EXAMPLE_SOURCES["zone-ceiling-evidence"]!, {
      repoRoot: REPO_ROOT, apply: false, values: { review: true },
    });
    expect(reviewed.preview).toMatchObject({ status: "reported", report: [{ value: {
      status: "reviewed", snapshot: { modelId: model.modelId, revision: model.revision }, zone: { id: "sample-ceiling-zone" },
      rooms: [{ status: "read_at_seed", roomId: "zone-alpha", ceiling: { id: "alpha-ceiling" }, material: { source: { id: "example-ceiling-type" } } },
        { status: "read_at_seed", roomId: "zone-beta", ceiling: { id: "beta-ceiling" } }, { status: "missing", roomId: "zone-gamma" }],
      heightAboveLevel: { status: "partial", groups: [{ value: { value: 2.7 }, roomIds: ["zone-alpha", "zone-beta"] }], notReadRoomIds: ["zone-gamma"] },
    } }] });
    expect(reviewed.preview).not.toHaveProperty("apply_with");
    expect(reviewed.model).toEqual(model);
  }, 120_000);

  it("zone-ceiling-evidence: reads the Studio 104 finish without treating the slab or detached ceiling as its finish", async () => {
    const { createShowcaseDemoModel } = await import("@permitzip/bim-first-party/seed");
    const model = createShowcaseDemoModel("room-assembly-showcase");
    expect(model.elements["sheet-a101"]).toMatchObject({ number: "A-101" });
    expect(model.elements["note-a101-studio-finish"]).toMatchObject({ ownerId: "sheet-a101" });
    const checked = await runScriptThroughCoreTools(model, KIT_EXAMPLE_SOURCES["zone-ceiling-evidence"]!, {
      repoRoot: REPO_ROOT, apply: false, values: { showcase: true },
    });
    expect(checked.preview).toMatchObject({ status: "reported", report: [{ label: "Studio 104 finish at the probe", value: {
      status: "read_at_point", spaceId: "sp-104",
      floorSlab: { status: "measured", material: { value: "architecture.terrazzo" },
        layerSet: { value: "architecture.floor_terrazzo_on_concrete" }, layers: { status: "registered", layerSetId: "architecture.floor_terrazzo_on_concrete" } },
      ceiling: { status: "detached" }, roomFinish: { status: "placed_at_point", sourceId: "studio-finish-sample", origin: { kind: "native" },
        layers: { status: "matched_supplied_catalogue", layerSetId: "showcase:studio-vinyl", layers: [
          { thickness: { value: 0.003 } }, { thickness: { value: 0.025 } },
        ] } },
    } }] });
    expect(checked.preview).not.toHaveProperty("apply_with");
    expect(checked.model).toEqual(model);
  }, 120_000);

  it("room-rejoin-review: saves the setup, then reviews without a new approval or revision", async () => {
    const { model } = await run("room-rejoin-review");
    const room = model.elements["demo-room-rejoin"];
    if (room?.kind !== "space" || room.bounds.kind !== "bounded") throw Error("Expected an enclosed office");
    expect(Math.min(...room.bounds.outline.map(p => p.x))).toBe(100);
    const read = await runScriptThroughCoreTools(model, KIT_EXAMPLE_SOURCES["room-rejoin-review"]!, {
      repoRoot: REPO_ROOT, apply: false, values: { review: true },
    });
    expect(read.checked.findings).toEqual([]);
    expect(read.applied).toBeNull();
    expect(read.preview).not.toHaveProperty("apply_with");
    expect(read.preview).toMatchObject({ status: "reported", report: [{ value: {
      status: "would_rejoin", snapshot: { modelId: model.modelId, revision: model.revision },
      parent: { id: "demo-room-rejoin" }, removedChildren: { total: 2, shown: ["demo-room-east", "demo-room-west"] },
      references: { left: 1, total: 2, shown: [
        { id: "demo-west-ceiling", effect: "would_leave_reference" },
        { id: "demo-east-zone", effect: "would_remove_membership" },
      ] },
    } }] });
    expect(read.model).toEqual(model);
  }, 120_000);

  it("room-split reviews a door on A-101 and an open pair through the same core tools", async () => {
    const source = KIT_EXAMPLE_SOURCES["room-split"];
    if (!source) throw new Error("Missing room-split example");
    const review = async (start: ModelState) => {
      const result = await runScriptThroughCoreTools(start, source, { repoRoot: REPO_ROOT, apply: false, acceptReports: true });
      expect(result.ok).toBe(true);
      expect(result.preview).toMatchObject({ status: "reported", nothing_changed: true });
      expect(result.preview?.apply_with).toBeUndefined();
      return result.preview?.report;
    };
    const showcase = freshShowcase();
    expect(await review(showcase)).toMatchObject([{ value: { status: "checked", findings: [] } }]);

    const rect = (x: number, w: number) => [{ x, y: 0 }, { x: x + w, y: 0 }, { x: x + w, y: 3000 }, { x, y: 3000 }];
    const pair = twoLevels("open-pair");
    pair.ok({
      type: "create_element", kind: "slab", elementId: "slab-l1-main", levelId: "L1",
      placement: { kind: "area", outline: rect(0, 6000) }, size: { thicknessMm: 200 },
    });
    pair.ok({ type: "create_space", spaces: [
      { spaceId: "sp-103", number: "103", name: "West", levelId: "L1", outline: rect(0, 3000) },
      { spaceId: "sp-104", number: "104", name: "East", levelId: "L1", outline: rect(3000, 3000) },
    ] });
    expect(await review(pair.head)).toMatchObject([{ value: { status: "checked", findings: [
      { severity: "info", subjects: ["sp-103", "sp-104"], words: expect.stringContaining("Is the split intentional?") },
    ] } }]);

    // The runner receives the mesh record but not its triangles. The distant
    // Showcase planter above must not affect A-101. Across the only remaining
    // metre of this crossing, its bounds alone cannot prove a clear passage.
    pair.ok({ type: "create_element", kind: "wall", levelId: "L1", elementId: "partial",
      placement: { kind: "line", start: { x: 3000, y: 0 }, end: { x: 3000, y: 2000 } },
      size: { thicknessMm: 150, heightMm: 3000 } });
    const planter = showcase.elements[IFC_MESH_PART_IDS[1]];
    const type = planter?.kind === "part" && showcase.elements[planter.typeId];
    const body = type && type.kind === "part_type" && meshFileBodyOf(type.definition);
    const file = body && showcase.elements[body.fileId];
    if (planter?.kind !== "part" || !type || !file) throw new Error("Missing planter mesh");
    const elements = { ...pair.head.elements, [file.id]: file, [type.id]: type,
      [planter.id]: { ...planter, position: { x: 3000, y: 2500 } } };
    expect(await review({ ...pair.head, elements })).toMatchObject([{ value: { status: "not_verified",
      reason: expect.stringContaining(planter.id) } }]);
  }, 120_000);

  it("room-rejoin-review previews both restroom deletions and the A-103 split on a fresh Showcase without edits", async () => {
    const model = freshShowcase();
    const read = await runScriptThroughCoreTools(model, KIT_EXAMPLE_SOURCES["room-rejoin-review"]!, {
      repoRoot: REPO_ROOT, values: { showcase: true }, apply: false, acceptReports: true,
    });
    expect(read.checked.findings).toEqual([]);
    expect(read.applied).toBeNull();
    expect(read.preview).not.toHaveProperty("apply_with");
    expect(read.preview).toMatchObject({ status: "reported", report: [
      { value: { status: "refused", spaceId: "sp-102" } },
      { value: { status: "refused", spaceId: "sp-202" } },
      { value: {
        status: "would_rejoin", snapshot: { modelId: model.modelId, revision: model.revision },
        parent: { id: "sp-219", number: "219" }, removedChildren: { total: 2, shown: ["sp-219a", "sp-219b"] },
        references: { left: 0, total: 5, shown: [
          { id: "dc-zone-219-lights", targetId: "sp-219a", effect: "would_remove_membership" },
          { id: "dc-zone-219-lights", targetId: "sp-219b", effect: "would_remove_membership" },
          { id: "zone-a1156-ops", targetId: "sp-219a", kind: "zone_membership", effect: "would_remove_membership" },
          { id: "zone-a1156-ops", targetId: "sp-219b", kind: "zone_membership", effect: "would_remove_membership" },
          { id: "zone-thermal-ba201", targetId: "sp-219b", effect: "would_remove_membership" },
        ] },
      } },
    ] });
    expect(read.model).toEqual(model);
  }, 120_000);

  it("room-rejoin-review adds a work note when Showcase requires strict provenance", async () => {
    const { model } = await runExample(KIT_EXAMPLE_SOURCES["room-rejoin-review"] ?? "", {
      repoRoot: REPO_ROOT, start: freshShowcase("room-rejoin-showcase"),
    });
    expect(model.settings.strictProvenance).toBe(true);
    expect(model.elements["demo-room-rejoin"]).toMatchObject({ kind: "space" });
    expect(ofKind(model, "determination")).toContainEqual(expect.objectContaining({
      determination: expect.objectContaining({
        key: "script.change_note",
        publicNote: "Draw a synthetic room and split it in two, so a second run can review rejoining it.",
      }),
    }));
  }, 120_000);

  it("piece-mark-schedule: one row per mark with the summed length and volume of its pieces, not <varies>", async () => {
    const { model, label, report } = await run("piece-mark-schedule");
    expect(ofKind(model, "column")).toHaveLength(6);
    expect(ofKind(model, "view").find((e) => field(e, "name") === "Precast Piece Marks")).toMatchObject({ props: { scheduleV2: {
      itemize: false, grandTotals: true, groups: [expect.objectContaining({ path: "mark" })],
      columns: [{ id: "mark", kind: "field", path: "mark" }, { id: "qto_length", kind: "field", path: "qto.length", total: true }, { id: "qto_volume", kind: "field", path: "qto.volume", total: true }],
    } } });
    // PC-1 is four 24 x 24 in. pieces, one an inch taller: 4 x 4 sq ft x 12 ft + 4 sq ft x 1/12 ft = 192.3 cu ft.
    expect(report).toEqual([{ label: "Piece marks", value: {
      rows: [{ mark: "PC-1", count: 4, length: "48'-1\"", volume: "192.3 ft³" }, { mark: "PC-2", count: 2, length: "20'-0\"", volume: "80.0 ft³" }],
      totalVolume: expect.closeTo((192 + 1 / 3 + 80) * 0.3048 ** 3, 9),
    } }]);
    expect(label).toBe("Create a precast piece-mark schedule");
  }, 120_000);

  it("reviewed-layout protects the Showcase print room only after recording its review", async () => {
    const start = freshShowcase("reviewed-layout");
    const changeLoad = (model: ModelState) => withUpgradePolicy(() => true, () => executeCommand(model, {
      type: "set_element_values", elementIds: ["sp-105"], values: { "mechanical.lighting_w_per_m2": 8 },
    }));
    expect(start.settings.strictProvenance).toBe(true);
    expect(changeLoad(start).ok).toBe(true);
    const result = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["reviewed-layout"]!, {
      repoRoot: REPO_ROOT, apply: true, values: { record: true },
    });
    expect(result.ok).toBe(true);
    expect(result.preview).toMatchObject({ status: "previewed", client_review: { coverage: "recorded_scopes_only", total: 1 } });
    expect(changeLoad(result.model)).toMatchObject({
      ok: false, error: { code: "forbidden", message: expect.stringContaining("Print room quads") },
    });
  }, 120_000);

  it("guarded-space-redraw reviews Showcase scope without editing", async () => {
    const example = KIT_EXAMPLE_SOURCES["guarded-space-redraw"]!;
    const result = await runExample(example, { repoRoot: REPO_ROOT, start: freshShowcase("guarded-redraw") });
    expect(result.steps).toBe(0);
    expect(result.report).toMatchObject([
      { label: "Out-of-region proposal", value: { state: "refused" } },
      { label: "Selected native redraw", value: { state: "reviewed", changedIds: ["sp-105"], keptIds: ["sp-102"] } },
    ]);
  }, 120_000);

  it("small-office: two floors of walls, doors, windows, rooms from the walls, and a plan sheet each", async () => {
    const { model: m, label } = await run("small-office");
    expect(ofKind(m, "level")).toHaveLength(2);
    expect(ofKind(m, "wall")).toHaveLength(12);
    expect(ofKind(m, "space").map((s) => field<string>(s, "name")).sort()).toEqual(["Conference", "Conference", "Office", "Office", "Open office", "Open office"]);
    for (const s of ofKind(m, "space")) expect(field<{ kind: string }>(s, "bounds")?.kind).toBe("bounded");
    const openings = ofKind(m, "opening");
    expect(openings.filter((o) => field<string>(o, "openingType") === "window")).toHaveLength(6);
    expect(openings.filter((o) => field<string>(o, "openingType") === "door")).toHaveLength(5);
    expect(ofKind(m, "sheet").map((s) => field<string>(s, "number")).sort()).toEqual(["A-101", "A-102"]);
    expect(ofKind(m, "viewport")).toHaveLength(2);
    expect(label).toMatch(/^Small office/);
  }, 120_000);

  it("finish-schedule-join reconciles a linked specification page with the selected rooms", async () => {
    const { model: m, report } = await run("finish-schedule-join");
    const page = ofKind(m, "drawing_underlay")[0]!;
    expect(report).toEqual([{ label: "Finish schedule against the rooms", value: {
      page: page.id, summary: expect.stringContaining("3 of 4 rows"),
      matched: [{ row: 1, room: "101", floor: "Sealed concrete" }, { row: 2, room: "102", floor: "Resilient sheet" }, { row: 3, room: "103", floor: "Carpet tile" }],
      unmatchedRows: [{ row: 4, mark: "105", reason: "no_element" }], unscheduled: [],
    } }]);
  }, 120_000);

  it("fixture-symbols: the sheet's sink is placed as a sink and exports as IfcSanitaryTerminal SINK; the lockers stay furniture", async () => {
    const { model: m, report } = await run("fixture-symbols");
    const parts = ofKind(m, "part");
    expect(parts.map((p) => field<string>(p, "mark")).sort()).toEqual(["FD-1", "LAV-1", "SH-1", "SK-1", "WC-1"]);
    expect(report).toEqual([{ label: "Fixture symbols read", value: {
      fixtures: expect.any(Array),
      sinks: [{ bowls: 2, evidence: "2 drain circles inside the outline" }],
      lockerBanks: [{ leaves: 6, evidence: "6 equal leaves between 5 full-depth lines, and no drain" }],
      notes: [],
    } }]);
    const { text } = exportIfc({ model: m, project: { id: "fixture-symbols", name: "Fixture symbols", number: "001" }, timeStamp: "2026-01-01T00:00:00Z" });
    const file = readStep(text);
    expect(danglingReferences(file)).toEqual([]);
    const counts = entityCounts(file);
    expect(counts.IFCSANITARYTERMINAL).toBe(4);
    expect(counts.IFCWASTETERMINAL).toBe(1);
    expect(counts.IFCFURNITURE ?? 0).toBe(0);
    const terminals = [...file.entities.values()].filter((e) => ["IFCSANITARYTERMINAL", "IFCWASTETERMINAL"].includes(e.type));
    expect(terminals.map((t) => t.args.at(-1))).toEqual(expect.arrayContaining(
      ["SINK", "SHOWER", "WASHHANDBASIN", "TOILETPAN", "FLOORTRAP"].map((value) => ({ kind: "enum", value })),
    ));
    const group = [...file.entities.values()].find((e) => e.type === "IFCRELASSIGNSTOGROUP");
    expect(group?.args[4]).toEqual(expect.objectContaining({ items: expect.arrayContaining(terminals.map((t) => ({ kind: "ref", id: t.id }))) }));
  }, 120_000);

  it("plumbing-plan-tags: four fixture tags on a linked plan become four placed fixtures with their marks", async () => {
    const { model: m, report } = await run("plumbing-plan-tags");
    expect(ofKind(m, "drawing_underlay")).toHaveLength(2);
    const fixtures = ofKind(m, "part").map((p) => [field<string>(p, "mark"), field<string>(p, "typeId")]).sort();
    expect(fixtures).toEqual([
      ["LAV-1", "builtin:plumbing-lavatory@1"],
      ["SK-1", "builtin:plumbing-sink-1@1"],
      ["WC-1", "builtin:plumbing-wc-flush-tank@1"],
      ["WC-2", "builtin:plumbing-wc-flush-tank@1"],
    ]);
    expect(report).toEqual([{ label: "Fixture tags read", value: {
      counts: [{ mark: "LAV-1", count: 1 }, { mark: "SK-1", count: 1 }, { mark: "WC-1", count: 1 }, { mark: "WC-2", count: 1 }],
      placed: 4, scheduled: ["LAV-1", "SK-1", "WC-1", "WC-2"],
      notes: ['1 tag with the prefix FD (FD-1) was not read. Add "FD" to prefixes to read it.'],
    } }]);
  }, 120_000);

  it("issue-variants: builds a synthetic review source without issuing either variant", async () => {
    const result = await run("issue-variants");
    expect(ofKind(result.model, "sheet").map((row) => field<string>(row, "number")).sort()).toEqual(["G-993", "G-994"]);
    expect(ofKind(result.model, "wall")).toHaveLength(2);
    expect(result.label).toBe("Build a synthetic source for two issue variants");
  });
  it("phase-readiness: places one synthetic copy of the exact-handoff report", async () => {
    const result = await run("phase-readiness");
    expect(result.steps).toBe(3);
    expect(ofKind(result.model, "sheet").map((row) => field<string>(row, "number"))).toEqual(["G-961"]);
    expect(result.label).toBe("Show the reviewed basis and pending consultant handoff");
    expect(JSON.stringify(result.model.elements)).toContain("Independent field check — ready");
    expect(JSON.stringify(result.model.elements)).toContain("Consultant services — blocked (waiting for exact handoff receipt)");
  }, 120_000);

  it("small-office: IFC 4.3 preserves the storeys, typed walls and room identities", async () => {
    const { model } = await run("small-office");
    const { text } = exportIfc({
      model,
      project: { id: "small-office", name: "Small office", number: "001" },
      timeStamp: "2026-01-01T00:00:00Z",
    });
    const file = readStep(text);
    const entities = [...file.entities.values()];
    const stringValue = (arg: StepToken | undefined) => arg?.kind === "string" ? arg.value : undefined;

    expect(file.schemas).toEqual(["IFC4X3_ADD2"]);
    expect(danglingReferences(file)).toEqual([]);
    expect(entityCounts(file)).toMatchObject({ IFCBUILDINGSTOREY: 2, IFCWALL: 12, IFCSPACE: 6 });

    const storeys = entities.filter((entity) => entity.type === "IFCBUILDINGSTOREY");
    expect(storeys.map((storey) => stringValue(storey.args[2])).sort()).toEqual(["Level 1", "Level 2"]);

    const rooms = entities.filter((entity) => entity.type === "IFCSPACE");
    // IfcSpace uses Name for the room number and LongName for its display name.
    const identities = rooms.map((room) => [stringValue(room.args[2]), stringValue(room.args[7])]);
    expect(identities).toEqual(expect.arrayContaining([
      ["101", "Open office"], ["102", "Conference"], ["103", "Office"],
      ["201", "Open office"], ["202", "Conference"], ["203", "Office"],
    ]));
  }, 120_000);

  it("rfi-drawing-references: an RFI pinned to a footing that names detail 4 on S-RFI-501", async () => {
    const { model: m } = await run("rfi-drawing-references");
    const q = ofKind(m, "question")[0];
    expect(field<string>(q, "number")).toBe("RFI-D12");
    const anchor = field<{ elementIds: string[]; documentRefs?: { kind: string; id: string; detail?: string }[] }>(q, "anchor");
    const footing = ofKind(m, "component").find((part) => field<string>(part, "category") === "footing");
    expect(footing).toBeDefined();
    expect(anchor?.elementIds).toEqual([footing?.id]);
    const sheet = ofKind(m, "sheet").find((s) => field<string>(s, "number") === "S-RFI-501");
    expect(sheet).toBeDefined();
    expect(anchor?.documentRefs).toEqual([{ kind: "detail", id: sheet?.id, detail: "4" }]);
  }, 120_000);

  it("piles-and-pile-caps: a column on a pile cap over four piles, written as IfcFooting PILE_CAP and IfcPile", async () => {
    const { model: m, label } = await run("piles-and-pile-caps");
    const components = ofKind(m, "component");
    expect(components.filter((c) => field<string>(c, "classId") === "struct.pile_cap")).toHaveLength(1);
    expect(components.filter((c) => field<string>(c, "category") === "pile")).toHaveLength(4);
    expect(ofKind(m, "column")).toHaveLength(1);
    const seat = { kind: "point", offsetMm: -8 * 25.4 };
    expect(ofKind(m, "column")[0]).toMatchObject({ placement: seat });
    expect(components.find((c) => field<string>(c, "classId") === "struct.pile_cap")).toMatchObject({ placement: seat });
    expect(label).toBe("Put a column on a pile cap over four piles");
    const file = readStep(exportIfc({ model: m, project: { id: "piles-and-pile-caps", name: "Piles" }, timeStamp: "2026-01-01T00:00:00Z" }).text);
    expect(danglingReferences(file)).toEqual([]);
    expect(entityCounts(file)).toMatchObject({ IFCPILE: 4, IFCFOOTING: 1, IFCCOLUMN: 1 });
    const footing = [...file.entities.values()].find((e) => e.type === "IFCFOOTING");
    expect(footing?.args[8]).toEqual({ kind: "enum", value: "PILE_CAP" });
  }, 120_000);

  it("foundation-pedestals: two pedestals (square and round) on pad footings under columns, written as IfcFooting PEDESTAL", async () => {
    const { model: m, label } = await run("foundation-pedestals");
    const components = ofKind(m, "component");
    const pedestals = components.filter((c) => field<string>(c, "classId") === "struct.pedestal");
    expect(pedestals).toHaveLength(2);
    expect(components.filter((c) => field<string>(c, "classId") === "struct.footing_pad")).toHaveLength(2);
    // One square pedestal (the default: no shape value stored) and one round. Array sort always puts undefined last.
    expect(pedestals.map((p) => field<Record<string, unknown>>(p, "values")?.["struct.pedestal_shape"]).sort()).toEqual(["round", undefined]);
    expect(ofKind(m, "column")).toHaveLength(2);
    expect(label).toBe("Put pedestals on two pad footings under steel columns");
    const file = readStep(exportIfc({ model: m, project: { id: "foundation-pedestals", name: "Pedestals" }, timeStamp: "2026-01-01T00:00:00Z" }).text);
    expect(danglingReferences(file)).toEqual([]);
    expect(entityCounts(file)).toMatchObject({ IFCFOOTING: 4, IFCCOLUMN: 2 });
    const types = [...file.entities.values()].filter((e) => e.type === "IFCFOOTING").map((e) => e.args[8]);
    expect(types.filter((t) => (t as { value?: string })?.value === "USERDEFINED")).toHaveLength(2);
  }, 120_000);

  it("polygon-footings-join: two overlapping footings joined into one L, written as IfcFooting with an L-shaped body", async () => {
    const { model: m } = await run("polygon-footings-join");
    const footings = ofKind(m, "component").filter((c) => field<string>(c, "category") === "footing");
    // The joined footing (F1, absorbing F2), a footing drawn as an L (F3) and a stepped footing (F4, absorbing the 24 in. F5).
    expect(footings).toHaveLength(3);
    for (const f of footings) expect(field<Record<string, unknown>>(f, "values")?.["struct.footing_outline"]).toEqual(expect.any(String));
    expect(footings.map((f) => field<Record<string, unknown>>(f, "values")?.["struct.footing_joined_from"]).filter(Boolean)).toEqual(["F2", "F5"]);
    const stepped = footings.find((f) => field<Record<string, unknown>>(f, "values")?.["struct.footing_steps"] !== undefined);
    expect(field<Record<string, unknown>>(stepped, "values")?.mark).toBe("F4");
    const file = readStep(exportIfc({ model: m, project: { id: "polygon-footings-join", name: "L footing" }, timeStamp: "2026-01-01T00:00:00Z" }).text);
    expect(danglingReferences(file)).toEqual([]);
    expect(entityCounts(file)).toMatchObject({ IFCFOOTING: 3 });
    expect(entityCounts(file).IFCARBITRARYCLOSEDPROFILEDEF ?? 0).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("strip-to-pad-footing: three strips linked to one pad, each keeping its own footing and none counting the concrete under the pad", async () => {
    const { model: m } = await run("strip-to-pad-footing");
    const footings = ofKind(m, "component").filter((c) => field<string>(c, "category") === "footing");
    expect(footings.map((f) => field<Record<string, unknown>>(f, "values")?.mark).sort()).toEqual(["F1", "WF1", "WF2", "WF3"]);
    const linked = footings.filter((f) => field<Record<string, unknown>>(f, "values")?.["struct.footing_butts_to"] !== undefined);
    expect(linked).toHaveLength(3);
    const file = readStep(exportIfc({ model: m, project: { id: "strip-to-pad-footing", name: "Strip to pad" }, timeStamp: "2026-01-01T00:00:00Z" }).text);
    expect(danglingReferences(file)).toEqual([]);
    expect(entityCounts(file)).toMatchObject({ IFCFOOTING: 4 });
  }, 120_000);

  it("rooftop-unit: the unit on the roof, ducts sized from airflow down into the rooms, tagged, and scheduled", async () => {
    const { model: m, label } = await run("rooftop-unit");
    const unit = ofKind(m, "part").find((p) => field<string>(p, "mark") === "RTU-1");
    expect(unit).toBeDefined();
    const ducts = ofKind(m, "run_segment");
    // Supply and return each start on the unit's connector of the same name.
    const starts = ducts.map((d) => field<{ start?: { elementId: string; port: string } }>(d, "links")?.start).filter((l) => l?.elementId === unit?.id);
    expect(starts.map((l) => l?.port).sort()).toEqual(["return", "supply"]);
    // 4000 CFM at 12 in deep: wider than the 20 in a guess would give.
    for (const d of ducts) expect(field<{ width: number; height: number }>(d, "size")?.width ?? 0).toBeGreaterThan(20 * 25.4);
    const tags = ofKind(m, "drawing_item").filter((i) => field<string>(i, "shape") === "tag");
    expect(tags.length).toBeGreaterThanOrEqual(2);
    expect(ofKind(m, "view").some((v) => field<string>(v, "viewType") === "schedule")).toBe(true);
    expect(ofKind(m, "sheet").map((s) => field<string>(s, "number")).sort()).toEqual(["M-101", "M-601"]);
    expect(label).toMatch(/^RTU-1 \(4000 CFM\) with \d+x12 supply and return ducts at \d+ fpm$/);
  }, 120_000);

  it("plumbing-riser: fixtures on two floors, a code-sized stack and sloped building drain, connected and tagged", async () => {
    const { model: m, label } = await run("plumbing-riser");
    expect(ofKind(m, "part").filter((p) => /plumbing-(wc|lavatory)/.test(String(field<string>(p, "typeId"))))).toHaveLength(8);
    const pipes = ofKind(m, "run_segment") as unknown as { systemId: string; start: { z: number }; end: { z: number }; size: { nominalMm: number } }[];
    const drains = pipes.filter((p) => p.systemId === "san-1");
    // The building drain and branches fall.
    expect(drains.some((p) => p.start.z - p.end.z > 100)).toBe(true);
    // Branch, stack and drain are the 3 in a water closet needs; the arms to each fixture are its own connection
    // size (3 in water closets, 1-1/4 in lavatories), so nothing else appears.
    const sizes = [...new Set(drains.map((p) => Math.round(p.size.nominalMm * 100) / 100))].sort((a, b) => a - b);
    expect(sizes).toEqual([31.75, 76.2]);
    // Every fixture is vented: each one's vent connector has a pipe on it.
    expect(pipes.some((p) => p.systemId === "vent-1")).toBe(true);
    const tag = ofKind(m, "drawing_item").find((i) => field<string>(i, "shape") === "tag");
    const drainTag = tag?.kind === "drawing_item" ? tag.tag : undefined;
    if (!drainTag) throw new Error("Expected a tag on the building drain");
    expect(drainTag.fields).toEqual(["pipe.size", "pipe.slope", "pipe.carries.dfu"]);
    expect(fieldText(m.elements, drainTag.elementId, "pipe.carries.dfu")).toBe("20");
    expect(fieldText(m.elements, drainTag.elementId, "pipe.flow")).toBe("20 DFU");
    expect(label).toBe("Riser: 20 DFU, 3 in branches, 3 in stack, 3 in building drain at 1/4 in per ft, 9 gpm water demand");
  }, 120_000);

  it("riser-datum-taps: the riser runs through the beam datum as one piece and a branch is tapped 6 in. above it (#1251)", async () => {
    const r = await run("riser-datum-taps");
    const value = r.report?.find((x) => x.label === "Riser through the beam datum")?.value as { beamDatumIsStory: boolean; pipeRackIsStory: boolean; riserPieces: number; riserFloors: string[]; branchHostedOn: string } | undefined;
    expect(value).toEqual({ beamDatumIsStory: false, pipeRackIsStory: false, riserPieces: 2, riserFloors: ["Level 1", "Level 2"], branchHostedOn: "demo-riser-datum-s2" });
    const m = r.model;
    expect(field<boolean>(ofKind(m, "level").find((l) => field<string>(l, "name") === "Pipe Rack"), "buildingStory")).toBe(false);
    // The tap sits on the piece through the datum, and nothing about it is out of place.
    const tap = ofKind(m, "run_fitting").find((f) => field<{ segmentId: string }>(f, "host")?.segmentId === "demo-riser-datum-s2");
    expect(tap).toBeDefined();
  }, 120_000);

  it("rated-wall-elevations on Showcase reports the barrier on the tap leg, not the low wall", async () => {
    const start = freshShowcase();
    const r = await runExample(KIT_EXAMPLE_SOURCES["rated-wall-elevations"] ?? "", { repoRoot: REPO_ROOT, start });
    const findings = r.report?.find(row => row.label === "M-204 rated crossings")?.value;
    expect(findings).toEqual([expect.objectContaining({ elements: ["m204-barrier", "m204-tap-1-s1"] })]);
    expect(r.model.revision).toBe(start.revision);
  }, 120_000);

  it("stack-schedule on Showcase: each stack's DFU once, building stories only (#1289, #1290, #1291)", async () => {
    const r = await runExample(KIT_EXAMPLE_SOURCES["stack-schedule"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const stacks = r.report?.find((x) => x.label === "Stacks")?.value as { system: string; levels: string; floors: string; dfu: string; pieces: number }[] | undefined;
    if (!stacks) throw new Error("Expected the stack rows");
    // The Level 1 sanitary stack prints its own 17 DFU; no range reaches the L1 Ceiling or Roof datums.
    expect(stacks).toContainEqual(expect.objectContaining({ system: "Sanitary", levels: "Level 1", floors: "1", dfu: "17.0 DFU" }));
    expect(stacks.some((s) => /Ceiling|Roof/.test(s.levels))).toBe(false);
    expect(r.report?.find((x) => x.label === "DFU total, each stack once")?.value).toBe("19.0 DFU");
    expect(r.report?.find((x) => x.label === "Datum levels (not floors)")?.value).toEqual(["L1 Ceiling", "Roof"]);
    expect(r.model.elements["sched-stack-dfu"]).toMatchObject({ kind: "view", viewType: "schedule" });
  }, 120_000);

  it("grouped-row-locked-item on Showcase: the G-466 row edit changes the unlocked markers and leaves ZM-2 (#2317)", async () => {
    const r = await runExample(KIT_EXAMPLE_SOURCES["grouped-row-locked-item"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(r.report?.find((x) => x.label === "Changed")?.value).toEqual(["zm-1", "zm-3"]);
    expect(r.report?.find((x) => x.label === "Asks first")?.value).toEqual(["Changes 2 of 3 items on this row. 1 is locked and stays as it is."]);
    const zone = (id: string) => { const el = r.model.elements[id]; return el?.kind === "part" ? el.values.zone_note : undefined; };
    expect(["zm-1", "zm-2", "zm-3"].map(zone)).toEqual(["West", "South", "West"]);
  }, 120_000);

  it("grouped-row-locked-item on a new model: builds the markers, locks one and leaves it out", async () => {
    const r = await run("grouped-row-locked-item");
    expect(r.report?.find((x) => x.label === "Changed")?.value).toEqual(["zm-1", "zm-3"]);
    expect(r.report?.find((x) => x.label === "Asks first")?.value).toEqual(["Changes 2 of 3 items on this row. 1 is locked and stays as it is."]);
  }, 120_000);

  it("schedule-csv-dry-run on Showcase: checks the CSV against G-467's schedule, then fills only the ready lines (#2320)", async () => {
    const r = await runExample(KIT_EXAMPLE_SOURCES["schedule-csv-dry-run"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(r.report?.find((x) => x.label === "Ready lines")?.value).toEqual([2, 4]);
    expect(r.report?.find((x) => x.label === "Dry run")?.value).toEqual([
      "2 CSV-2: ready",
      expect.stringMatching(/^3 CSV-1: invalid \(Say which unit/),
      "4 CSV-4: ready",
      "5 CSV-8: no_row (No schedule row has MARK CSV-8.)",
    ]);
    const values = (id: string) => { const el = r.model.elements[id]; return el?.kind === "part" ? el.values : undefined; };
    expect(values("csv-2")).toMatchObject({ run_length: 1800, supplier_note: "Measured on second visit" });
    expect(values("csv-4")).toMatchObject({ run_length: 3100, supplier_note: "Duplicate resolved" });
    // The line with no unit was reported and never chosen: CSV-1 keeps G-467's values.
    expect(values("csv-1")).toMatchObject({ run_length: 2500, supplier_note: "Checked on site" });
  }, 120_000);

  it("schedule-csv-export on Showcase: writes G-467's schedule as CSV, reads it back by mark with nothing to change, then asks for the file (#2307, #2320)", async () => {
    const r = await runExample(KIT_EXAMPLE_SOURCES["schedule-csv-export"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(r.report?.find((x) => x.label === "Headings")?.value).toEqual(["MARK", "RUN LENGTH (ft)", "NOTE"]);
    expect(String(r.report?.find((x) => x.label === "CSV")?.value)).toMatch(/^MARK,RUN LENGTH \(ft\),NOTE\r\nCSV-1,8\.202099737532809,Checked on site\r\n/);
    expect(r.report?.find((x) => x.label === "Read back")?.value).toMatchObject({ lines: 4, changed: [], unmatched: [] });
    // The host wrote the file through the csv export target: the same bytes the script read, counted on its row.
    const [file] = r.exported ?? [];
    expect([file?.target, file?.mime, file?.fileName]).toEqual(["csv", "text/csv", "equipment-schedule.csv"]);
    expect(file?.metadata).toMatchObject({ counts: { rows: 4, columns: 3, protected_cells: 0 } });
    const bytes = await readFile(file!.filePath!);
    expect(bytes[0]).not.toBe(0xef); // no byte-order mark
    expect(bytes.toString("utf8")).toBe(r.report?.find((x) => x.label === "CSV")?.value);
  }, 120_000);

  it("schedule-csv-export on a new model: places four markers, then writes and reads back their schedule", async () => {
    const r = await run("schedule-csv-export");
    const text = String(r.report?.find((x) => x.label === "CSV")?.value);
    // 2438.4 mm is 8 ft exactly; quotes are doubled and a comma is quoted.
    expect(text).toMatch(/\r\nCSV-1,8\.202099737532809,"Checked, on site"\r\nCSV-2,,Length to follow\r\nCSV-3,8,"Marked ""hold"""\r\n/);
    expect(r.report?.find((x) => x.label === "Read back")?.value).toMatchObject({ lines: 4, changed: [], unmatched: [] });
    const [file] = r.exported ?? [];
    expect(file?.filePath && (await readFile(file.filePath, "utf8"))).toBe(text);
  }, 120_000);

  it("drawing-index: a live list of the sheets in set order, under discipline headings, its numbers and titles on the left", async () => {
    const r = await run("drawing-index");
    expect(r.report?.find((x) => x.label === "Drawing index")?.value).toEqual([["G-001", "Cover and drawing index"], ["S-901", "Foundation plan"], ["A-901", "First floor plan"], ["A-902", "North and south exterior elevations"]]);
    const saved = r.model.elements["sched-drawing-index"];
    expect(saved?.kind === "view" ? saved.props?.scheduleV2?.columns.map((c) => c.align) : null).toEqual(["left", "left", undefined]);
    expect(saved?.kind === "view" ? saved.props?.scheduleV2?.groups.map((g) => [g.path, g.header]) : null).toEqual([["discipline", true]]);
  }, 120_000);

  it("schedule-pick-values on Showcase: in keeps the picked stacks, not_in the others (#1296)", async () => {
    const r = await runExample(KIT_EXAMPLE_SOURCES["schedule-pick-values"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(r.report?.find((x) => x.label === "Picked stacks")?.value).toEqual(["1", "3"]);
    const others = r.report?.find((x) => x.label === "Other stacks")?.value as string[];
    expect(others).toContain("2");
    expect(others.filter((n) => n === "1" || n === "3" || !n)).toEqual([]);
    const saved = r.model.elements["sched-picked-stacks"];
    expect(saved?.kind === "view" && saved.props?.scheduleV2?.showAutoCount).toBe(false);
    expect(saved?.kind === "view" ? saved.props?.scheduleV2?.filters : null).toEqual([{ path: "stack.number", op: "in", value: ["1", "3"] }]);
  }, 120_000);

  it("schedule-stored-values: a schedule reads the values a script stored on its beams, and follows a change", async () => {
    const r = await run("schedule-stored-values");
    const rows = (label: string) => r.report?.find((x) => x.label === label)?.value;
    expect(rows("As stored")).toEqual([["SB-1", "Shop", 10, true], ["SB-3", "Shop", 8, false], ["SB-2", "Field", 2.5, false]]);
    expect(rows("After SB-2 changed")).toEqual([["SB-2", "Field", 12, true], ["SB-1", "Shop", 10, true], ["SB-3", "Shop", 8, false]]);
    expect(r.model.elements["sched-stored-values"]).toMatchObject({ kind: "view", viewType: "schedule" });
  }, 120_000);

  it("riser-trap-arm: a side branch off a vertical riser with no height takes the waste's height and falls to its tee (#1243)", async () => {
    const r = await run("riser-trap-arm");
    const value = r.report?.find((x) => x.label === "riser-trap-arm")?.value as { tee: { label: string } | null; wasteHeightMm: number; teeHeightMm: number; fallIn: number } | undefined;
    if (!value) throw new Error("Expected the riser-trap-arm report");
    expect(value.tee?.label).toBe("Sanitary tee");
    // The waste of builtin:lavatory-wall@1 placed on the floor; the arm meets it there.
    expect(value.wasteHeightMm).toBeCloseTo(613.6, 1);
    // 4 ft at 1/4 in. per ft, less the riser's half width: about an inch below the waste.
    expect(value.teeHeightMm).toBeLessThan(value.wasteHeightMm);
    expect(value.fallIn).toBeGreaterThan(0.75);
    expect(value.fallIn).toBeLessThanOrEqual(1);
    const lav = ofKind(r.model, "part").find((p) => field<string>(p, "mark") === "LAV-R");
    expect(lav && runNeighbours(r.model.elements, `${lav.id}#waste`).length).toBeGreaterThan(0);
    expect(r.label).toBe("LAV-R's trap arm off the 2 in. riser at the waste's height, falling 1/4 in. per ft to the tee");
  }, 120_000);

  it("commercial-kitchen-dwv-grease: sanitary, grease and clear-water drains kept apart, and every fixture vented", async () => {
    const { model: m } = await run("commercial-kitchen-dwv-grease");
    const pipes = ofKind(m, "run_segment") as unknown as { systemId: string }[];
    expect([...new Set(pipes.map((p) => p.systemId))].sort()).toEqual(["gw-1", "iw-1", "san-1", "vent-1"]);
    // Each of the eight fixtures, the floor sinks and floor drain too, has its vent connector joined.
    const fixtures = ofKind(m, "part").filter((p) => /^(WC|L|SK|FS|MS|FD)-/.test(String(field<string>(p, "mark"))));
    expect(fixtures).toHaveLength(8);
    const unvented = fixtures.filter((f) => !runNeighbours(m.elements, `${f.id}#v`).some((nb) => field<string>(m.elements[nb], "systemId") === "vent-1"));
    expect(unvented.map((f) => field<string>(f, "mark"))).toEqual([]);
  }, 120_000);

  it("cleanout-equivalents: proposes exactly what the cleanout check flags, crediting fixture traps, and the check is then clear (#1301, #1302)", async () => {
    const r = await run("cleanout-equivalents");
    const value = (r.report?.find((x) => x.label === "Cleanouts")?.value ?? {}) as { checkBefore?: string[]; proposed?: string[]; placed?: string[]; checkAfter?: number; rules?: Record<string, unknown> };
    expect(r.label).toBe("2 cleanouts proposed; 0 still flagged");
    expect(value.checkBefore?.join(" | ")).toMatch(/708\.1\.3.*\| .*708\.1\.4/);
    expect(value.proposed?.map((p) => p.split(":")[0]).sort()).toEqual(["direction_change", "sewer_connection"]);
    expect(value.placed?.every((id) => id.endsWith("-part"))).toBe(true);
    expect(value.checkAfter).toBe(0);
    expect(value.rules).toMatchObject({ requireAtStackBase: false, requireAtUpperEnd: false, creditEquivalents: true, directionChangeRunFt: 40 });
    const placed = (value.placed ?? []).map((id) => field<string>(r.model.elements[id], "typeId"));
    expect(placed.sort()).toEqual(["plumbing.cleanout_inline.pvc.0200", "plumbing.cleanout_inline.pvc.0400"]);
  }, 120_000);

  it("plumbing-venting-check: the venting rules run by name; a floor drain 6 ft from its wet vent passes, 10 ft is reported (#1128)", async () => {
    const value = (r: ExampleRun) => (r.report?.find((x) => x.label === "Venting check")?.value ?? {}) as { rules?: string[]; findings?: number; byRule?: Record<string, number>; messages?: string[]; trapToVentMaxFtByTrapIn?: Record<string, number> };
    const pass = await run("plumbing-venting-check");
    expect(pass.label).toBe("Bathroom group on a wet vent: venting rules pass");
    // checks.rules found the venting rules, the new ones among them, and onlyRules ran those alone.
    expect(value(pass).rules).toEqual(expect.arrayContaining(["unvented-fixture-trap", "trap-arm-length", "trap-arm-fall", "fixture-drain-vertical-before-vent", "wet-vent-order", "wet-vent-connections", "dry-vent-rise", "dry-vent-rise-review", "vent-drain-back", "air-admittance-valve-check", "vent-roof-terminal", "vent-roof-review", "vent-header-sizing", "vent-header-review"]));
    expect(value(pass)).toMatchObject({ findings: 0, byRule: {}, trapToVentMaxFtByTrapIn: { "1.25": 5, "1.5": 6, "2": 8, "3": 12, "4": 16 } });
    // The lavatory's vent is joined, and the water closet and floor drain have none of their own: the branch vents them.
    const joined = (id: string) => runNeighbours(pass.model.elements, `${id}#v`).length > 0;
    expect([joined("venting-check-lav"), joined("venting-check-wc"), joined("venting-check-fd")]).toEqual([true, false, false]);

    // The same script with the floor drain 10 ft from the branch: a 2 in. trap is allowed 8 ft (IPC Table 909.1), and 10 ft at 1/4 in. per ft falls 2-1/2 in.
    const far = await runExample((KIT_EXAMPLE_SOURCES["plumbing-venting-check"] ?? "").replace("default: ft(6)", "default: ft(10)"), { repoRoot: REPO_ROOT, modelId: "plumbing-venting-check-far" });
    expect(far.label).toBe("Bathroom group on a wet vent: 2 venting finding(s)");
    expect(value(far).byRule).toEqual({ "trap-arm-length": 1, "trap-arm-fall": 1 });
    expect(value(far).messages?.join(" | ")).toMatch(/VC-FD1 .*2 in\. trap allows 8 ft \(IPC Table 909\.1\)/);

    // The same script with the lavatory's vent left open at 9 ft, under the roof that starts at 10 ft.
    const low = await runExample((KIT_EXAMPLE_SOURCES["plumbing-venting-check"] ?? "").replace("default: ft(12)", "default: ft(9)"), { repoRoot: REPO_ROOT, modelId: "plumbing-venting-check-low" });
    expect(value(low).byRule).toEqual({ "vent-roof-review": 1 });
    expect(value(low).messages?.join(" | ")).toMatch(/ends open .* below the top of the roof modeled over it/);

    // With a cap on that vent no air reaches the lavatory, or the water closet and floor drain its drain wet vents: one error for the three.
    const capped = await runExample((KIT_EXAMPLE_SOURCES["plumbing-venting-check"] ?? "").replace("(the check then reports it)\", default: false", "(the check then reports it)\", default: true"), { repoRoot: REPO_ROOT, modelId: "plumbing-venting-check-capped" });
    expect(value(capped).byRule).toEqual({ "unvented-fixture-trap": 1 });
    expect(value(capped).messages?.join(" | ")).toMatch(/^The vent serving VC-FD1, VC-L1, VC-WC1 is capped at every end/);
  }, 120_000);

  it("door-clearance-mep: a drain stack in front of an exterior door is an error; a pipe above the head and a sink beside it are clear", async () => {
    type Out = { findings?: { severity: string; elements: string[]; message: string }[]; irc?: string[]; landing60in?: string[]; linkedDoors?: number; parameters?: { name: string; value: unknown }[] };
    const r = await run("door-clearance-mep");
    const out = (r.report?.find((x) => x.label === "Door clearance")?.value ?? {}) as Out;
    expect(r.label).toMatch(/^Door DC-1: [1-9]\d* drain stack finding\(s\), 1 low beam finding, 1 channel note\. Overhead pipe, sink, door hardware and footing clear$/);
    const beam = ofKind(r.model, "beam").find((b) => b.kind === "beam" && b.values?.mark === "DC-B1");
    expect(beam).toBeDefined();
    expect(out.findings?.some(f => f.elements.includes(beam!.id))).toBe(true);
    const door = ofKind(r.model, "opening").find((o) => field<string>(o, "mark") === "DC-1");
    expect(door).toBeDefined();
    expect(out.findings?.length).toBeGreaterThan(0);
    const notes = out.findings?.filter(f => f.severity === "info");
    expect(notes).toEqual([expect.objectContaining({ message: expect.stringContaining("beside its landing"), elements: expect.arrayContaining([door?.id]) })]);
    const rolling = ofKind(r.model, "opening").find((o) => field<string>(o, "mark") === "DC-2");
    const panel = ofKind(r.model, "part").find((p) => field<string>(p, "mark") === "DC-P1");
    expect(rolling).toBeDefined();
    expect(panel).toBeDefined();
    const warnings = out.findings?.filter(f => f.severity === "warning");
    expect(warnings).toEqual([{
      severity: "warning",
      elements: [rolling?.id, panel?.id],
      message: expect.stringMatching(/Door DC-2.*rolling door approach.*coordination check/),
    }]);
    for (const f of out.findings ?? []) {
      if (f === notes?.[0] || f === warnings?.[0]) continue;
      expect(f).toMatchObject({ severity: "error" });
      expect(f.elements).toContain(door?.id);
      expect(f.message).toMatch(/Door DC-1 \(exterior\).*landing.*assumed 2021 IBC 1010\.1\.5\/VCC 44 in\.; set code_basis/);
    }
    expect(ofKind(r.model, "component").filter((c) => c.kind === "component" && c.category === "rebar")).toHaveLength(8);
    expect(out.irc?.join(" | ")).toMatch(/clear floor: IRC R311\.3\/VRC 36 in\./);
    expect(out.landing60in?.join(" | ")).toMatch(/60 in\. set/);
    expect(out.linkedDoors).toBe(0);
    expect(out.parameters?.map((p) => p.name)).toEqual(["code_basis", "landing_depth_in", "width_allowance_in"]);
  }, 120_000);

  it("wall-type-thickness: warns on the wall drawn thinner than its type, names both thicknesses, and clears once the wall takes its type", async () => {
    type Out = { bendIds?: string[]; rule?: { id: string; severity: string; pack: string } | null; findings?: { severity: string; elements: string[]; message: string }[]; afterFix?: string[] | null };
    const r = await run("wall-type-thickness");
    const out = (r.report?.find((x) => x.label === "Wall thickness against its type")?.value ?? {}) as Out;
    expect(out.rule).toMatchObject({ id: "wall-thickness-differs-from-type", severity: "warning", pack: "coordination" });
    expect(out.findings).toHaveLength(1);
    expect(out.findings?.[0]).toMatchObject({ severity: "warning" });
    expect(out.findings?.[0]?.elements).toContain("example-partition-p6");
    expect(out.findings?.[0]?.message).toMatch(/is 4\.5" thick, but its type Partition P6 is 6" \(1\.5" thinner\)/);
    expect(r.label).toBe("1 wall differs from its type: 4 1/2 in. wall, 6 in. type (the report has the message)");
    const walls = ofKind(r.model, "wall").filter((w) => field<string>(w, "typeId") === "example-partition-p6");
    const atBend = walls.filter(w => out.bendIds?.includes(w.id));
    expect(atBend.map(w => field<number>(w, "thickness"))).toEqual([152.4, 152.4, 152.4]);
    const straight = walls.filter(w => !out.bendIds?.includes(w.id));
    expect(straight.map(w => field<number>(w, "thickness")).sort()).toEqual([114.3, 152.4]);
    // With fix, building.setType puts the thinner wall on its type's 6 in. and the warning clears.
    const fixed = await runExample((KIT_EXAMPLE_SOURCES["wall-type-thickness"] ?? "").replace("default: false", "default: true"), { repoRoot: REPO_ROOT, modelId: "wall-type-thickness-fix" });
    expect(fixed.label).toBe("Thinner wall set to its type: 0 finding(s) left");
    expect(ofKind(fixed.model, "wall").filter((w) => field<string>(w, "typeId") === "example-partition-p6").map((w) => field<number>(w, "thickness"))).toEqual([152.4, 152.4, 152.4, 152.4, 152.4]);
  }, 120_000);

  it("title-block-fit: long values wrap to fit and pass Print Proof; a value too long for any slot and a plan under the title block are reported", async () => {
    const r = await run("title-block-fit");
    expect(r.label).toBe("Fit long title block values and proof the sheets");
    const value = r.report?.find((x) => x.label.startsWith("S-611:"))?.value as { fits: { findings: string[] }; tooLong: { findings: string[]; messages: string[] } };
    expect(value.fits.findings).toEqual([]);
    expect(value.tooLong).toMatchObject({ counts: { title_block_overflow: 1, viewport_overhang: 1 } });
    expect(value.tooLong.findings).toEqual(["title_block_overflow", "viewport_overhang"]);
    expect(value.tooLong.messages[0]).toMatch(/title block client .* does not fit its 3\.701" slot even at 0\.071" text/);
    expect(ofKind(r.model, "sheet").map((s) => field<string>(s, "number")).sort()).toEqual(["S-611", "S-612"]);
  }, 120_000);

  it("sheet-layout-edits: a viewport moved down the sheet (top-left frame), a static table's rows edited, a sheet note, and the custom title block reported", async () => {
    const r = await run("sheet-layout-edits");
    expect(r.label).toBe("Lay out a sheet, move its plan, edit its table and note the frame");
    const sheet = ofKind(r.model, "sheet").find((s) => field<string>(s, "number") === "G-062");
    expect(sheet).toBeDefined();
    const vps = ofKind(r.model, "viewport").filter((v) => field<string>(v, "sheetId") === sheet?.id);
    const plan = vps.find((v) => field<string>(v, "viewId") === ofKind(r.model, "view").find((x) => field<string>(x, "name") === "Level 1 - Key Plan (Sheet Edits)")?.id);
    // Placed at (250, 200) and moved by (+40, +60): y grew, so it sits LOWER on the sheet.
    expect(field<{ x: number; y: number }>(plan, "center")).toEqual({ x: 290, y: 260 });
    const table = ofKind(r.model, "view").find((x) => field<string>(x, "name") === "DESIGN CRITERIA (SHEET EDITS)");
    const rows = field<{ scheduleV2: { source: { rows: Record<string, string>[] } } }>(table, "props")?.scheduleV2.source.rows;
    expect(rows).toEqual([
      { item: "Climate Zone", value: "4A" },
      { item: "Occupancy", value: "B (business)" },
      { item: "Energy Code", value: "IECC 2021" },
    ]);
    const notes = ofKind(r.model, "drawing_item").filter((d) => field<string>(d, "ownerId") === sheet?.id && field<string>(d, "shape") === "text");
    expect(notes).toHaveLength(1);
    const value = r.report?.find((x) => x.label.startsWith("G-062:"))?.value as { sheet: { titleBlock: string; titleBlockSource: string; viewports: number } };
    expect(value.sheet.titleBlockSource).toBe("library");
    expect(value.sheet.titleBlock).not.toBe("arch_d_mutinybim");
    expect(value.sheet.viewports).toBe(2);
  }, 120_000);

  it("duct-riser-opposed-branches: unit exhaust branches leave a shaft riser north and south at one height; an opposed pair on a level main is a warning (#1247)", async () => {
    const r = await run("duct-riser-opposed-branches");
    const value = (r.report?.find((x) => x.label === "routed")?.value ?? {}) as { opposedTakeoffWarnings?: number; messages?: string[] };
    // Three takeoffs at 8'-6" on the riser (north, south, east), none refused, and the riser's takeoffs draw no warning.
    const onRiser = ofKind(r.model, "run_fitting").filter((f) => field<{ segmentId: string }>(f, "host")?.segmentId === "ea-riser-s1");
    expect(onRiser).toHaveLength(3);
    expect(new Set(onRiser.map((f) => field<{ s: number }>(f, "host")?.s)).size).toBe(1);
    expect(value.opposedTakeoffWarnings).toBe(1);
    expect(value.messages?.[0]).toMatch(/^Opposed takeoffs 0'-0" apart on .*12"x8" exhaust air duct/);
    expect(r.label).toBe(`Shaft riser: unit 1 north and unit 2 south at 8'-6"; 1 opposed-takeoff warning(s) on the level main`);
  }, 120_000);

  it("fitting-finish: elbows take their straights' finish; the pipe elbow takes copper of its own and gives it up again", async () => {
    const looks = "Materials seen on each corner";
    const r = await run("fitting-finish");
    expect(r.report?.find((x) => x.label === looks)?.value).toEqual({ pipe: 1, duct: 1 });
    expect(r.model.elements["white-f1"]).not.toHaveProperty("values");
    const source = KIT_EXAMPLE_SOURCES["fitting-finish"] ?? "";
    const seen = (body: Readonly<Record<string, unknown>> | null) => (body?.report as readonly { label: string; value: unknown }[] | undefined)?.find((x) => x.label === looks)?.value;
    const own = await runScriptThroughCoreTools(starterModel("finish-own"), source, { repoRoot: REPO_ROOT, apply: true, values: { elbow: "own" } });
    expect(seen(own.preview)).toEqual({ pipe: 2, duct: 1 });
    expect(own.model.elements["white-f1"]).toMatchObject({ values: { "material.id": "plumbing_gas.copper_type_l" } });
    const cleared = await runScriptThroughCoreTools(starterModel("finish-cleared"), source, { repoRoot: REPO_ROOT, apply: true, values: { elbow: "cleared" } });
    expect(seen(cleared.preview)).toEqual({ pipe: 1, duct: 1 });
    expect(cleared.model.elements["white-f1"]).not.toHaveProperty("values");
  }, 120_000);

  it("short-leg-elbows: a short round jog on smooth r/D 1 elbows; the system's own elbows are refused naming them; unvaned mitred elbows carry a preview warning", async () => {
    const r = await run("short-leg-elbows");
    const placed = r.report?.find((x) => x.label === "Elbows placed")?.value;
    expect(placed).toEqual([{ id: "oa-jog-f1", family: "duct.elbow.round_smooth", r_over_d: 1 }, { id: "oa-jog-f2", family: "duct.elbow.round_smooth", r_over_d: 1 }]);
    expect(r.report?.some((x) => x.label.startsWith("Warning"))).toBe(false);
    const source = KIT_EXAMPLE_SOURCES["short-leg-elbows"] ?? "";
    const system = await runScriptThroughCoreTools(starterModel("short-leg-system"), source, { repoRoot: REPO_ROOT, apply: false, values: { elbow: "system" } });
    expect(JSON.stringify(system.preview)).toContain(`fittings: { elbow_round: { family: \\"duct.elbow.round_smooth\\", params: { r_over_w: 1 } } } (Smooth round elbow) leaves room.`);
    const mitred = await runScriptThroughCoreTools(starterModel("short-leg-mitred"), source, { repoRoot: REPO_ROOT, apply: false, values: { elbow: "mitred" } });
    expect(mitred.preview).toMatchObject({ status: "previewed" });
    const warning = (mitred.preview?.report as readonly { label: string; value: unknown }[] | undefined)?.find((x) => x.label.startsWith("Warning"));
    expect(warning?.label).toBe("Warning: step 1 (route_run) made a last-resort fitting");
    expect(warning?.value).toMatch(/^Warning: oa-jog-f1 and oa-jog-f2 are Mitred elbow, no vanes, a last resort: an unvaned mitred elbow can have high pressure loss at 90°/);
  }, 120_000);

  it("cap-open-duct-riser: an open riser foot capped in place, a dead leg capped at its tap's end clearance, one trimmed to a height and capped (#1345)", async () => {
    const r = await run("cap-open-duct-riser");
    const value = (r.report?.find((x) => x.label === "capped")?.value ?? {}) as { openFeetBefore?: number; openFeetAfter?: number; footMm?: Record<string, number> };
    expect(value).toEqual({ openFeetBefore: 3, openFeetAfter: 0, footMm: { a: 305, b: 614, c: 610 } });
    const seg = (id: string) => r.model.elements[id] as unknown as { start: { z: number }; end: { z: number }; links: { start?: { elementId: string }; end?: { elementId: string } }; branches: string[] };
    for (const name of ["a", "b", "c"]) {
      const piece = seg(`demo-oa-${name}-s1`);
      const foot = piece.start.z < piece.end.z ? "start" : "end";
      const cap = r.model.elements[piece.links[foot]?.elementId ?? ""];
      expect(field<string>(cap, "fittingType")).toBe("cap");
      // The tap stays on the riser, clear of the capped end.
      expect(piece.branches).toHaveLength(1);
    }
    // A was capped where it was: its foot still at 1 ft. B stops at the tap (3 ft) less the 300 mm end clearance.
    const b = seg("demo-oa-b-s1");
    const tapB = r.model.elements[b.branches[0]!];
    expect(field<{ z: number }>(tapB, "position")!.z - Math.min(b.start.z, b.end.z)).toBeCloseTo(300, 0);
    expect(r.label).toBe("Capped 3 open riser feet: A in place, B at its tap's end clearance, C at the height given");
  }, 120_000);

  it("unit-drop-to-fitting: each rectangular drop between a unit's opening and the box below covers both openings, square and turned 30°", async () => {
    const r = await run("unit-drop-to-fitting");
    const reported = (r.report?.find((x) => x.label === "Drop sections against the unit openings")?.value ?? []) as readonly { unit: string; segment: string; turnedDeg: number; ductWidthAxis: { x: number; y: number }; matches: boolean }[];
    expect(reported.map((d) => [d.unit, d.segment, d.turnedDeg, d.matches])).toEqual([["RTU-1", "sa-drop-1-s1", 0, true], ["RTU-2", "sa-drop-2-s1", 30, true]]);
    expect(reported[0]?.ductWidthAxis).toMatchObject({ x: 1, y: 0 });
    expect(reported[1]?.ductWidthAxis.x).toBeCloseTo(Math.cos(Math.PI / 6), 5);
    expect(reported[1]?.ductWidthAxis.y).toBeCloseTo(Math.sin(Math.PI / 6), 5);
    const plan = (points: readonly { x: number; y: number }[]) => points.map((q) => `${Math.round(q.x)},${Math.round(q.y)}`).sort();
    for (const n of [1, 2]) {
      const seg = r.model.elements[`sa-drop-${n}-s1`];
      if (seg?.kind !== "run_segment") throw new Error(`drop ${n} is missing`);
      // One plumb piece, joined straight to the two connectors: nothing but the openings says which way it lies.
      expect(ofKind(r.model, "run_fitting")).toHaveLength(0);
      expect(seg.widthAxis).toBeUndefined();
      const ring = segmentRings(r.model.elements, seg).start;
      const drawn = [0, 1, 2, 3].map((k) => ringPoint(ring, Math.PI / 4 + (k * Math.PI) / 2));
      for (const [end, connectorId] of [["start", "supply"], ["end", "feed"]] as const) {
        const link = seg.links[end];
        expect(link?.port).toBe(connectorId);
        const part = r.model.elements[link?.elementId ?? ""];
        const type = part?.kind === "part" ? r.model.elements[part.typeId] : undefined;
        if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error(`drop ${n} ${end} joins no part`);
        const at = partConnector(part, type, connectorId)!;
        // The opening's corners from the part alone: 24" along its own +X, 12" across, turned with the part.
        const a = (part.rotationDeg * Math.PI) / 180;
        const [ux, uy] = [Math.cos(a), Math.sin(a)];
        const opening = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([sw, sh]) => ({ x: at.position.x + sw! * 304.8 * ux - sh! * 152.4 * uy, y: at.position.y + sw! * 304.8 * uy + sh! * 152.4 * ux }));
        expect(plan(drawn)).toEqual(plan(opening));
      }
    }
    expect(r.model.elements["sa-drop-2-s1"]).toMatchObject({ kind: "run_segment", size: { shape: "rect", width: 609.6, height: 304.8 } });
  }, 120_000);

  it("copy-to-typical-floors: unit 1B's runs, tap, diffusers and soffit copied to Levels 2 and 3 with links rewired and the main's end open (#1275); unit 1A rejoined to each floor's air handler (#1372)", async () => {
    const r = await run("copy-to-typical-floors");
    const levelOf = (id: string) => field<string>(r.model.elements[id], "levelId");
    // 13 elements per floor: 2 diffusers, the trunk's 2 segments and 2 fittings, the branch's 3 segments and 3 fittings (its tap included), the soffit.
    for (const [token, level] of [["2b", "Level 2"], ["3b", "Level 3"]] as const) {
      const ids = Object.keys(r.model.elements).filter((id) => id.includes(`-${token}-`));
      expect(ids).toHaveLength(13);
      const levelId = ofKind(r.model, "level").find((l) => field<string>(l, "name") === level)?.id;
      expect(new Set(ids.map(levelOf))).toEqual(new Set([levelId]));
      expect(field<{ segmentId: string }>(r.model.elements[`sa-${token}-br-f3`], "host")?.segmentId).toBe(`sa-${token}-trunk-s1`);
      expect(field<{ neck: { elementId: string } }>(r.model.elements[`sd-${token}-1`], "links")?.neck.elementId).toBe(`sa-${token}-trunk-f2`);
      expect(field<{ start?: unknown }>(r.model.elements[`sa-${token}-trunk-s1`], "links")?.start).toBeUndefined();
      expect(field<number>(r.model.elements[`soffit-${token}-1`], "heightMm")).toBeCloseTo(9 * 304.8, 3);
    }
    expect(field<string>(r.model.elements["sd-2b-1"], "mark")).toBe("2B-SD-1");
    expect(field<{ end: { elementId: string } }>(r.model.elements["sa-typical-main-s1"], "links")?.end.elementId).toBe("sa-1b-trunk-s1");
    // #1372: unit 1A, fed from an air handler on every floor, copies with its trunk rejoined to 2A-AH and 3A-AH: zero open ends.
    for (const token of ["2a", "3a"]) {
      expect(field<{ start?: { elementId: string; port: string } }>(r.model.elements[`sa-${token}-trunk-s1`], "links")?.start).toEqual({ elementId: `ah-${token}`, port: "supply" });
      expect(field<Record<string, { elementId: string; port: string }>>(r.model.elements[`ah-${token}`], "links")).toEqual({ supply: { elementId: `sa-${token}-trunk-s1`, port: "start" } });
      expect(field<string>(r.model.elements[`sd-${token}-1`], "mark")).toBe(`${token.toUpperCase()}-SD-1`);
    }
    expect(field<{ supply: { elementId: string } }>(r.model.elements["ah-1a"], "links")?.supply.elementId).toBe("sa-1a-trunk-s1");
    expect(r.label).toBe("Copied units 1B (13 elements, 2 open ends at the shared main) and 1A (5 elements, rejoined to ah-2a and ah-3a, 0 open ends) to Level 2 and Level 3");
  }, 120_000);

  it("change-height: unit 1C's supply tree lowered 250 mm with its tee and registers while the riser shrinks; the Level 2 copy sits 70 mm lower with its riser stretched (#1377)", async () => {
    const r = await run("change-height");
    const z = (id: string) => field<{ z: number }>(r.model.elements[id], "end")!.z;
    const zStart = (id: string) => field<{ z: number }>(r.model.elements[id], "start")!.z;
    const offset = (id: string) => field<number>(r.model.elements[id], "offsetMm")!;
    // Level 1: the tree at 10'-0" less 250 mm; the riser still starts on 1C-AH's supply, 20" up.
    expect(offset("bearer-1c")).toBeCloseTo(10 * 304.8 - 250, 3);
    expect(offset("bt-1c")).toBeCloseTo(10 * 304.8 - 250, 3);
    for (const id of ["sr-1c-n", "sr-1c-s", "sr-1c-ne", "sr-1c-se"]) expect(offset(id)).toBeCloseTo(10 * 304.8 - 250, 3);
    expect(zStart("sa-1c-riser-s1")).toBeCloseTo(20 * 25.4, 3);
    expect(field<{ start: { elementId: string } }>(r.model.elements["sa-1c-riser-s1"], "links")?.start.elementId).toBe("ah-1c");
    expect(offset("ah-1c")).toBe(0);
    // Level 2: the copy joined to 2C-AH and 70 mm lower than the source was; its riser stretched to reach it.
    expect(offset("bt-2c")).toBeCloseTo(10 * 304.8 - 70, 3);
    expect(field<{ start: { elementId: string } }>(r.model.elements["sa-2c-riser-s1"], "links")?.start.elementId).toBe("ah-2c");
    // The source riser was 250 mm longer before it was lowered; the copy's is 70 mm shorter than that.
    expect(z("sa-2c-riser-s1") - zStart("sa-2c-riser-s1")).toBeCloseTo(z("sa-1c-riser-s1") + 250 - zStart("sa-1c-riser-s1") - 70, 3);
    expect(r.label).toBe("Lowered unit 1C 250 mm (16 pieces, 6 of them parts; sa-1c-riser-s1 stretched) and copied it to Level 2 70 mm lower (sa-2c-riser-s1 stretched)");
  }, 120_000);

  it("air-schematic-fit: the supply air schematic fits the width asked, with its title and notes, one station per damper and caps with no airflow", async () => {
    const r = await run("air-schematic-fit");
    const els = r.model.elements;
    // The system: six dampers cut into the branches, three capped ends, eight diffusers.
    const dampers = ofKind(r.model, "part").filter((p) => /^fit-vd\d-part$/.test(p.id));
    expect(dampers.map((p) => field<string>(p, "mark")).sort()).toEqual(["VD-F1", "VD-F2", "VD-F3", "VD-F4", "VD-F5", "VD-F6"]);
    expect(ofKind(r.model, "run_fitting").filter((f) => f.id.startsWith("fit-sa-") && field<string>(f, "fittingType") === "cap")).toHaveLength(3);
    expect(ofKind(r.model, "part").filter((p) => /^fit-sd-\d$/.test(p.id))).toHaveLength(8);
    // Three live schematics of it; two placed, each on its own sheet.
    const views = ofKind(r.model, "view").filter((v) => field<{ diagram?: { kind: string } }>(v, "props")?.diagram?.kind === "air_schematic");
    expect(views.map((v) => field<string>(v, "name")).sort()).toEqual(["Supply air schematic, as drawn", "Supply air schematic, fitted", "Supply air schematic, sheet 2 of 2"]);
    const size = (label: string) => r.report?.find((x) => x.label.startsWith(label))?.value as { widthMm: number; heightMm: number; scale: null; placed: { box: { xMm: number; widthMm: number } } | null };
    // As drawn it is wider than the 400 mm asked; fitted it is inside 400 mm plus the 8 mm margin each side.
    expect(size("As drawn").widthMm).toBeGreaterThan(416);
    expect(size("Fitted to 400 mm").widthMm).toBeLessThanOrEqual(416);
    expect(size("Fitted to 400 mm").placed?.box).toMatchObject({ xMm: 40, widthMm: size("Fitted to 400 mm").widthMm });
    expect(size("Sheet 2 of 2").widthMm).toBeLessThan(size("As drawn").widthMm);
    expect(r.report?.find((x) => x.label.startsWith("Sheet M-602"))?.label).toBe("Sheet M-602: 0 frame finding(s)");
    // What the fitted sheet prints: the title, the notes, each mark once, the fraction in plain digits, and no "0 CFM".
    const sheet = ofKind(r.model, "sheet").find((s) => field<string>(s, "number") === "M-602")!;
    const svg = sceneToSvg(buildSheetSceneFor(r.model, sheet.id, { projectName: "Sample" }), { monochrome: true });
    const text = svg.replace(/<[^>]+>/g, "\u0001");
    const flat = svg.replace(/<[^>]+>/g, "").replace(/[\s\u00a0]+/g, " ");
    expect(flat).toContain("SUPPLY AIR SCHEMATICNOTES:1. BALANCE EVERY VOLUME DAMPER TO THE AIRFLOW SHOWN AT ITS DIFFUSER.2. A CAPPED END CARRIES NO AIR.");
    for (let k = 1; k <= 6; k++) expect(text.split(`\u0001VD-F${k}\u0001`).length - 1).toBe(1);
    expect(text.split("\u0001Y-F\u0001").length - 1).toBe(1);
    expect(flat).toContain("13-7/8&quot;X10&quot;");
    expect(text).not.toMatch(/\u00010 CFM\u0001/);
    expect(flat).not.toContain("?");
    expect(els[sheet.id]).toBeDefined();
    expect(r.label).toMatch(/^Air schematic fitted from \d+ mm to \d+ mm wide on M-602; sheet 2 of 2 on M-603$/);
  }, 120_000);

  it("change-level: roof equipment moved down to the lowered roof keeps its ids, cap slab, line set and riser", async () => {
    const r = await run("change-level");
    const els = r.model.elements;
    const low = ofKind(r.model, "level").find((l) => field<string>(l, "name") === "Low Roof")!;
    const l1 = ofKind(r.model, "level").find((l) => field<string>(l, "name") === "Level 1")!;
    for (const id of ["relevel-ef-1", "relevel-hp-1", "relevel-ef-2"]) expect(field<string>(els[id], "levelId")).toBe(low.id);
    // EF-1 stands on the new roof's cap slab; HP-1 keeps its stand, its rotation and the line set it feeds.
    expect(field(els["relevel-ef-1"], "host")).toEqual({ kind: "slab", elementId: "relevel-cap-low" });
    expect(els["relevel-hp-1"]).toMatchObject({ offsetMm: 711, rotationDeg: 90, mark: "HP-1", feeds: ["relevel-ls-1"] });
    expect(els["relevel-ls-1"]).toMatchObject({ kind: "service_link", source: { elementId: "relevel-hp-1" }, members: [{ elementId: "relevel-ah-1" }] });
    // EF-2's riser from the Level 1 grille is 4'-0" shorter at its top and still joined at both ends.
    const riser = ofKind(r.model, "run_segment");
    expect(riser.map((s) => s.id)).toEqual(["relevel-ex-s1"]);
    expect(field<string>(riser[0], "levelId")).toBe(l1.id);
    expect(field<{ z: number }>(riser[0], "start")!.z).toBeCloseTo(9 * 304.8, 3);
    expect(field<{ z: number }>(riser[0], "end")!.z).toBeCloseTo(26 * 304.8, 3);
    expect(field(els["relevel-ef-2"], "links")).toEqual({ inlet: { elementId: "relevel-ex-s1", port: "end" } });
    expect(r.label).toBe("Moved EF-1, HP-1 and EF-2 down to Low Roof (EF-1 at 7925 mm, HP-1 at 8636 mm, EF-2 at 7925 mm); the line set and EF-2's riser stay joined");
  }, 120_000);

  it("air-terminals-and-wall-caps: built-in diffusers, register, filter grille, wall caps and intake hood; a drawn grille with terminal params; the ERV ducted and linked", async () => {
    const r = await run("air-terminals-and-wall-caps");
    const byMark = (mark: string) => ofKind(r.model, "part").find((p) => field<string>(p, "mark") === mark);
    const typeOf = (mark: string) => field<string>(byMark(mark), "typeId");
    expect(typeOf("SD-1")).toBe("builtin:supply-diffuser-12@1");
    expect(typeOf("SD-3")).toBe("builtin:supply-diffuser-10@1");
    expect(typeOf("SR-1")).toBe("builtin:sidewall-register-10x6@1");
    expect(typeOf("RG-1")).toBe("builtin:return-filter-grille-20@1");
    expect(typeOf("WC-1")).toBe("builtin:wall-cap-6@1");
    expect(typeOf("WC-2")).toBe("builtin:dryer-wall-cap-4@1");
    expect(typeOf("IH-1")).toBe("builtin:intake-hood-6@1");
    expect(field<Record<string, unknown>>(byMark("EG-1"), "values")).toEqual({ airflow: 50, room: "Bath" });
    // The caps and hood hang on the facade's outside face; the hood is 19 ft from the ERV's exhaust cap.
    for (const mark of ["WC-1", "WC-2", "IH-1"]) expect(field<{ kind: string; side: number }>(byMark(mark), "host")).toMatchObject({ kind: "wall_face", side: -1 });
    const x = (mark: string) => field<{ x: number }>(byMark(mark), "position")!.x;
    expect(Math.abs(x("WC-1") - x("IH-1"))).toBeCloseTo(19 * 304.8, 0);
    // Every leg carries its terminal's airflow: 100 CFM outdoor air and exhaust, 50 CFM bath exhaust and bedroom supply.
    const flows = (system: string) => ofKind(r.model, "run_segment").filter((s) => field<string>(s, "systemId") === system).map((s) => field<number>(s, "flow"));
    expect(flows("ta-1")).toEqual([50, 50, 50]);
    expect(r.report?.find((x) => x.label === "transfer")?.value).toMatchObject({
      unitId: byMark("TG-1")?.id, systemKind: "mechanical.transfer_air",
      terminals: [{ partId: byMark("TG-2")?.id, flow: 50 }],
      connectedFlow: 50, scheduledFlow: 50, state: "matches",
    });
    expect(new Set(flows("oa-erv"))).toEqual(new Set([100]));
    expect(new Set(flows("sa-erv"))).toEqual(new Set([50]));
    expect(Math.max(...(flows("ea-erv") as number[]))).toBe(100);
    // The ERV serves the grille, the diffuser, the cap's collar and the hood's collar.
    const link = r.model.elements["erv-1-serves"];
    expect(field<{ connector: string }[]>(link, "members")?.map((m) => m.connector)).toEqual(["neck", "neck", "inlet", "outlet"]);
    // Each cap, hood and register passes its wall through the opening cut for it, and the ducts clear the partitions and each other.
    expect(ofKind(r.model, "opening")).toHaveLength(4);
    expect(r.report?.find((x) => x.label === "clashes")?.value).toEqual([]);
  }, 120_000);

  it("duct-pressure-part-losses: the attenuator's type value, then the damper's and the diffuser's own, are counted in the fan's external static", async () => {
    const r = await run("duct-pressure-part-losses");
    interface Side { requiredEspInWc: number; partsCounted: { part: string; addsInWc: number }[]; partsLeftOut: string[] }
    const value = r.report?.find((x) => x.label === "fanStaticPressure")?.value as { before: Side; after: Side; criticalPath: { step: string; kind: string; addsInWc: number; runningInWc: number }[] };
    // Before: only the attenuator's type carries a drop. 0.12 in. w.g. at 1,000 CFM, carrying 800: 0.12 x 0.8² = 0.0768.
    expect(value.before.partsCounted).toEqual([{ part: "SA-1 sound attenuator", addsInWc: 0.0768 }]);
    expect([...value.before.partsLeftOut].sort()).toEqual(["S-101", "VD-1"]);
    // After: the damper adds 0.05 x 0.8² = 0.032 and the diffuser 0.08 at its own airflow, in path order from the unit.
    expect(value.after.partsCounted).toEqual([
      { part: "SA-1 sound attenuator", addsInWc: 0.0768 },
      { part: "VD-1 volume damper", addsInWc: 0.032 },
      { part: "S-101 ceiling diffuser", addsInWc: 0.08 },
    ]);
    expect(value.after.partsLeftOut).toEqual([]);
    expect(value.after.requiredEspInWc - value.before.requiredEspInWc).toBeCloseTo(0.032 + 0.08, 3);
    // The running total ends at the fan's required external static.
    expect(value.criticalPath[value.criticalPath.length - 1]?.runningInWc).toBeCloseTo(value.after.requiredEspInWc, 3);
    // The values are on the model where a schedule or the Inspector reads them.
    const byMark = (mark: string) => ofKind(r.model, "part").find((p) => field<string>(p, "mark") === mark);
    expect(field<Record<string, unknown>>(byMark("VD-1"), "values")).toMatchObject({ "mechanical.pressure_drop": 0.05, "mechanical.pressure_drop_airflow": 1000 });
    expect(field<Record<string, unknown>>(byMark("S-101"), "values")).toMatchObject({ "mechanical.pressure_drop": 0.08 });
  }, 120_000);

  it("fabric-duct-airflow: the outlets fit the static pressure, and the airflow and pressure reach the run and the unit", async () => {
    const r = await run("fabric-duct-airflow");
    const value = r.report?.find((x) => x.label === "fabricDuct")?.value as { outletsPerRow: number; inletStaticInWc: number; ductRunCfm: number; unitExternalStaticInWc: number; assumed: string[]; airflow: { first: number; last: number }[] };
    // Hand check: 0.65 x (pi/4)(2/12)^2 ft2 x 4,005 x sqrt(0.5) = 40.2 CFM an outlet, so 1,600 CFM takes about 40.
    expect(value.outletsPerRow).toBe(20);
    expect(value.inletStaticInWc).toBeLessThanOrEqual(0.5);
    expect(value.ductRunCfm).toBe(1600);
    expect(value.unitExternalStaticInWc).toBeGreaterThan(value.inletStaticInWc);
    expect(value.airflow[0]?.last).toBeGreaterThan(value.airflow[0]?.first ?? Infinity);
    expect(value.assumed).toHaveLength(5);
  }, 120_000);

  it("round-duct-flat-patterns: exports the developed mid-surface with plain ends and separate marks", async () => {
    const r = await run("round-duct-flat-patterns");
    const zip = readZip(await readFile(r.exported?.[0]?.filePath ?? ""));
    expect([...zip.keys()].sort()).toEqual(["RS-R1.dxf", "RS-R2.dxf", "cut-list.csv", "settings.txt"]);
    const settings = new TextDecoder().decode(zip.get("settings.txt"));
    expect(settings).toContain("modeled inside diameter");
    expect(settings).toContain("1 200 mm maximum blank width");
    expect(settings).toContain("Plain ends");
    const rows = new TextDecoder().decode(zip.get("cut-list.csv"));
    expect(rows).toContain('"RS-R1","2","Round joint"');
    expect(rows).toContain('"RS-R2","1","Round joint"');
    for (const [mark, length] of [["RS-R1", 1500], ["RS-R2", 400]] as const) {
      const { cadUnit, vectors } = parseCadFile(zip.get(mark + ".dxf") ?? new Uint8Array(), { format: "dxf" });
      expect(cadUnit).toBe("mm");
      expect(vectors.texts?.map(t => t.text)).toContain("Roll Dn 300.7 mm");
      expect(vectors.bounds.maxX - vectors.bounds.minX).toBeCloseTo(Math.PI * 300.7 + 26, 3);
      expect(vectors.bounds.maxY - vectors.bounds.minY).toBeCloseTo(length, 3);
      expect(vectors.texts?.[0]?.text).toBe(mark);
    }
  }, 120_000);

  it("duct-flat-patterns: a true-size DXF for each mark, the cut list beside them, and the joint with the tap named", async () => {
    const r = await run("duct-flat-patterns");
    const value = <T>(label: string) => r.report?.find((x) => x.label === label)?.value as T;
    const rows = value<{ mark: string; qty: number; blankIn: string }[]>("Cut list");
    // 24x12 at 56 in.: 72 of wrap and 1.25 of seam, by 56 and two 1.375 connectors.
    expect(rows[0]).toMatchObject({ mark: "SA1-S1", qty: 3, blankIn: "73.250 x 58.750" });
    expect(value<{ reason: string }[]>("No blank").map((n) => n.reason).join("\n")).toMatch(/opening for .* isn't laid out yet[\s\S]*Lay this fitting out in the shop/);
    const [file] = r.exported ?? [];
    expect(file).toMatchObject({ target: "mechanical.duct_blanks", fileName: "Supply-SA-1-flat-patterns.zip", mime: "application/zip" });
    const zip = readZip(await readFile(file?.filePath ?? ""));
    expect([...zip.keys()].sort()).toEqual(["cut-list.csv", "no-blank.csv", "settings.txt", ...rows.map((row) => `${row.mark}.dxf`)].sort());
    const { cadUnit, vectors } = parseCadFile(zip.get("SA1-S1.dxf") ?? new Uint8Array(), { format: "dxf" });
    expect({ cadUnit, width: vectors.bounds.maxX - vectors.bounds.minX, length: vectors.bounds.maxY - vectors.bounds.minY }).toEqual({ cadUnit: "in", width: expect.closeTo(73.25, 4), length: expect.closeTo(58.75, 4) });
    expect(vectors.texts?.[0]?.text).toBe("SA1-S1");
    // Every cell is quoted, including the numeric columns. Inch marks are escaped as two quotes.
    const cutList = new TextDecoder().decode(zip.get("cut-list.csv")).split("\r\n");
    expect(cutList).toContain('"SA1-S1","3","Straight joint","24""x12""","56.0000","24 ga G90","73.2500","58.7500","29.785","89.354","33.567","100.702","SA1-S1.dxf"');
  }, 120_000);

  it("lined-return-elbow-sound: each elbow's attenuation, the unit noise in the office and the speech between offices, read from the ducts drawn", async () => {
    const r = await run("lined-return-elbow-sound");
    const value = <T>(label: string) => r.report?.find((x) => x.label.startsWith(label))?.value as T;
    // 1.5 ft of riser and 4 ft of level leg, 18x18 clear: 5.5 x (3.45 + 0.1) + 4 dB of elbow at 1000 Hz; nothing published for lined duct at 8000 Hz.
    const elbow = value<{ basis: string; attenuation: Record<string, number | string>; pieces: { dB: (number | null)[] }[] }>("One lined return elbow");
    expect(elbow.attenuation["1000 Hz"]).toBeCloseTo(23.5, 1);
    expect(elbow.attenuation["8000 Hz"]).toBe("withheld");
    expect(elbow.pieces).toHaveLength(3);
    expect(elbow.pieces[1]?.dB).toEqual([0, 1, 2, 3, 4, 6, 8, 10]);
    expect(elbow.basis).toMatch(/Not a measurement and not a rating/);
    const noise = value<{ nc: number; target: { verdict: string }; dBAAtMost: number }>("Unit noise in Office A");
    expect(noise).toMatchObject({ nc: 41, target: { verdict: "over" } });
    const talk = value<{ difference: Record<string, number | string>; speechBands: number; issues: string[] }>("Office A to Office B");
    expect(talk.difference["250 Hz"]).toBe("withheld");
    expect(talk.issues.join("\n")).toMatch(/not an STC/);
    expect(talk.issues.join("\n")).toMatch(/they are not what carries sound between these rooms/);
    expect(ofKind(r.model, "run_fitting")).toHaveLength(2);
  }, 120_000);

  it("hvac-zone-map: the ducted split is one air loop with a terminal per room, the PTAC and the VPAK follow their stated heating, and the roof takes a roof type", async () => {
    const r = await run("hvac-zone-map");
    type Row = { unit: string; object: string; zones: string[]; controlZone?: string; controlZoneBasis?: string; controlZoneDetail?: string; heating?: string; capacity?: string; airflow?: string; efficiency?: string; terminals?: string[] };
    const rows = r.report?.find((x) => x.label === "HVAC units in the energy model")?.value as Row[];
    const zoneOf = (number: string) => expect.stringMatching(new RegExp(`_${ofKind(r.model, "space").find((sp) => field<string>(sp, "number") === number)?.id ?? "none"}$`));
    const byUnit = Object.fromEntries(rows.map((row) => [row.unit, row]));
    // The drain pan marked "AHU-1 PAN" is in the model and is no unit. The example checks its row says why.
    expect(ofKind(r.model, "part").some((p) => field<string>(p, "mark") === "AHU-1 PAN")).toBe(true);
    expect(Object.keys(byUnit).sort()).toEqual(["AHU-1", "PTAC-1", "VPAK-1"]);
    // AHU-1: one unitary system for Living and Bedroom, hard-sized from its ratings.
    expect(byUnit["AHU-1"]).toMatchObject({
      object: "AirLoopHVAC:UnitarySystem",
      zones: [zoneOf("101"), zoneOf("102")],
      // The bedroom's sensor is linked to it. The larger living room's thermostat runs a radiant panel.
      controlZone: zoneOf("102"),
      controlZoneBasis: "thermostat",
      controlZoneDetail: "room temperature sensor TS-1 is linked to it",
      heating: "heat_pump",
      capacity: "product_data",
      airflow: "product_data",
      efficiency: "product_data",
    });
    expect(byUnit["AHU-1"]?.terminals).toEqual([expect.stringMatching(/: 600 cfm, the supply diffusers/), expect.stringMatching(/: 200 cfm, the supply diffusers/)]);
    expect(byUnit["PTAC-1"]).toMatchObject({ object: "ZoneHVAC:PackagedTerminalAirConditioner", zones: [zoneOf("103")], heating: "electric_resistance", capacity: "product_data" });
    expect(byUnit["VPAK-1"]).toMatchObject({ object: "ZoneHVAC:PackagedTerminalHeatPump", zones: [zoneOf("104")], heating: "heat_pump", capacity: "product_data" });
    // AHU-1 hangs on the bedroom side: its zones come from what it serves, not where it is.
    const ahu = ofKind(r.model, "part").find((p) => field<string>(p, "mark") === "AHU-1");
    expect(field<{ x: number }>(ahu, "position")!.x).toBeGreaterThan((1800 + 18) * 304.8);
    const roofType = r.model.elements["example.roof.white-membrane"];
    expect(field<string[]>(roofType, "forKinds")).toEqual(["architecture.roof"]);
    expect(field<string>(ofKind(r.model, "architecture.roof")[0], "typeId")).toBe("example.roof.white-membrane");
  }, 120_000);

  it("electrical-room: receptacles by code spacing, a circuit per room, and the panel schedule on a sheet", async () => {
    const { model: m, label } = await run("electrical-room");
    const panel = ofKind(m, "part").find((p) => field<string>(p, "mark") === "LP-1");
    const receptacles = ofKind(m, "part").filter((p) => field<string>(p, "typeId") === "builtin:duplex-receptacle@1");
    expect(receptacles.length).toBeGreaterThanOrEqual(6);
    const circuits = ofKind(m, "service_link").filter((l) => field<{ elementId: string }>(l, "source")?.elementId === panel?.id);
    expect(circuits).toHaveLength(2);
    const schedule = ofKind(m, "view").find((v) => field<{ formSchedule?: { kind: string; elementId: string; rules?: string } }>(v, "props")?.formSchedule);
    const form = field<{ formSchedule: { kind: string; elementId: string; rules?: string } }>(schedule, "props")?.formSchedule;
    expect(form).toMatchObject({ kind: "panel", elementId: panel?.id });
    expect(form?.rules).toBeTruthy();
    expect(ofKind(m, "sheet").map((s) => field<string>(s, "number")).sort()).toEqual(["E-101", "E-601"]);
    expect(label).toMatch(/^\d+ receptacles \(meets NEC 210\.52\), 2 circuits on 1 unit\. LP-1 \d+ VA connected$/);
  }, 120_000);

  it("non-nec-code: a project under CSA C22.1 gets a refusal and connected loads that name it, never NEC demand (#1512)", async () => {
    const { model: m, label, report } = await run("non-nec-code");
    const says = "This project's electrical code is CSA C22.1:24. MutinyBIM has no tables for it.";
    const value = (name: string) => report?.find((r) => r.label === name)?.value;
    expect(value("Feeder calc")).toBe(`${says} Verify the adopted base code and local amendments. Give nec_edition (2020 or 2023) for an explicit NEC comparison.`);
    expect(value("LP-1 loads")).toEqual({ rules: `Connected loads only. ${says}`, connectedVa: 540, demandVa: 540, notes: [`${says} These are connected loads, not a code calculation.`] });
    expect(value("LP-1 under an edition asked for")).toEqual({ rules: "NEC 2023 Article 220", note: "NEC 2023 was asked for. This project's electrical code is CSA C22.1:24, not the NEC." });
    expect(label).toBe(`LP-1: 540 VA connected. Connected loads only. ${says}`);
    const sheet = ofKind(m, "sheet").find((s) => field<string>(s, "number") === "E-601");
    expect(sceneToSvg(buildSheetSceneFor(m, sheet?.id ?? "", { projectName: "Example" })).replace(/<[^>]+>/g, " ").replace(/&apos;|&#39;/g, "'").replace(/\s+/g, " ")).toContain(drawingCaps("MutinyBIM has no tables for it."));
  }, 120_000);

  it("dual-rated-voltage: a 208/230 V air handler is circuited from a 120/208 V panel and loads at 208 V", async () => {
    const { model: m, label, report } = await run("dual-rated-voltage");
    const panel = ofKind(m, "part").find((p) => field<string>(p, "mark") === "LP-1A");
    const unit = ofKind(m, "part").find((p) => field<string>(p, "mark") === "1A-AH");
    const link = m.elements["ckt-1a-ah"];
    expect([field<{ elementId: string }>(link, "source")?.elementId, field<readonly { elementId: string }[]>(link, "members")?.[0]?.elementId]).toEqual([panel?.id, unit?.id]);
    const type = m.elements["example.air-handler.208-230"];
    const power = field<{ connectors: readonly { id: string; voltage?: unknown; values?: Record<string, unknown> }[] }>(type, "definition")?.connectors.find((c) => c.id === "power");
    expect(power).toMatchObject({ voltage: 230, values: { "electrical.rated_voltages": "208/230" } });
    expect(fieldText(m.elements, unit?.id ?? "", "voltage_phase")).toBe("208/230 V 1PH");
    expect(report?.[0]?.value).toEqual({ va: 4160, amps: 20, from: "mca" });
    expect(label).toBe("1A-AH (208/230 V) on LP-1A (120/208 V): 4160 VA, 20 A");
  }, 120_000);

  it("prestressed-double-tee: the calc checks the tee through ctx.calc and puts a live block on S-502 that names it (#1224)", async () => {
    const { model: m, label, report } = await run("prestressed-double-tee");
    expect(label).toBe("DT-1 passes with 12 strands");
    const tee = ofKind(m, "beam").find((b) => field<Record<string, unknown>>(b, "values")?.mark === "DT-1");
    expect(tee).toBeDefined();
    const sheet = ofKind(m, "sheet").find((s) => field<string>(s, "number") === "S-502");
    const block = ofKind(m, "drawing_item").find((i) => field<string>(i, "shape") === "field_block");
    const spec = field<{ subjectId?: string; calc?: { template: string; options?: Record<string, unknown> } }>(block, "block");
    expect([field<string>(block, "ownerId") ?? field<string>(block, "sheetId"), spec?.subjectId, spec?.calc?.template]).toEqual([sheet?.id, tee?.id, "struct.prestressed_member"]);
    expect(spec?.calc?.options).toMatchObject({ strand_count: 12, live_plf: 480, topping_in: 3 });
    // The hand-worked 12DT34 (c5x-prestressed-member.test.ts): φMn 1,152.9 vs Mu 932.5 kip-ft at 25.5 ft, Class U.
    expect(report?.[0]?.value).toMatchObject({ phiMnKipFt: 1152.9, muKipFt: 932.5, serviceClass: "U", checksFailed: 0 });
  }, 120_000);
  it("presentation-render saves its view, then the apply returns a path-traced PNG still and a ZIP of 13 frames", async () => {
    const { model: m, exported, report } = await run("presentation-render");
    expect(ofKind(m, "view").map((v) => field<string>(v, "name"))).toContain("Pavilion entry");
    const [still, frames] = exported ?? [];
    expect([still?.target, still?.mime, still?.fileName, frames?.target, frames?.mime]).toEqual(["still", "image/png", "pavilion-entry.png", "flythrough", "application/zip"]);
    const png = decodePng(await readFile(still!.filePath!));
    expect([png.width, png.height, png.text.Software]).toEqual([640, 360, "MutinyBIM CPU path tracer"]);
    expect(still?.metadata).toMatchObject({ render: { quality_tier: "cpu_path_traced", samples: 16, frames: 1 } });
    const zip = readZip(await readFile(frames!.filePath!));
    expect([...zip.keys()].filter((n) => n.endsWith(".png"))).toHaveLength(13);
    expect([decodePng(zip.get("frame-0013.png")!).width, decodePng(zip.get("frame-0013.png")!).height]).toEqual([320, 180]);
    expect(report?.[0]?.value).toMatchObject({ still: { width: 640, height: 360 }, frames: { frames: 13, fps: 6 } });
  }, 120_000);

  it("metrics-package writes the same digests it reports and names missing values (#2298)", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["metrics-package"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [file] = exported ?? [];
    expect(file).toMatchObject({ target: "metrics-json", fileName: "starter-metrics.json" });
    const pkg = JSON.parse(await readFile(file!.filePath!, "utf8"));
    expect(pkg.digest).toMatch(/^sha512:[a-f0-9]{128}$/);
    expect(report?.find((r) => r.label === "Metrics package")?.value).toMatchObject({
      digest: pkg.digest, valuesDigest: pkg.valuesDigest, setDigest: pkg.set.digest, revision: pkg.revision, modelId: pkg.modelId,
    });
    expect(pkg.values).toContainEqual(expect.objectContaining({ id: "site_eui", state: "not_available" }));
    expect(pkg.values).toContainEqual(expect.objectContaining({ id: "rooms", state: "computed", unit: "ea" }));
  });

  it("questions-bcf writes every Showcase question as a BCF 3.0 topic: RFI-104 with its reply, its orthographic viewpoint and no private note", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["questions-bcf"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [file] = exported ?? [];
    expect([file?.target, file?.mime, file?.fileName]).toEqual(["bcf", "application/x-bcf", "questions.bcf"]);
    const listed = report?.find((r) => r.label === "BCF topics")?.value as { topic: string; comments: number; viewpoint: string; privateNotesLeftOut: number }[];
    expect(file?.metadata).toMatchObject({ counts: { topics: listed.length, viewpoints: 1 } });
    const files = readStoredZip(new Uint8Array(await readFile(file!.filePath!)));
    expect(new TextDecoder().decode(files.get("bcf.version"))).toContain('VersionId="3.0"');
    const rfi = listed.find((t) => t.topic.startsWith("RFI-104"))!;
    // The tool server never hands a script (or the writer) private notes, so none is counted and none can reach the file.
    expect(rfi).toMatchObject({ comments: 1, viewpoint: "3D — RFI-104 door D104 coordination (orthogonal)", privateNotesLeftOut: 0 });
    const markups = [...files].filter(([n]) => n.endsWith("/markup.bcf"));
    expect(markups).toHaveLength(listed.length);
    const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b);
    const [rfiPath, rfiMarkup] = markups.find(([, b]) => text(b).includes("<Title>RFI-104"))!;
    expect(text(rfiMarkup)).toContain("Hardware supplier asks for the width before ordering the closer.");
    expect(markups.map(([, b]) => text(b)).join("")).not.toContain("client walk-through");
    // The viewpoint beside RFI-104's markup selects D104 by the GlobalId the IFC export gives it, on the saved orthographic camera.
    const vis = text(files.get(rfiPath.replace("markup.bcf", "viewpoint.bcfv")));
    expect(vis).toContain("<OrthogonalCamera>");
    expect(vis).toMatch(/<Component IfcGuid="[0-9A-Za-z_$]{22}">.*<AuthoringToolId>d-104<\/AuthoringToolId>/s);
  }, 300_000);

  it("clash-findings-bcf writes the hard clashes on Showcase Level 2 as BCF 3.0 topics: G-984's GUIDs, GlobalIds of the IFC export, a camera on each clash", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["clash-findings-bcf"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [file] = exported ?? [];
    expect([file?.target, file?.mime, file?.fileName]).toEqual(["bcf", "application/x-bcf", "level-2-clashes.bcf"]);
    const listed = report?.find((r) => r.label === "BCF topics")?.value as { topic: string; type: string; priority: string; elements: string[]; viewpoint: string }[];
    expect(listed).toHaveLength(5);
    for (const t of listed) expect(t).toMatchObject({ type: "Clash", viewpoint: "looks at the clash point" });
    expect(file?.metadata).toMatchObject({ counts: { topics: 5, viewpoints: 5 } });
    const files = readStoredZip(new Uint8Array(await readFile(file!.filePath!)));
    const text = (b: Uint8Array | undefined) => new TextDecoder().decode(b);
    const markups = [...files].filter(([n]) => n.endsWith("/markup.bcf"));
    expect(markups.map(([, b]) => /<Title>([^<]*)<\/Title>/.exec(text(b))?.[1])).toEqual(listed.map((t) => t.topic.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;")));
    // Each viewpoint selects the finding's elements by GlobalId, on an orthographic camera.
    const [firstPath] = markups[0]!;
    const vis = text(files.get(firstPath.replace("markup.bcf", "viewpoint.bcfv")));
    expect(vis).toContain("<OrthogonalCamera>");
    for (const id of listed[0]!.elements) expect(vis).toContain(`<AuthoringToolId>${id}</AuthoringToolId>`);
  }, 300_000);

  it("questions-bcf on a model with no questions says so and writes no file", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["questions-bcf"] ?? "", { repoRoot: REPO_ROOT, modelId: "bcf-no-questions", start: "starter" });
    expect(exported).toBeUndefined();
    expect(String(report?.find((r) => r.label === "BCF file")?.value)).toMatch(/no questions yet/);
  }, 120_000);

  it("bcf-import reads the coordination tool's second file into Showcase: a reply on G-982's question and RFI-104, a new question on D105 naming the GlobalId it lacks, and what it leaves out, with why", async () => {
    const start = freshShowcase();
    const { model, report } = await runExample(KIT_EXAMPLE_SOURCES["bcf-import"] ?? "", { repoRoot: REPO_ROOT, start });
    const file = report?.find((r) => r.label === "BCF file")?.value as { version: string; project: string; topics: number; problems: string[] };
    expect(file).toMatchObject({ version: "3.0", project: "same", topics: 4 });
    expect(file.problems.join(" ")).toContain('Entry "../readme.txt" was not read');
    const topics = report?.find((r) => r.label === "BCF topics")?.value as { topic: string; question: string; action: string; why: string; newComments: number; subjects: string[]; unmatchedGlobalIds: string[]; differences: string[] }[];
    const byTitle = (t: string) => topics.find((x) => x.topic.startsWith(t))!;
    expect(byTitle("Closer bracket").question).toMatch(/^Q-\d+ \(by stored topic GUID\)$/);
    expect(byTitle("Closer bracket")).toMatchObject({ action: "reply", newComments: 1, subjects: [], unmatchedGlobalIds: [] });
    expect(byTitle("Closer bracket").differences.join(" ")).toContain("The file says Closed");
    expect(byTitle("RFI-104")).toMatchObject({ question: "RFI-104 (by export topic GUID)", action: "reply", newComments: 1 });
    expect(byTitle("Sprinkler main")).toMatchObject({ question: "new", action: "create", subjects: ["d-105"], unmatchedGlobalIds: ["0ConsultantDuct0000002"] });
    expect(byTitle("Duct only")).toMatchObject({ action: "refused", unmatchedGlobalIds: ["0ConsultantDuct0000003"] });
    const applied = report?.find((r) => r.label === "BCF import")?.value as { created: string[]; replies: number; left: { why: string }[] };
    expect(applied).toMatchObject({ replies: 3 });
    expect(applied.created).toHaveLength(1);
    // Applied: one new question on D105, keeping the topic GUID and naming the duct; the old questions keep their text and status.
    const fresh = Object.values(model.elements).filter((e) => e.kind === "question" && !start.elements[e.id]);
    expect(fresh).toHaveLength(1);
    expect(fresh[0]).toMatchObject({ anchor: { elementIds: ["d-105"] }, externalRefs: [{ provider: "bcf-topic", ref: "c4e2a8b6-1d3f-4e5a-8b7c-9d0e1f2a3b4c" }] });
    expect(String((fresh[0] as { text: string }).text)).toContain("0ConsultantDuct0000002");
    for (const id of ["q-g982-bcf-closer", "q-a103-d104-width"]) {
      expect((model.elements[id] as { status: string; text: string }).status).toBe((start.elements[id] as { status: string }).status);
      expect((model.elements[id] as { text: string }).text).toBe((start.elements[id] as { text: string }).text);
    }
    // Run again on the result: nothing new.
    const again = await runExample(KIT_EXAMPLE_SOURCES["bcf-import"] ?? "", { repoRoot: REPO_ROOT, start: model });
    expect(String(again.report?.find((r) => r.label === "BCF import")?.value)).toContain("Nothing in this file is new");
  }, 300_000);

  it("layout-points writes Showcase's Level 1 grid intersections and sleeves as a CSV point file in site coordinates", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["layout-points"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [file] = exported ?? [];
    expect([file?.target, file?.mime, file?.fileName]).toEqual(["layout-points-csv", "text/csv", "L1-layout.csv"]);
    const listed = report?.find((r) => r.label === "Layout points")?.value as { name: string; code: string; northing: number }[];
    expect(file?.metadata).toMatchObject({ counts: { points: listed.length } });
    expect(String(file?.metadata?.summary)).toContain("EPSG:2283");
    expect(String(file?.metadata?.summary)).toContain("grid scale factor 0.99995");
    const lines = (await readFile(file!.filePath!, "utf8")).trim().split("\r\n");
    expect(lines[0]).toBe("name,northing,easting,elevation,code");
    expect(lines.slice(1).map((l) => l.split(",")[0])).toEqual(listed.map((p) => p.name));
    expect(lines).toContain(`A-1,0.0000,0.0000,${(102 * 304.8 / (1_200_000 / 3937)).toFixed(4)},grid`);
  }, 120_000);

  it("layout-points on a model with no survey basis lists the points it can, says what to set and writes no file", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["layout-points"] ?? "", { repoRoot: REPO_ROOT, modelId: "layout-no-basis", start: "starter" });
    expect(exported).toBeUndefined();
    expect(String(report?.find((r) => r.label === "Point file")?.value)).toMatch(/no saved survey basis/);
  }, 120_000);

  const supportNames = ["RS-1", "A-S", "B-S", "p147-h1", "p147-h2", "p147-h3"];
  const unhostedBearers = [
    expect.stringContaining("m208-a-bearer#1 of A-S: No slab or deck"),
    expect.stringContaining("m208-b-bearer#1 of B-S: No slab or deck"),
    expect.stringContaining("p147-h1#1 of p147-h1: No slab or deck"),
    expect.stringContaining("p147-h2#1 of p147-h2: No slab or deck"),
    expect.stringContaining("p147-h3#1 of p147-h3: No slab or deck"),
    expect.stringContaining("p147-h3#2 of p147-h3: No slab or deck"),
  ];

  it("anchor-layout-points writes six support insertions and only the two hosted RS-1 holes", async () => {
    const { exported, report, steps } = await runExample(KIT_EXAMPLE_SOURCES["anchor-layout-points"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(steps).toBe(0);
    const [file] = exported ?? [];
    expect([file?.target, file?.mime, file?.fileName]).toEqual(["layout-points-csv", "text/csv", "L1-anchors.csv"]);
    const listed = report?.find((r) => r.label === "Drill points")?.value as { name: string; code: string; elevation: number }[];
    expect(listed.map((p) => `${p.name}:${p.code}`)).toEqual([...supportNames.map(name => `${name}:part`), "RS-1-A1:anchor", "RS-1-A2:anchor"]);
    expect(report?.find((r) => r.label === "Left out")?.value).toEqual(unhostedBearers);
    expect(file?.metadata).toMatchObject({ counts: { points: 8, part: 6, anchor: 2 } });
    const lines = (await readFile(file!.filePath!, "utf8")).trim().split("\r\n");
    expect(lines[0]).toBe("name,northing,easting,elevation,code");
    expect(lines.slice(1).map((l) => l.split(",")[0])).toEqual([...supportNames, "RS-1-A1", "RS-1-A2"]);
    // The holes are at the Level 2 slab underside, 3455 mm up, the same elevation routes.anchorPoints gives; the CSV is in US survey feet from the saved 102 ft.
    const usFt = 1_200_000 / 3937;
    const anchorElevation = Number(lines.find((l) => l.startsWith("RS-1-A1,"))?.split(",")[3]);
    expect(anchorElevation).toBeCloseTo((102 * 304.8 + 3455) / usFt, 3);
  }, 120_000);

  it("anchor-layout-points still writes a support and lists both skipped rods when nothing is above it", async () => {
    const model = freshShowcase();
    const saddle = model.elements["hp1-saddle"];
    if (saddle?.kind !== "part") throw new Error("Expected the RS-1 support");
    const start = { ...model, elements: { ...model.elements, [saddle.id]: { ...saddle, position: { x: -1_000_000, y: -1_000_000 } } } };
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["anchor-layout-points"] ?? "", { repoRoot: REPO_ROOT, start });
    expect(report?.find((r) => r.label === "Drill points")?.value).toMatchObject(supportNames.map(name => ({ name, code: "part" })));
    expect(report?.find((r) => r.label === "Left out")?.value).toEqual([
      expect.stringContaining("hp1-saddle#1 of RS-1: No slab or deck"),
      expect.stringContaining("hp1-saddle#2 of RS-1: No slab or deck"),
      ...unhostedBearers,
    ]);
    expect(exported?.[0]?.metadata).toMatchObject({ counts: { points: 6, part: 6 } });
    const drill = await runExample(KIT_EXAMPLE_SOURCES["anchor-drill-points"] ?? "", { repoRoot: REPO_ROOT, start });
    expect(drill.steps).toBe(0);
    expect(drill.report?.find((r) => r.label === "Anchor points")?.value).toMatch(/^No drill points/);
    expect(drill.report?.find((r) => r.label === "No structure above")?.value).toEqual(
      ["RS-1", "RS-1", "A-S", "B-S", "p147-h1", "p147-h2", "p147-h3", "p147-h3"].map(mark => `${mark}: No slab or deck above this point.`),
    );
  }, 120_000);

  it("refuses mixed wall selectors and writes wall, part and anchor rows from separate selectors", async () => {
    const source = `import { defineScript, documents } from "@permitzip/bim-script";
export default defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
  const wall = { walls: ["w-l1-core"], at: "corners" };
  const parts = { parts: ["hp1-saddle"] };
  const anchors = { anchors: ["hp1-saddle"] };
  for (const other of [parts, anchors]) {
    try {
      documents.layoutPoints(ctx, { level: "L1", include: [{ ...wall, ...other }] });
    } catch (error) {
      ctx.report(Object.keys(other)[0], String(error));
    }
  }
  const points = documents.layoutPoints(ctx, { level: "L1", include: [wall, parts, anchors, anchors] });
  documents.exportModel(ctx, { format: "layout-points-csv", points, fileName: "combined.csv" });
} });`;
    const { report, exported } = await runExample(source, { repoRoot: REPO_ROOT, start: freshShowcase() });
    for (const key of ["parts", "anchors"]) {
      expect(report?.find((r) => r.label === key)?.value).toEqual(expect.stringContaining(`wall selector option "${key}"`));
    }
    const file = exported?.[0];
    expect(file?.metadata).toMatchObject({ counts: { points: 5, wall: 2, part: 1, anchor: 2 } });
    const lines = (await readFile(file!.filePath!, "utf8")).trim().split("\r\n");
    expect(lines.slice(1).map((l) => l.split(",")[0])).toEqual(["w-l1-core-S", "w-l1-core-E", "RS-1", "RS-1-A1", "RS-1-A2"]);
  }, 120_000);

  it("anchor-layout-points on a model with no run supports says so and writes no file", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["anchor-layout-points"] ?? "", { repoRoot: REPO_ROOT, modelId: "anchors-none", start: "starter" });
    expect(exported).toBeUndefined();
    expect(String(report?.find((r) => r.label === "Point file")?.value)).toMatch(/No support on Level 1 declares the run it carries/);
  }, 120_000);

  it("site-safety-zones writes Showcase's marked zones as GeoJSON in the saved survey system, as C-120 lists them", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["site-safety-zones"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const [file] = exported ?? [];
    expect([file?.target, file?.mime, file?.fileName]).toEqual(["site-zones-geojson", "application/geo+json", "site-safety-zones.geojson"]);
    const listed = report?.find((r) => r.label === "Site safety zones")?.value as { zone: string; kind: string }[];
    expect(listed.map((z) => z.kind)).toEqual(["restricted", "restricted", "restricted", "hazard", "muster", "level_boundary", "level_boundary"]);
    expect(file?.metadata).toMatchObject({ counts: { zones: 7, restricted: 3, hazard: 1, muster: 1, level_boundary: 2 } });
    expect(String(file?.metadata?.summary)).toContain("EPSG:2283");
    const geo = JSON.parse(await readFile(file!.filePath!, "utf8")) as { type: string; crs: { properties: { name: string } }; mutinybim: { model_revision: number }; features: { geometry: { type: string }; properties: { name: string } }[] };
    expect(geo.type).toBe("FeatureCollection");
    expect(geo.crs.properties.name).toBe("urn:ogc:def:crs:EPSG::2283");
    expect(geo.mutinybim.model_revision).toBe(freshShowcase().revision);
    expect(geo.features.map((f) => f.properties.name)).toEqual(listed.map((z) => z.zone));
    expect(geo.features.find((f) => f.properties.name === "Muster point M-1")?.geometry.type).toBe("Point");
    expect(geo.features.find((f) => f.properties.name === "Energised electrical rooms")?.geometry.type).toBe("MultiPolygon");
  }, 120_000);

  it("site-safety-zones on a model with no survey basis says what to set and writes no file; bad filters are refused in words", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["site-safety-zones"] ?? "", { repoRoot: REPO_ROOT, modelId: "zones-no-basis", start: "starter" });
    expect(exported).toBeUndefined();
    expect(String(report?.find((r) => r.label === "Zone file")?.value)).toMatch(/survey basis|Nothing is marked/);
    const script = (reads: string, call: string) => `import { civil, defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: ${reads}, parameters: {}, run(ctx) { ctx.report("r", ${call}); } });`;
    const all = `{ levels: true, kinds: ["site", "zone", "space", "room", "slab"] }`;
    await expect(runExample(script(all, `civil.safetyZones(ctx, { include: [] })`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/at least one kind/);
    await expect(runExample(script(all, `civil.safetyZones(ctx, { include: ["exclusion"] })`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/can't include .{0,4}exclusion/);
    await expect(runExample(script(all, `civil.safetyZones(ctx, { levels: ["Level 9"] })`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/Level 9.{0,4} was not found/);
    await expect(runExample(script(all, `civil.safetyZones(ctx, { kind: "muster" })`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/kind/);
    await expect(runExample(script(`{ levels: true, kinds: ["zone"] }`, `civil.safetyZones(ctx)`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/Add reads/);
    // A different kind already stored is refused unless replace: true.
    await expect(runExample(script(all, `civil.markSafetyZone(ctx, { ids: ["esc-stockpile-1"], kind: "restricted" })`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/already marked .{0,4}hazard.*replace: true/);
    await expect(runExample(script(all, `civil.markSafetyZone(ctx, { ids: ["slab-l1-main"], kind: "hazard" })`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/only mark a level boundary/);
    const { model } = await runExample(script(all, `(ctx.note({ publicNote: "Make the stockpile a restricted zone." }), civil.markSafetyZone(ctx, { ids: ["esc-stockpile-1"], kind: "restricted", replace: true }))`), { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect((model.elements["esc-stockpile-1"] as unknown as { values: Record<string, unknown> }).values["site_safety.zone"]).toBe("restricted");
  }, 240_000);

  it("site-safety-zone-series lists Showcase's zones period by period and writes the zone file for the day asked, as C-129 lists them", async () => {
    const { exported, report } = await runExample(KIT_EXAMPLE_SOURCES["site-safety-zone-series"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    const periods = report?.find((r) => r.label === "Site safety zones by period")?.value as { from: string; until: string; stages: string[]; zones: string[] }[];
    expect(periods[0]).toMatchObject({ from: "start", until: "2026-03-31", stages: [] });
    expect(periods[1]).toMatchObject({ from: "2026-04-01", until: "2026-06-15", stages: ["E&SC Stage 1 — Initial Clearing & Grading"] });
    expect(periods[1]!.zones).toContain("Excavation E-1 edge");
    expect(periods[0]!.zones).not.toContain("Excavation E-1 edge");
    expect(periods.at(-1)).toMatchObject({ until: "on", stages: [] });
    // 2026-05-01 falls in E&SC Stage 1: the excavation is in force and names the stage it follows.
    const inForce = report?.find((r) => r.label === "In force on 2026-05-01")?.value as { zone: string; stage: string | null; window: string }[];
    expect(inForce.find((z) => z.zone === "Excavation E-1 edge")).toEqual({ zone: "Excavation E-1 edge", kind: "restricted", window: "2026-04-01 to 2026-06-15", stage: "E&SC Stage 1 — Initial Clearing & Grading" });
    expect(inForce.map((z) => z.zone)).not.toContain("Tower crane TC-1 swing");
    const [file] = exported ?? [];
    expect([file?.target, file?.mime, file?.fileName]).toEqual(["site-zones-geojson", "application/geo+json", "site-safety-zones-2026-04-01.geojson"]);
    expect(file?.metadata).toMatchObject({ counts: { zones: inForce.length } });
    const geo = JSON.parse(await readFile(file!.filePath!, "utf8")) as { crs: { properties: { name: string } }; features: { properties: { name: string; stage?: string; stage_id?: string; from?: string; to?: string } }[] };
    expect(geo.crs.properties.name).toBe("urn:ogc:def:crs:EPSG::2283");
    expect(geo.features.find((f) => f.properties.name === "Excavation E-1 edge")?.properties).toMatchObject({ from: "2026-04-01", to: "2026-06-15", stage: "E&SC Stage 1 — Initial Clearing & Grading", stage_id: "esc-stage-1" });
  }, 120_000);

  it("similar-spaces ranks Showcase's rooms like 219A, explains each property and names what a room can't give", async () => {
    const { report, model } = await runExample(KIT_EXAMPLE_SOURCES["similar-spaces"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(model.revision).toBe(freshShowcase().revision);
    const query = report?.find((r) => r.label === "Query")?.value as Record<string, unknown>;
    expect(query).toMatchObject({ room: "219A OPS OFFICE & BREAK", use: "office_space", doors: 1 });
    const rows = report?.find((r) => r.label === "Rooms like it")?.value as { room: string; weighted: number; close: Record<string, number | string> }[];
    expect(rows).toHaveLength(5);
    expect(rows[0]?.room).toBe("219B OPS OFFICE & BREAK");
    expect(rows.map((r) => r.weighted)).toEqual([...rows.map((r) => r.weighted)].sort((a, b) => b - a));
    expect(String(rows[1]?.close.doors)).toMatch(/^missing \(match\): not bounded by walls/);
    expect(report?.find((r) => r.label === "Compared")?.value).toMatchObject({ leftOut: [{ spaceId: "sp-219", reason: "the query sits inside it" }] });
  }, 120_000);

  it("similar-spaces refuses a partial read, an empty or omitted weight list and an unknown room, in words", async () => {
    const script = (reads: string, call: string) => `import { building, defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: ${reads}, parameters: {}, run(ctx) { ctx.report("r", building.similarSpaces(ctx, ${call})); } });`;
    await expect(runExample(script(`{ kinds: ["space"] }`, `{ to: "219A", by: { use: 1 } }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/needs the whole model: set reads: \{ all: true \}/);
    await expect(runExample(script("{ all: true }", `{ to: "219A", by: { use: 1 }, includeLinked: true }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/reads: \{ all: true, linked: true \}/);
    await expect(runExample(script("{ all: true }", `{ to: "219A", by: {} }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/at least one weight above 0/);
    await expect(runExample(script("{ all: true }", `{ to: "219A" }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/Give the weights/);
    await expect(runExample(script("{ all: true }", `{ to: "999Z", by: { use: 1 } }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/there is no space .{0,4}999Z/);
    await expect(runExample(script("{ all: true }", `{ to: "219A", by: { use: 1 }, weights: { use: 1 } }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/weights/);
  }, 240_000);

  it("similar-details ranks Showcase's drafting details like view-detail-rtu-curb, explains each property and refuses bad inputs", async () => {
    const { report, model } = await runExample(KIT_EXAMPLE_SOURCES["similar-details"] ?? "", { repoRoot: REPO_ROOT, start: freshShowcase() });
    expect(model.revision).toBe(freshShowcase().revision);
    const query = report?.find((r) => r.label === "Query")?.value as Record<string, unknown>;
    expect(query).toMatchObject({ id: "view-detail-rtu-curb", discipline: "mechanical", scale: 16 });
    const rows = report?.find((r) => r.label === "Details like it")?.value as { id: string; weighted: number; properties: Record<string, unknown> }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.map((r) => r.weighted)).toEqual([...rows.map((r) => r.weighted)].sort((a, b) => b - a));
    const script = (reads: string, call: string) => `import { building, defineScript } from "@permitzip/bim-script";
      export default defineScript({ kind: "layout", reads: ${reads}, parameters: {}, run(ctx) { ctx.report("r", building.similarDetails(ctx, ${call})); } });`;
    await expect(runExample(script(`{ kinds: ["view"] }`, `{ to: "view-detail-rtu-curb", by: { components: 1 } }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/needs the whole model: set reads: \{ all: true \}/);
    await expect(runExample(script("{ all: true }", `{ to: "view-detail-rtu-curb", by: {} }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/at least one weight above 0/);
    await expect(runExample(script("{ all: true }", `{ to: "no-such-detail", by: { components: 1 } }`), { repoRoot: REPO_ROOT, start: freshShowcase() })).rejects.toThrow(/there is no detail .{0,4}no-such-detail/);
  }, 180_000);

  it("schedule-footer-notes: sets, patches, and removes list schedule footer notes in one undo step (#1334)", async () => {
    const { model: m, report, label } = await run("schedule-footer-notes");
    const view = m.elements["sched-condensate-footer"];
    expect(view?.kind).toBe("view");
    const footerNotes = view?.kind === "view" ? view.props?.scheduleV2?.footerNotes : undefined;
    const expected = [
      "Route condensate drains to floor sink per IPC 314.2.",
      "Confirmed riser sizes; confirm with equipment submittal.",
    ];
    expect(footerNotes).toEqual(expected);
    expect(report?.find((r) => r.label === "Footer notes")?.value).toEqual(expected);
    expect(label).toBe("Condensate Stack Schedule footer notes updated (2 notes)");
  }, 120_000);

  it("cast-in-sleeve clears the pipe in a sleeve cast into its wall, and nothing else (#275)", async () => {
    const result = await run("cast-in-sleeve");
    expect(result.report).toMatchObject([{ label: "A sleeve cast into a wall", value: {
      before: ["A", "B", "C", "SL-1", "SL-2"].map((of) => `clash-hard: ${of} + W-1`),
      after: ["cast-in-host: SL-2 + W-1", "clash-hard: B + W-1", "clash-hard: C + W-1", "penetration: A + W-1"],
    } }]);
  }, 120_000);

  it("cast-in-cage: a cage that names its pier stops clashing with it, and nothing else does (#274)", async () => {
    const { model: m, report } = await run("cast-in-cage");
    const before = report?.find((r) => r.label === "Before")?.value as string[];
    const after = report?.find((r) => r.label === "After the cages name their piers")?.value as string[];
    expect(before).toHaveLength(4);
    expect(before.filter((t) => /CAGE-1/.test(t) && /P-1/.test(t))).toHaveLength(1);
    // The long cage is now told it sticks out of its pier, and the pipe still hits the first cage and its pier.
    expect(after).toHaveLength(3);
    expect(after.filter((t) => /CAGE-2 stands .* out of P-2, the element it is cast into/.test(t))).toHaveLength(1);
    expect(after.some((t) => /CAGE-1/.test(t) && /P-1\b/.test(t) && !/pipe/i.test(t))).toBe(false);
    expect(Object.values(m.elements).filter((p) => p.kind === "part" && p.castInId !== undefined)).toHaveLength(2);
  }, 120_000);

  it("assistant-plant-room-layout lays out plant equipment round room constraints and verifies technicalRoomFit, clashes and routes (#2289)", async () => {
    const { model, report } = await run("assistant-plant-room-layout");
    expect(ofKind(model, "part")).toHaveLength(2);
    expect(report?.find((r) => r.label.startsWith("Technical room fit passes for PR-1:"))?.label).toBe("Technical room fit passes for PR-1: yes");
    expect(report?.find((r) => r.label.startsWith("Every equipment clearance stays empty:"))?.label).toBe("Every equipment clearance stays empty: yes");
    expect(report?.find((r) => r.label.startsWith("Every equipment service front has a 36 in. route to D-1:"))?.label).toBe("Every equipment service front has a 36 in. route to D-1: yes");
    expect(report?.find((r) => r.label.startsWith("Level clash check clean:"))?.label).toBe("Level clash check clean: yes");
  }, 120_000);

  it("assistant-layout-compare evaluates standard vs generous layout parameter sets and checks.compareOptions with no blended score (#2289)", async () => {
    const { model, report } = await run("assistant-layout-compare");
    expect(ofKind(model, "component").length).toBeGreaterThan(0);
    const paramReport = report?.find((r) => r.label === "Layout parameter sets compared (no blended score)")?.value as {
      sets: { option: string; stations: number }[];
      rankedBy: { mostStations: string[]; widestAisle: string[] };
    };
    expect(paramReport.rankedBy.mostStations[0]).toBe("standard");
    expect(paramReport.rankedBy.widestAisle[0]).toBe("generous");
    expect(report?.find((r) => r.label.startsWith("Placed layout (standard) verified:"))?.label).toBe("Placed layout (standard) verified: yes");
    const optReport = report?.find((r) => r.label === "Design options compared via checks.compareOptions (no blended score)")?.value as {
      rows: { option: string; firstCost: string }[];
      areaBrief: { program: { status: string }[] };
    };
    expect(optReport.rows).toHaveLength(3);
    expect(optReport.rows[2]?.firstCost).toBe("not compared");
    expect(optReport.areaBrief.program[0]?.status).toBe("met");
  }, 120_000);

  it("presentation-template generates themed Arrival and Plan-to-Room storyboards on Showcase without modifying native building elements (#4525)", async () => {
    const start = freshShowcase();
    const buildingKinds = new Set(["wall", "slab", "column", "beam", "roof", "room", "space", "opening", "part"]);
    const snapshotBuilding = (m: ModelState) =>
      Object.values(m.elements)
        .filter((e) => buildingKinds.has(e.kind))
        .sort((a, b) => a.id.localeCompare(b.id));
    const buildingBefore = snapshotBuilding(start);
    const { model, report } = await runExample(KIT_EXAMPLE_SOURCES["presentation-template"] ?? "", {
      repoRoot: REPO_ROOT,
      start,
    });
    expect(snapshotBuilding(model)).toEqual(buildingBefore);

    const arrival = model.elements["view-3d-template-arrival"];
    const planToRoom = model.elements["view-3d-template-plan-to-room"];
    const classic = model.elements["view-3d-flythrough-campus"];
    expect(arrival?.kind).toBe("view");
    expect(planToRoom?.kind).toBe("view");
    expect(classic?.kind).toBe("view");
    const arrivalFly = field<{ flythrough?: { presentationTheme?: { preset?: string }; shots?: unknown[] } }>(arrival, "props")?.flythrough;
    const planFly = field<{ flythrough?: { presentationTheme?: { preset?: string }; shots?: unknown[] } }>(planToRoom, "props")?.flythrough;
    const classicFly = field<{ flythrough?: { presentationTheme?: unknown } }>(classic, "props")?.flythrough;
    expect(arrivalFly?.presentationTheme?.preset).toBe("editorial_dark");
    expect(arrivalFly?.shots).toHaveLength(3);
    expect(planFly?.presentationTheme?.preset).toBe("blueprint_minimal");
    expect(planFly?.shots).toHaveLength(3);
    expect(classicFly?.presentationTheme).toBeUndefined();

    const summary = report?.find((r) => r.label === "Presentation templates")?.value as {
      arrival: { id: string; theme: string };
      planToRoom: { id: string; theme: string };
      preservedClassicCount: number;
    };
    expect(summary.arrival).toMatchObject({ id: "view-3d-template-arrival", theme: "editorial_dark" });
    expect(summary.planToRoom).toMatchObject({ id: "view-3d-template-plan-to-room", theme: "blueprint_minimal" });
    expect(summary.preservedClassicCount).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("presentation-reveal-alternatives generates Drawing-to-Building and Design-Alternatives storyboards on Showcase without modifying native building elements (#4525)", async () => {
    const start = freshShowcase();
    const buildingKinds = new Set(["wall", "slab", "column", "beam", "roof", "room", "space", "opening", "part"]);
    const snapshotBuilding = (m: ModelState) =>
      Object.values(m.elements)
        .filter((e) => buildingKinds.has(e.kind))
        .sort((a, b) => a.id.localeCompare(b.id));
    const buildingBefore = snapshotBuilding(start);
    const { model, report } = await runExample(KIT_EXAMPLE_SOURCES["presentation-reveal-alternatives"] ?? "", {
      repoRoot: REPO_ROOT,
      start,
    });
    expect(snapshotBuilding(model)).toEqual(buildingBefore);

    const revealView = model.elements["view-3d-template-drawing-to-building"];
    const altView = model.elements["view-3d-template-design-alternatives"];
    expect(revealView?.kind).toBe("view");
    expect(altView?.kind).toBe("view");
    const revealFly = field<{ flythrough?: { presentationTheme?: { preset?: string }; shots?: { visualStyle?: string; finishReveal?: number; cropBox3d?: unknown }[] } }>(revealView, "props")?.flythrough;
    const altFly = field<{ flythrough?: { presentationTheme?: { preset?: string }; shots?: { stateBadge?: { role?: string; stateRef?: string } }[] } }>(altView, "props")?.flythrough;
    expect(revealFly?.presentationTheme?.preset).toBe("blueprint_minimal");
    expect(revealFly?.shots).toHaveLength(4);
    expect(revealFly?.shots?.[0]?.visualStyle).toBe("hidden_line");
    expect(revealFly?.shots?.[0]?.cropBox3d).toBeDefined();
    expect(revealFly?.shots?.[3]?.visualStyle).toBe("realistic");
    expect(revealFly?.shots?.[3]?.finishReveal).toBe(1);
    expect(altFly?.presentationTheme?.preset).toBe("editorial_light");
    expect(altFly?.shots?.length).toBeGreaterThanOrEqual(2);
    expect(altFly?.shots?.[0]?.stateBadge).toMatchObject({ role: "before", stateRef: "Main · Rev 12" });
    expect(altFly?.shots?.[1]?.stateBadge).toMatchObject({ role: "after", stateRef: "option-home-office · Rev 15" });

    const summary = report?.find((r) => r.label === "Presentation reveal & alternatives")?.value as {
      drawingToBuilding: { id: string; cutMode: string };
      designAlternatives: { id: string; comparisonSummary: { matchedViewpoints: number } };
    };
    expect(summary.drawingToBuilding).toMatchObject({ id: "view-3d-template-drawing-to-building", cutMode: "plan" });
    expect(summary.designAlternatives.id).toBe("view-3d-template-design-alternatives");
    expect(summary.designAlternatives.comparisonSummary.matchedViewpoints).toBeGreaterThanOrEqual(1);
  }, 120_000);

  it("edit-room renames and swaps room numbers in place while preserving room IDs and room tags (#4526)", async () => {
    const { model, report } = await run("edit-room");
    const rooms = ofKind(model, "room");
    expect(rooms).toHaveLength(2);
    expect(model.elements["rm-edit-101"]).toMatchObject({ id: "rm-edit-101", kind: "room", number: "102", name: "Meeting room" });
    expect(model.elements["rm-edit-102"]).toMatchObject({ id: "rm-edit-102", kind: "room", number: "101", name: "Storage" });
    const tags = ofKind(model, "drawing_item").filter((el) => el.kind === "drawing_item" && el.shape === "tag");
    expect(tags).toHaveLength(2);
    expect(report?.find((r) => r.label === "Updated rooms")?.value).toMatchObject([
      { id: "rm-edit-101", number: "102", name: "Meeting room" },
      { id: "rm-edit-102", number: "101", name: "Storage" },
    ]);
  }, 120_000);

  it("stage-rule-settings: sets firm stage floors, refuses project lowering, and escalates findings by stage (#2387)", async () => {
    const { report } = await run("stage-rule-settings");
    const refusals = report?.find((r) => r.label === "Refused project attempts to weaken firm floor")?.value as { lowerStageFloor: string; clearRequireAvailable: string };
    expect(refusals.lowerStageFloor).toMatch(/cannot lower.*"review".*"info".*firm.*"warning"/i);
    expect(refusals.clearRequireAvailable).toMatch(/cannot set requireAvailable to false/i);
    expect(report?.find((r) => r.label === "Label collision severities by stage")?.value).toEqual({
      omitted: ["warning"],
      author: ["warning"],
      review: ["warning"],
      issue: ["error"],
    });
    expect(report?.find((r) => r.label === "Required availability check (no-host at issue stage)")?.value).toMatchObject({
      total: 1,
      bySeverity: { error: 1 },
      firstFinding: expect.stringMatching(/Required rule "no-host" could not run/),
    });
  }, 120_000);

  it("ifc-interchange-mep-equipment builds return/exhaust ducts, mounted grilles, pump, water heater, and hydronic AHU and writes level-scoped IFC4 (#2333)", async () => {
    const { model, exported } = await run("ifc-interchange-mep-equipment");
    expect(ofKind(model, "part")).toHaveLength(6);
    expect(ofKind(model, "mep_system")).toHaveLength(6);
    expect(exported).toHaveLength(1);
    expect(exported?.[0]).toMatchObject({ target: "ifc", fileName: "mep-equipment-ifc4.ifc", metadata: { schema: "IFC4" } });
    const text = readFileSync(exported![0]!.filePath!, "utf8");
    const step = readStep(text);
    expect(step.schemas).toEqual(["IFC4"]);
    expect(danglingReferences(step)).toEqual([]);
    expect(entityCounts(step)).toMatchObject({ IFCPUMP: 1, IFCBOILER: 1, IFCUNITARYEQUIPMENT: 2, IFCAIRTERMINAL: 2, IFCDISTRIBUTIONSYSTEM: 6 });
  }, 120_000);

  it("roof-interface reads Showcase east flat roof and RTU-1 without editing the model (#2348)", async () => {
    const start = freshShowcase();
    const result = await runExample(KIT_EXAMPLE_SOURCES["roof-interface"] ?? "", { repoRoot: REPO_ROOT, start });
    expect(result.model.revision).toBe(start.revision);
    const report = result.report?.find((r) => r.label === "Full roof interface report")?.value as Record<string, unknown>;
    expect(report).toMatchObject({
      schema: "roof-interface-handoff/1",
      purpose: "interface_handoff_only",
      state: "unverified",
      roof: { id: "roof-east-flat", state: "read", openingCount: 1, slopeZonesCount: 5 },
    });
  }, 120_000);

  it("foundation-anchor-handoff reads Showcase pads, S521-BP1 anchor assembly, site coordinates and signed reactions without editing the model (#2348)", async () => {
    const start = freshShowcase();
    const result = await runExample(KIT_EXAMPLE_SOURCES["foundation-anchor-handoff"] ?? "", { repoRoot: REPO_ROOT, start });
    expect(result.model.revision).toBe(start.revision);
    const report = result.report?.find((r) => r.label === "Full foundation handoff report")?.value as Record<string, unknown>;
    expect(report).toMatchObject({
      schema: "foundation-handoff/1",
      purpose: "foundation_handoff_only",
      state: "unverified",
      site: { state: "defined", crsCode: "EPSG:2283", verticalDatum: "NAVD88", coordinatesIncluded: true },
    });
  }, 120_000);

  it("cited-pdf-schedule-legend proposes cited schedule headings & legend and stages both onto sheet G-234 in one atomic edit (#2344)", async () => {
    const { model, report } = await run("cited-pdf-schedule-legend");
    const summary = report?.find((r) => r.label === "Cited PDF proposal")?.value as {
      citation: { sourceName: string; page: number };
      headings: { key: string; label: string }[];
      legendEntries: { code: string; description: string }[];
      staged: { scheduleViewId: string; legendViewId: string; scheduleHeadingCount: number; legendEntryCount: number };
    };
    expect(summary.citation).toMatchObject({ sourceName: "M-601-Schedules.pdf", page: 2 });
    expect(summary.headings.map((h) => h.label)).toEqual(["MARK", "DESCRIPTION", "CAPACITY", "NOTES"]);
    expect(summary.legendEntries.map((e) => e.code)).toEqual(["SD", "RG", "EF"]);
    expect(summary.staged).toMatchObject({
      scheduleViewId: "sched-cited-m601",
      legendViewId: "legend-cited-m601",
      scheduleHeadingCount: 4,
      legendEntryCount: 3,
    });
    const sheet = model.elements["sheet-g234"];
    expect(sheet?.kind).toBe("sheet");
    const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-g234", { projectName: "Cited PDF Test" }));
    expect(svg).toContain("CITED EQUIPMENT SCHEDULE (P.2)");
    expect(svg).toContain("CITED SYMBOL LEGEND (P.2)");
    expect(svg).toContain("M-601-SCHEDULES.PDF");
  }, 120_000);

  it("housing-unit-starter builds a 1-bedroom unit with rooms, walls, openings, floor, ceiling, and rule trace on empty and populated models (#2264)", async () => {
    const { model, report } = await run("housing-unit-starter");
    expect(ofKind(model, "space").map((s) => field<string>(s, "name")).sort()).toEqual(["Bath", "Bedroom", "Entry", "Living / Kitchen"]);
    expect(ofKind(model, "wall")).toHaveLength(12);
    expect(ofKind(model, "opening")).toHaveLength(7);
    expect(ofKind(model, "slab")).toHaveLength(1);
    expect(ofKind(model, "ceiling")).toHaveLength(1);
    const trace = report?.find((r) => r.label === "Rule trace")?.value as { element: string; field: string; source: string }[];
    expect(trace.some((t) => t.element === "hu-entry" && t.field === "use" && t.source === "code")).toBe(true);
    expect(trace.some((t) => t.source === "rule_of_thumb")).toBe(true);

    // Also runs cleanly on a populated model (auto-clearing existing geometry).
    const onStarter = await runExample(KIT_EXAMPLE_SOURCES["housing-unit-starter"] ?? "", { repoRoot: REPO_ROOT, start: starterModel("hu-existing") });
    expect(ofKind(onStarter.model, "space").some((s) => field<string>(s, "name") === "Bedroom")).toBe(true);
  }, 120_000);

  it("classroom-starter builds a classroom bay with alcove, space-use citations, and rule trace on empty and populated models (#2264)", async () => {
    const { model, report } = await run("classroom-starter");
    expect(ofKind(model, "space").map((s) => field<string>(s, "name")).sort()).toEqual(["Classroom (Age 9+)", "Coat / Storage Alcove"]);
    expect(ofKind(model, "wall")).toHaveLength(7);
    expect(ofKind(model, "opening")).toHaveLength(5);
    expect(ofKind(model, "slab")).toHaveLength(1);
    expect(ofKind(model, "ceiling")).toHaveLength(2);
    const trace = report?.find((r) => r.label === "Rule trace")?.value as { element: string; field: string; source: string }[];
    expect(trace.some((t) => t.element === "cr-classroom" && t.field === "use" && t.source === "code")).toBe(true);
    expect(trace.some((t) => t.element === "cr-alcove" && t.field === "use" && t.source === "code")).toBe(true);

    // Also runs cleanly on a populated model (auto-clearing existing geometry).
    const onStarter = await runExample(KIT_EXAMPLE_SOURCES["classroom-starter"] ?? "", { repoRoot: REPO_ROOT, start: starterModel("cr-existing") });
    expect(ofKind(onStarter.model, "space").some((s) => field<string>(s, "name") === "Classroom (Age 9+)")).toBe(true);
  }, 120_000);

  it("civil-site builds the 11-sheet Sample Commerce Park Arch D permit set through core tools (#319)", async () => {
    const { model, report } = await run("civil-site");
    const sheets = ofKind(model, "sheet")
      .filter((s) => !field<boolean>(s, "deleted"))
      .map((s) => field<string>(s, "number"))
      .sort();
    expect(sheets).toEqual(["C-001", "C-002", "C-101", "C-102", "C-103", "C-104", "C-201", "C-202", "C-301", "C-302", "C-401"]);
    const summary = report?.find((r) => r.label === "Commercial Site Plan Showcase Summary")?.value as Record<string, unknown>;
    expect(summary).toMatchObject({
      proposedSurfaceId: "gs-proposed-grade",
      sheets: ["C-001", "C-002", "C-101", "C-102", "C-103", "C-104", "C-201", "C-202", "C-301", "C-302", "C-401"],
    });
  }, 120_000);

  it("ifc-export-report and ifc-qto-coverage-check run cleanly on an empty starter model and pass on a covered synthetic building (#2155)", async () => {
    const emptyReport = await run("ifc-export-report");
    expect(emptyReport.steps).toBe(0);
    expect(emptyReport.report?.find((r) => r.label === "IFC export")?.value).toMatchObject({ schema: "IFC4X3_ADD2", elements: 0 });
    expect(emptyReport.report?.find((r) => r.label === "Coverage by IFC class")?.value).toMatch(/Nothing to write yet/);

    const emptyQto = await run("ifc-qto-coverage-check");
    expect(emptyQto.steps).toBe(0);
    expect(emptyQto.report?.find((r) => r.label === "IFC quantity-set check")?.value).toMatchObject({
      status: "empty",
      schema: "IFC4X3_ADD2",
      missing: [],
    });

    // Build a small covered model (wall, slab, beam, column) and verify both examples pass with zero edits.
    const buildSource = `import { building, defineScript, units } from "@permitzip/bim-script";
      export default defineScript({
        kind: "layout",
        reads: { all: true },
        parameters: {},
        run(ctx) {
          const { ft, in: inch } = units;
          const l1 = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: ft(0) });
          const l2 = building.level(ctx, { name: "Level 2", elevation: ft(12) });
          building.wall(ctx, { level: l1, from: { x: ft(0), y: ft(0) }, to: { x: ft(20), y: ft(0) }, thickness: inch(8), height: ft(12) });
          building.floor(ctx, { level: l1, points: [{ x: ft(0), y: ft(0) }, { x: ft(20), y: ft(0) }, { x: ft(20), y: ft(12) }, { x: ft(0), y: ft(12) }], thickness: inch(6) });
          building.column(ctx, { level: l1, topLevel: l2, at: { x: ft(0), y: ft(12) }, section: "W10X33", mark: "C1" });
          building.column(ctx, { level: l1, topLevel: l2, at: { x: ft(20), y: ft(12) }, section: "W10X33", mark: "C2" });
          building.beam(ctx, { level: l2, from: { x: ft(0), y: ft(12) }, to: { x: ft(20), y: ft(12) }, section: "W16X26", mark: "B1" });
          ctx.label("Build sample covered building");
          ctx.note({ publicNote: "Sample covered building for IFC Qto check." });
        },
      });`;
    const built = await runScriptThroughCoreTools(starterModel("ifc-qto-covered"), buildSource, { repoRoot: REPO_ROOT, apply: true });
    expect(built).toMatchObject({ ok: true });
    const revBefore = built.model.revision;
    const passed = await runScriptThroughCoreTools(built.model, KIT_EXAMPLE_SOURCES["ifc-qto-coverage-check"] ?? "", {
      repoRoot: REPO_ROOT,
      apply: false,
      acceptReports: true,
      values: { strict: true },
    });
    expect(passed.ok).toBe(true);
    expect(passed.model.revision).toBe(revBefore);
    const passedReport = passed.preview?.report as { label: string; value: unknown }[] | undefined;
    expect(passedReport?.find((r) => r.label === "IFC quantity-set check")?.value).toMatchObject({
      status: "pass",
      schema: "IFC4X3_ADD2",
      missing: [],
      message: expect.stringContaining("PASS:"),
    });
    const covered = await runExample(KIT_EXAMPLE_SOURCES["ifc-export-report"] ?? "", {
      repoRoot: REPO_ROOT,
      start: built.model,
    });
    expect(covered.steps).toBe(0);
    expect(covered.report?.find((r) => r.label === "Building elements with no quantity set")?.value).toBe("none");
  }, 180_000);

  it("ifc-qto-coverage-check fails in plain words on a model whose slab lacks a base quantity set, and stops when strict is true (#2155)", async () => {
    // Showcase currently has IfcSlab instances without base quantity sets (while walls, beams and columns are covered).
    const start = freshShowcase();
    const res = await runExample(KIT_EXAMPLE_SOURCES["ifc-qto-coverage-check"] ?? "", {
      repoRoot: REPO_ROOT,
      start,
    });
    expect(res.model.revision).toBe(start.revision);
    expect(res.steps).toBe(0);
    const verdict = res.report?.find((r) => r.label === "IFC quantity-set check")?.value as {
      status: string;
      schema: string;
      message: string;
      missing: string[];
      classes: { ifcClass: string; elements: number; withQuantitySet: number; missingQuantitySet: number; status: string }[];
    };
    expect(verdict.schema).toBe("IFC4X3_ADD2");
    expect(verdict.status).toBe("fail");
    expect(verdict.message).toMatch(/FAIL: IFC export would leave building elements without base quantity sets/);
    expect(verdict.missing.some((line) => line.startsWith("IfcSlab:"))).toBe(true);
    for (const coveredClass of ["IfcWall", "IfcBeam", "IfcColumn"]) {
      const row = verdict.classes.find((c) => c.ifcClass === coveredClass);
      expect(row?.elements).toBeGreaterThan(0);
      expect(row?.status).toBe("pass");
    }
    // Strict mode stops the script in plain words naming the missing class.
    const strictRun = await runScriptThroughCoreTools(start, KIT_EXAMPLE_SOURCES["ifc-qto-coverage-check"] ?? "", {
      repoRoot: REPO_ROOT,
      apply: false,
      acceptReports: true,
      values: { strict: true },
    });
    expect(strictRun.ok).toBe(false);
    expect(strictRun.model.revision).toBe(start.revision);
    expect(JSON.stringify(strictRun.preview)).toMatch(/FAIL: IFC export would leave building elements without base quantity sets.*IfcSlab/);
  }, 180_000);
  it("harmonic-distortion-ieee519 evaluates IEEE 519-2022 THD/TDD + IEEE C57.110 K-factor derating and places a live calc block on E-703", async () => {
    const { model, report } = await run("harmonic-distortion-ieee519");
    const summary = report?.find((r) => r.label === "18-pulse VFD PCC study (IEEE 519-2022 / C57.110-2018)")?.value as {
      status: string;
      isc_il_ratio: number;
      tdd_pct: number;
      recommended_k_rating: string;
      reference_cases: number;
    };
    expect(summary).toMatchObject({
      status: "pass",
      isc_il_ratio: 60,
      recommended_k_rating: "K-4",
      reference_cases: 4,
    });
    expect(summary.tdd_pct).toBeCloseTo(3.1, 2);
    const sheet = ofKind(model, "sheet").find((e) => field<string>(e, "number") === "E-703");
    expect(sheet).toBeDefined();
    if (!sheet) throw new Error("Expected sheet E-703");
    const svg = sceneToSvg(buildSheetSceneFor(model, sheet.id, { projectName: "IEEE 519 Study" }));
    expect(svg).toContain("IEEE 519-2022");
    expect(svg).toContain("K-4");
  }, 120_000);
});
