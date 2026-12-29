/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS, buildSheetSceneFor, builtinFormTemplate, builtinPartType, executeCommand, withUpgradePolicy,
  type Command, type ModelState, type Revision,
} from "@permitzip/bim-kernel";
import { formScheduleToV2 } from "@permitzip/bim-kernel/schedules";
import { visibleFill, visibleStroke } from "@permitzip/bim-kernel";
import { LintEngine, readLintConfig, type Finding } from "@permitzip/bim-lint";
import { evaluateNormalPhotometrics, lightingSheetCheckSpec, measuredOverlay, photometricSheetReport } from "../src";

installFirstPartyAddOns();

const RULE = "photometric-sheet-incomplete";
const pts = [{ x: 0, y: 0 }, { x: 4800, y: 0 }, { x: 4800, y: 3200 }, { x: 0, y: 3200 }];

function run(model: ModelState, commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => commands.reduce((m, command) => {
    const result = executeCommand(m, command);
    if (!result.ok) throw new Error(command.type + ": " + result.error.message);
    return result.model;
  }, model));
}

interface Options { readonly schedule?: "here" | "elsewhere" | "none"; readonly crop?: "lit" | "away"; readonly light?: boolean }

function lightingSet({ schedule = "here", crop = "lit", light = true }: Options = {}): ModelState {
  const troffer = builtinPartType("builtin:troffer-2x4-led-em@1");
  if (!troffer) throw new Error("Missing built-in fixture type.");
  const initial: ModelState = { modelId: "lighting-sheet", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return run(initial, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "save_part_types", types: [{ typeId: troffer.id, definition: troffer.definition }] },
    { type: "add_architecture", levelId: "L1", walls: pts.map((start, i) => ({ wallId: "wall-" + i, start, end: pts[(i + 1) % pts.length]!, thicknessMm: 150, heightMm: 3000 })),
      rooms: [{ roomId: "room-100", number: "100", name: "Open office", outline: pts }], openings: [], casework: [] },
    ...(light ? [
      { type: "place_part", partId: "light-1", typeId: troffer.id, levelId: "L1", position: { x: 2400, y: 1600 }, offsetMm: 2700, mark: "LT-1" } as Command,
      { type: "set_element_values", elementIds: ["light-1"], values: { "electrical.photometric_profile": "troffer_2x4_led" } } as Command,
    ] : []),
    { type: "create_view", viewId: "plan", name: "Lighting Plan", viewType: "ceiling_plan",
      crop: crop === "away" ? { min: { x: 15000, y: 15000 }, max: { x: 15600, y: 15600 } } : { min: { x: -300, y: -300 }, max: { x: 5100, y: 3500 } },
      props: { level: "Level 1", scale: 48, discipline: "electrical", photometrics: { photometricsMode: "normal", gridSpacingFt: 2 } } },
    { type: "create_view", viewId: "summary", name: "Photometric Summary", viewType: "schedule",
      props: { discipline: "electrical", formSchedule: { kind: "photometric_summary", template: builtinFormTemplate("photometric_summary") } } },
    { type: "create_sheet", sheetId: "sheet", number: "E-801", name: "Lighting" },
    { type: "create_sheet", sheetId: "other", number: "E-802", name: "Schedules" },
    { type: "place_viewport", viewportId: "vp-plan", sheetId: "sheet", viewId: "plan", center: { x: 150, y: 150 } },
    ...(schedule === "none" ? [] : [{ type: "place_viewport", viewportId: "vp-summary", sheetId: schedule === "here" ? "sheet" : "other", viewId: "summary", center: { x: 510, y: 150 } } as Command]),
  ]);
}

function findings(model: ModelState): Finding[] {
  const engine = new LintEngine();
  engine.build(model);
  return engine.check({ config: readLintConfig({ ruleset: "issue", include_linked: false }), onlyRules: [RULE] });
}

const brief = (fs: readonly Finding[]) => fs.map((f) => [f.message, [...f.elementIds].sort()]);

describe("photometric-sheet-incomplete", () => {
  it("finds nothing on a sheet whose overlay draws and whose summary schedule has rows", () => {
    const model = lightingSet();
    expect(findings(model)).toEqual([]);
    const sheet = model.elements.sheet;
    if (sheet?.kind !== "sheet") throw new Error("no sheet");
    expect(photometricSheetReport(model, sheet)).toMatchObject({
      sheetId: "sheet", number: "E-801",
      plans: [{ viewportId: "vp-plan", viewId: "plan", overlayDrawn: true }],
      summaries: [{ viewportId: "vp-summary", viewId: "summary", rows: 1, problem: null }],
    });
  });

  it("warns when the plan's crop misses the lit room, so the overlay adds nothing to the print", () => {
    expect(brief(findings(lightingSet({ crop: "away" })))).toEqual([
      ["Sheet E-801: Lighting Plan has normal photometrics on, but its overlay draws nothing on the sheet", ["plan", "sheet", "vp-plan"]],
    ]);
  });

  it("warns when no photometric summary is on the same sheet, even if another sheet carries one", () => {
    for (const schedule of ["none", "elsewhere"] as const) {
      expect(brief(findings(lightingSet({ schedule })))).toEqual([
        ["Sheet E-801 shows normal photometrics but no photometric summary schedule", ["sheet", "vp-plan"]],
      ]);
    }
  });

  it("warns when the summary has no rows, and when the overlay prints only its status badge", () => {
    // With no room the summary is empty, and the overlay has no grid to draw: only its "not checked" badge prints.
    const empty = run(lightingSet(), [{ type: "delete_elements", ids: ["room-100"], policy: "disconnect" } as Command]);
    expect(brief(findings(empty))).toEqual([
      ["Sheet E-801: Lighting Plan has normal photometrics on, but its overlay draws nothing on the sheet", ["plan", "sheet", "vp-plan"]],
      ["Sheet E-801: photometric summary Photometric Summary has no rows", ["sheet", "summary", "vp-summary"]],
    ]);
  });

  it("does not count a deleted summary viewport, and ignores sheets without normal photometrics", () => {
    const gone = run(lightingSet(), [{ type: "delete_elements", ids: ["vp-summary"], policy: "disconnect" } as Command]);
    expect(brief(findings(gone)).map(([m]) => m)).toEqual(["Sheet E-801 shows normal photometrics but no photometric summary schedule"]);
    for (const mode of ["off", "egress"] as const) {
      const other = run(lightingSet({ schedule: "none" }), [{ type: "set_view_properties", viewId: "plan", props: { photometrics: { photometricsMode: mode, gridSpacingFt: 2 } } } as Command]);
      expect(findings(other)).toEqual([]);
    }
  });

  it("counts a full-size crop that misses the room as drawing nothing: the status badge alone is not the overlay", () => {
    const model = run(lightingSet(), [{ type: "set_view_crop", viewId: "plan", crop: { min: { x: 60000, y: -300 }, max: { x: 65400, y: 3500 } }, keepViewportCenter: true } as Command]);
    expect(findings(model).map((f) => f.message)).toEqual(["Sheet E-801: Lighting Plan has normal photometrics on, but its overlay draws nothing on the sheet"]);
  });

  it("follows an edit to the plan's crop, and the reverse edit clears it", () => {
    const model = lightingSet();
    const away = run(model, [{ type: "set_view_crop", viewId: "plan", crop: { min: { x: 15000, y: 15000 }, max: { x: 15600, y: 15600 } }, keepViewportCenter: true } as Command]);
    expect(findings(away)).toHaveLength(1);
    const back = run(away, [{ type: "set_view_crop", viewId: "plan", crop: { min: { x: -300, y: -300 }, max: { x: 5100, y: 3500 } }, keepViewportCenter: true } as Command]);
    expect(findings(back)).toEqual([]);
  });

  it("is refused, not passed, when the check sees only part of the model", () => {
    const engine = new LintEngine();
    engine.build(lightingSet({ crop: "away" }));
    const coverage = engine.availability(readLintConfig({ ruleset: "issue", include_linked: false }), { partial: true }).find((r) => r.rule === RULE);
    expect(coverage?.reason).toMatch(/needs the whole model/);
  });
});

describe("electrical.lighting_sheet_check block", () => {
  it("prints the same findings as the rule, and refuses unknown options", () => {
    const model = lightingSet({ crop: "away", schedule: "none" });
    const spec = lightingSheetCheckSpec(model, {});
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toBe("Lighting sheets: 1 checked, 2 findings");
    expect(spec.sections?.find((s) => s.title === "Findings")?.rows.map((r) => r[1]).sort()).toEqual(findings(model).map((f) => f.message).sort());
    expect(lightingSheetCheckSpec(model, { options: { rows: 3 } })).toEqual({ refused: expect.stringContaining("rows is not one of them") });
    const clean = lightingSheetCheckSpec(lightingSet(), {});
    if ("refused" in clean) throw new Error(clean.refused);
    expect(clean.title).toBe("Lighting sheets: 1 checked, 0 findings");
  });
});

it("reads a printed v2 summary using the form renderer’s definition", () => {
  const m = lightingSet();
  const summary = m.elements.summary;
  if (summary?.kind !== "view" || !summary.props?.formSchedule) throw new Error("missing summary");
  const { formSchedule, ...other } = summary.props;
  const props = { ...other, scheduleV2: formScheduleToV2(formSchedule) };
  expect(findings({ ...m, elements: { ...m.elements, summary: { ...summary, props } } })).toEqual([]);
});

it("does not count grid ink in the missing corner of a triangular crop", () => {
  const min = { x: 0, y: 0 }, max = { x: 10, y: 10 };
  const clip = { min, max, polygon: [min, { x: 10, y: 0 }, { x: 0, y: 10 }] };
  const p = { x: 7, y: 7 }, q = { x: 8, y: 8 };
  expect(visibleStroke(p, q, clip)).toBe(false);
  expect(visibleStroke(min, q, clip)).toBe(true);
  expect(visibleFill([p, q, { x: 7, y: 8 }], clip)).toBe(false);
  expect(visibleFill([min, p, { x: 0, y: 8 }], clip)).toBe(true);
});

describe("normal workplane heatmap", () => {
  const heatmap = (spaceIds = ["room-100"]) => run(lightingSet(), [{
    type: "set_view_properties", viewId: "plan", props: { photometrics: {
      photometricsMode: "normal", showHeatmap: true, spaceIds,
      showGridValues: false, showContours: false, showFailingHighlights: false,
      contourLevels: [20, 5, 10, 10],
    } },
  }]);
  const printed = (m: ModelState) => buildSheetSceneFor(m, "sheet", { projectName: "Test" }).primitives;
  it("colors only measured samples and prints the same sorted thresholds in the key", () => {
    const model = heatmap();
    const ink = printed(model);
    const labels = ink.filter(p => p.kind === "text").map(p => p.text);
    expect(labels).toEqual(expect.arrayContaining(["<5 fc", "5+ fc", "10+ fc", "20+ fc"]));
    const key = ink.filter(p => p.kind === "fill" && !(measuredOverlay in p));
    const cells = ink.filter(p => p.kind === "fill" && measuredOverlay in p);
    const result = evaluateNormalPhotometrics(model, {
      level: "Level 1", calculationMode: "detailed", includeFurnitureOcclusion: true,
      useMaterialReflectances: true, interReflectance: true, spaceIds: ["room-100"],
    });
    const colors = ["#b8d5f7", "#9de2dc", "#fff0a8", "#f6a895"];
    const expected = result.spaces[0]!.gridPoints.map(pt => colors[pt.fc < 5 ? 0 : pt.fc < 10 ? 1 : pt.fc < 20 ? 2 : 3]);
    expect(new Set(expected).size).toBeGreaterThan(1);
    expect(cells.map(p => p.color)).toEqual(expected);
    expect(key.map(p => p.color)).toEqual(expect.arrayContaining(colors));
    expect(findings(model)).toEqual([]);
    expect(printed(lightingSet()).filter(p => p.kind === "fill" && colors.includes(p.color ?? ""))).toEqual([]);
  });
  it("keeps a selected room visible after creating its Space and counts their shared grid once", () => {
    const model = run(heatmap(), [{ type: "make_spaces_from_rooms", roomIds: ["room-100"] }]);
    const result = evaluateNormalPhotometrics(model, { spaceIds: ["room-100", "space:room-100"] });
    expect(result.spaces.map(grid => grid.spaceId)).toEqual(["space:room-100"]);
    expect(result.unresolvedSpaceIds).toBeUndefined();
    expect(printed(model).some(p => p.kind === "fill" && measuredOverlay in p)).toBe(true);
  });

  it("retains available readings but marks a partly missing selection as not checked", () => {
    const spaceIds = ["room-100", "gone", "gone"];
    const model = heatmap(spaceIds);
    const result = evaluateNormalPhotometrics(model, { spaceIds });
    expect(result).toMatchObject({ status: "not_checked", pass: false, unresolvedSpaceIds: ["gone"] });
    const ink = printed(model);
    expect(ink.some(p => p.kind === "fill" && measuredOverlay in p)).toBe(true);
    expect(ink.filter(p => p.kind === "text").map(p => p.text)).toEqual(expect.arrayContaining([
      expect.stringContaining("NOT CHECKED"), expect.stringContaining("Incomplete selection"),
    ]));
  });

  it("never counts key swatches or an unrelated room as measured ink", () => {
    expect(findings(heatmap(["other-room"]))).toHaveLength(1);
    const away = run(heatmap(), [{ type: "set_view_crop", viewId: "plan",
      crop: { min: { x: 60000, y: -300 }, max: { x: 65400, y: 3500 } }, keepViewportCenter: true }]);
    expect(findings(away)).toHaveLength(1);
    expect(() => heatmap([])).toThrow();
  });
});
