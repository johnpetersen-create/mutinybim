/**
 * @jest-environment node
 *
 * The standard architect's scales a sheet names: 1/32", 3/32" and 6" = 1'-0"
 * print as US architectural scales on an imperial set (not 1:128), a metric
 * set prints the ratio, and fitting a view to a sheet can stop at 3/32".
 */
import {
  DEFAULT_SETTINGS,
  STANDARD_SCALES,
  buildSheetSceneFor,
  executeCommand,
  fitScale,
  scaleLabel,
  sheetScaleText,
  type Command,
  type ModelState,
  type Revision,
} from "../src";
import { parseDrawingScale } from "../src/spaces/space-geometry";

function run(cmds: readonly Command[], unitSystem: "imperial" | "metric" = "imperial"): ModelState {
  let m: ModelState = { modelId: "arch-scales", revision: 0 as Revision, elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem } };
  for (const cmd of cmds) {
    const r = executeCommand(m, cmd);
    if (!r.ok) throw new Error(`${cmd.type} failed: ${r.error.message}`);
    m = { ...r.model, revision: (m.revision + 1) as Revision };
  }
  return m;
}

const FT = 304.8;
const sectionAt = (scale: number): Command[] => [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  {
    type: "create_view",
    viewId: "v-sec",
    name: "Building Section",
    viewType: "section",
    crop: { min: { x: 0, y: 0 }, max: { x: 60 * FT, y: 30 * FT } },
    props: { scale, section: { start: { x: 0, y: 10 * FT }, end: { x: 60 * FT, y: 10 * FT }, depthMm: 10 * FT, direction: 1 } },
  },
  { type: "create_sheet", sheetId: "sh-1", number: "A-301", name: "Sections" },
  { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-sec", center: { x: 300, y: 250 } },
];

const sheetTexts = (model: ModelState) =>
  buildSheetSceneFor(model, "sh-1", { projectName: "P" }).primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));

describe("standard architect's scales", () => {
  it("labels 1/32\", 3/32\" and 6\" = 1'-0\" and keeps the existing labels", () => {
    expect(scaleLabel(384)).toBe('1/32" = 1\'-0"');
    expect(scaleLabel(128)).toBe('3/32" = 1\'-0"');
    expect(scaleLabel(2)).toBe('6" = 1\'-0"');
    expect(scaleLabel(192)).toBe('1/16" = 1\'-0"');
    expect(scaleLabel(4)).toBe('3" = 1\'-0"');
    // Scale 1 stays a bare ratio: on detail views, schedules and diagrams it means "no drawing scale".
    expect(scaleLabel(1)).toBe("1:1");
    expect(STANDARD_SCALES.some((s) => s.scale === 1)).toBe(false);
  });

  it("prints a ratio on a metric set, so 1:2 never reads as 6\" = 1'-0\"", () => {
    expect(scaleLabel(128, "metric")).toBe("1:128");
    expect(scaleLabel(2, "metric")).toBe("1:2");
    expect(scaleLabel(600, "metric")).toBe("1:600");
    expect(scaleLabel(128, "imperial")).toBe('3/32" = 1\'-0"');
  });

  it("lists the scales smallest drawing first, each label reading back as its own scale", () => {
    const scales = STANDARD_SCALES.map((s) => s.scale);
    expect(scales).toEqual([...scales].sort((a, b) => b - a));
    expect(new Set(scales).size).toBe(scales.length);
    expect(scales).toEqual(expect.arrayContaining([384, 128, 2]));
    for (const s of STANDARD_SCALES) expect(parseDrawingScale(s.label)).toBeCloseTo(s.scale, 9);
  });

  it("titles a building section at 1:128 as 3/32\" = 1'-0\" on an imperial sheet and 1:128 on a metric one", () => {
    const imperial = run(sectionAt(128));
    expect(sheetTexts(imperial)).toContain('SCALE: 3/32" = 1\'-0"');
    expect(sheetTexts(imperial)).not.toContain("SCALE: 1:128");
    const sheet = imperial.elements["sh-1"];
    if (sheet?.kind !== "sheet") throw new Error("missing sheet");
    expect(sheetScaleText(imperial, sheet)).toBe('3/32" = 1\'-0"');

    const metric = run(sectionAt(128), "metric");
    expect(sheetTexts(metric)).toContain("SCALE: 1:128");
    const metricSheet = metric.elements["sh-1"];
    if (metricSheet?.kind !== "sheet") throw new Error("missing sheet");
    expect(sheetScaleText(metric, metricSheet)).toBe("1:128");
  });

  it("fits a view at 3/32\" when 1/8\" is too big and 1/16\" would be needlessly small", () => {
    const model = run(sectionAt(48));
    const view = model.elements["v-sec"];
    if (view?.kind !== "view") throw new Error("missing view");
    // The 60' crop is 190.5 mm wide at 1/8", 142.9 mm at 3/32" and 95.3 mm at 1/16".
    const room = { x: 160, y: 400 };
    expect(fitScale(model, view, 48, room)).toBe(128);
    // The default floor is 1/16"; 1/32" only when the caller allows it.
    expect(fitScale(model, view, 48, { x: 60, y: 400 })).toBeNull();
    expect(fitScale(model, view, 48, { x: 60, y: 400 }, 384)).toBe(384);
  });
});
