/**
 * @jest-environment node
 *
 * A text type can be the default for view titles: the name under every placed view prints in it,
 * the scale line keeps its proportion, and the space a title takes follows. With none assigned,
 * titles print as they always have.
 */
import {
  DEFAULT_SETTINGS,
  VIEW_TITLE_TEXT_STYLE_FEATURE,
  buildSheetSceneFor,
  executeCommand,
  frameForViewport,
  layoutSheet,
  paperTextWidth,
  sheetLayoutCommand,
  sheetViewportOverhangs,
  sheetViewportOverlaps,
  viewScaleText,
  viewTitleLook,
  viewportPrintBoxes,
  viewportTitleLayout,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type Primitive,
  type Revision,
} from "../src";

type TextStyleCommand = Extract<Command, { type: "create_text_style" }>;

function run(commands: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => {
    let model: ModelState = { modelId: "view-titles", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    for (const command of commands) {
      const out = executeCommand(model, command);
      if (!out.ok) throw new Error(`${command.type}: ${out.error.message}`);
      model = { ...out.model, revision: (model.revision + 1) as Revision };
    }
    return model;
  });
}

const placed: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_view", viewId: "v-1", name: "Level 1 Plan", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 9000, y: 6000 } }, props: { level: "Level 1", scale: 48 } },
  { type: "create_sheet", sheetId: "sh-1", number: "A-101", name: "Floor Plan" },
  { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-1", center: { x: 300, y: 250 } },
];
const style = (more: Partial<TextStyleCommand>): Command => ({ type: "create_text_style", styleId: "titles", name: "Titles", background: "transparent", defaultFor: ["view_title"], ...more });

const drawn = (model: ModelState): readonly Primitive[] => buildSheetSceneFor(model, "sh-1", { projectName: "P" }).primitives;
const text = (model: ModelState, pattern: RegExp) => {
  const found = drawn(model).find((p) => p.kind === "text" && pattern.test(p.text));
  if (found?.kind !== "text") throw new Error(`No text ${pattern}`);
  return found;
};
function layout(model: ModelState, hasBackRef = false) {
  const viewport = model.elements["vp-1"];
  const view = model.elements["v-1"];
  if (viewport?.kind !== "viewport" || view?.kind !== "view") throw new Error("Missing placed view");
  const frame = frameForViewport(model, viewport, view);
  return { ...viewportTitleLayout(frame, viewport, view.name, hasBackRef, viewTitleLook(model), viewScaleText(model, viewport, view)), frameBottom: frame.center.y + frame.size.y / 2 };
}

describe("view title text type", () => {
  const plain = run(placed);

  it("draws the standard title exactly as it always has", () => {
    const prims = drawn(plain);
    const { frameBottom, left, ruleEndX } = layout(plain);
    const at = prims.findIndex((p) => p.kind === "text" && p.text === "1  LEVEL 1 PLAN");
    expect(ruleEndX).toBeCloseTo(left + 120);
    expect(prims.slice(at - 1, at + 2)).toEqual([
      { kind: "line", a: { x: left, y: frameBottom + 9.5 }, b: { x: ruleEndX, y: frameBottom + 9.5 }, pen: "wide" },
      { kind: "text", at: { x: left, y: frameBottom + 8 }, text: "1  LEVEL 1 PLAN", size: 3.5, anchor: "start", bold: true },
      { kind: "text", at: { x: left, y: frameBottom + 13.5 }, text: expect.stringMatching(/^SCALE/), size: 2.2, anchor: "start" },
    ]);
  });

  it("prints the standard title until a text type is the default for view titles", () => {
    expect(text(plain, /LEVEL 1 PLAN/)).toMatchObject({ text: "1  LEVEL 1 PLAN", size: 3.5, bold: true });
    expect(text(plain, /^SCALE/)).toMatchObject({ size: 2.2 });
    expect(drawn(run([...placed, style({ defaultFor: ["note"], textSizeMm: 6 })]))).toEqual(drawn(plain));
  });

  it("prints a type that says what the standard title says exactly like the standard title", () => {
    expect(drawn(run([...placed, style({ textSizeMm: 3.5, bold: true, uppercase: true })]))).toEqual(drawn(plain));
  });

  it("prints the name and scale in the type's size, font, case, weight, background and colour", () => {
    const model = run([...placed, style({ textSizeMm: 7, fontFamily: "Arial", italic: true, background: "opaque", color: "#123456" })]);
    const name = text(model, /Level 1 Plan/);
    expect(name).toMatchObject({ text: "1  Level 1 Plan", size: 7, fontFamily: "Arial", italic: true, mask: true, color: "#123456" });
    expect(name).not.toHaveProperty("bold");
    expect(text(model, /^SCALE/)).toMatchObject({ size: 4.4, fontFamily: "Arial", mask: true, color: "#123456" });
  });

  it.each([1.2, 3.5, 7, 20])("keeps a %s mm title clear of the frame, its rule and its scale line, and inside its pick area", (textSizeMm) => {
    const model = run([...placed, style({ textSizeMm })]);
    const t = layout(model);
    const scale = text(model, /^SCALE/);
    expect(t.titleY - textSizeMm).toBeGreaterThanOrEqual(t.frameBottom + 1 - 1e-9);
    expect(t.ruleY - t.titleY).toBeGreaterThan(textSizeMm * 0.3);
    expect(scale.at.y).toBeCloseTo(t.scaleY);
    expect(scale.at.y - scale.size).toBeGreaterThan(t.ruleY);
    expect(t.hitRect.y).toBeLessThan(t.titleY - textSizeMm);
    expect(t.hitRect.y + t.hitRect.h).toBeGreaterThan(scale.at.y);
  });

  it.each([5, 7, 20])("ends the rule, north arrow and pick area past %s mm text, and keeps an opaque background off the bubble and the frame", (textSizeMm) => {
    const small: Command = { type: "set_view_crop", viewId: "v-1", crop: { min: { x: 0, y: 0 }, max: { x: 1500, y: 1500 } } };
    for (const name of ["A", "Mechanical and Plumbing Plan"]) {
      const model = run([...placed, small, { type: "rename_view", viewId: "v-1", name }, style({ textSizeMm, bold: true, uppercase: true, background: "opaque" })]);
      const scale = text(model, /^SCALE/);
      for (const hasBackRef of [false, true]) {
        const t = layout(model, hasBackRef);
        const end = t.textX + Math.max(paperTextWidth(name.toUpperCase(), textSizeMm, true), paperTextWidth(scale.text, scale.size));
        expect(t.ruleEndX).toBeGreaterThanOrEqual(end);
        expect(t.northArrowCenter.x).toBeGreaterThan(end + 5);
        expect(t.hitRect.x + t.hitRect.w).toBeGreaterThanOrEqual(end);
        if (hasBackRef) expect(t.textX - textSizeMm * 0.22).toBeGreaterThan(t.bubbleCenter.x + 6.35);
        expect(t.titleY - textSizeMm * 1.16).toBeGreaterThanOrEqual(t.frameBottom + 1 - 1e-9);
      }
    }
  });

  it.each([3.5, 10, 20])("keeps a %s mm title with narrow letters and its background inside the pick area and clear of the north arrow", (textSizeMm) => {
    const make = (background: "opaque" | "transparent") => run([
      ...placed,
      { type: "set_view_crop", viewId: "v-1", crop: { min: { x: 0, y: 0 }, max: { x: 1500, y: 1500 } } },
      { type: "rename_view", viewId: "v-1", name: "I".repeat(20) },
      { type: "set_viewport_title", viewportId: "vp-1", title: "no_scale" },
      style({ textSizeMm, background }),
    ]);
    const model = make("opaque");
    const t = layout(model);
    const clear = make("transparent");
    expect(text(clear, /I{20}$/).mask).not.toBe(true);
    expect(t.ruleEndX).toBeGreaterThan(layout(clear).ruleEndX);
    const heading = text(model, /I{20}$/);
    // The SVG uses a character-count background even when the glyphs are narrow.
    const end = heading.at.x + heading.text.length * textSizeMm * 0.64 + textSizeMm * 0.22;
    expect(heading.mask).toBe(true);
    expect(t.ruleEndX).toBeGreaterThanOrEqual(end);
    expect(t.northArrowCenter.x - 6).toBeGreaterThan(end);
    expect(t.hitRect.x + t.hitRect.w).toBeGreaterThanOrEqual(end);
    expect(t.hitRect.x).toBeLessThanOrEqual(heading.at.x - textSizeMm * 0.22);
    expect(t.hitRect.y).toBeLessThanOrEqual(heading.at.y - textSizeMm * 1.16 + 1e-9);
  });

  it("includes the background below a large scale line in the pick area", () => {
    const model = run([...placed, style({ textSizeMm: 20, background: "opaque" })]);
    const { hitRect } = layout(model);
    const scale = text(model, /^SCALE/);
    expect(hitRect.y + hitRect.h).toBeGreaterThanOrEqual(scale.at.y + scale.size * 0.4 - 1e-9);
  });

  it("moves nothing on a view that prints no title", () => {
    const none: Command = { type: "set_viewport_title", viewportId: "vp-1", title: "none" };
    expect(layout(run([...placed, none, style({ textSizeMm: 20 })]))).toEqual(layout(run([...placed, none])));
  });

  it("Arrange leaves room under each view for the larger title", () => {
    const second: readonly Command[] = [
      { type: "create_view", viewId: "v-2", name: "Level 1 Ceiling", viewType: "ceiling_plan", crop: { min: { x: 0, y: 0 }, max: { x: 9000, y: 6000 } }, props: { level: "Level 1", scale: 48 } },
      { type: "place_viewport", viewportId: "vp-2", sheetId: "sh-1", viewId: "v-2", center: { x: 300, y: 450 } },
    ];
    const step = (model: ModelState) => {
      const { moves } = layoutSheet(model, "sh-1", { mode: "grid", columns: 1 });
      return moves[1]!.center.y - moves[0]!.center.y;
    };
    const large = run([...placed, ...second, style({ textSizeMm: 14 })]);
    const t = layout(large);
    const grown = step(large) - step(run([...placed, ...second]));
    expect(grown).toBeGreaterThan(0);
    // The room under the frame reaches past the scale line.
    expect(16 + grown).toBeGreaterThan(t.scaleY - t.frameBottom - 0.01);
  });

  const narrow = (id: string, name = `Level ${id} Plan`): readonly Command[] => [
    { type: "create_view", viewId: `v-${id}`, name, viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 4800, y: 4800 } }, props: { level: "Level 1", scale: 48 } },
    { type: "place_viewport", viewportId: `vp-${id}`, sheetId: "sh-1", viewId: `v-${id}`, center: { x: 300, y: 250 } },
  ];
  const emptySheet = placed.filter((c) => c.type === "create_level" || c.type === "create_sheet");

  it.each(["pack", "grid"] as const)("Arrange (%s) keeps wide titles and north arrows off the next view", (mode) => {
    const model = run([...emptySheet, ...narrow("1"), ...narrow("2"), style({ textSizeMm: 10, fontFamily: "Courier New" })]);
    const { layout: planned, command } = sheetLayoutCommand(model, "sh-1", { mode });
    expect(planned.unplaced).toEqual([]);
    if (!command) throw new Error("Nothing moved");
    const out = executeCommand(model, command);
    if (!out.ok) throw new Error(out.error.message);
    expect(sheetViewportOverlaps(out.model, "sh-1")).toEqual([]);
    expect(sheetViewportOverhangs(out.model, "sh-1")).toEqual([]);
  });

  it.each(["pack", "grid"] as const)("Arrange (%s) reserves the printed reach of a standard heading and arrow past a short rule", (mode) => {
    const arrange = (name: string) => {
      const model = run([
        ...emptySheet, ...narrow("1", name), ...narrow("2"),
        ...["1", "2"].map((id): Command => ({ type: "set_viewport_title", viewportId: `vp-${id}`, titleRuleMm: 34 })),
      ]);
      const { layout: planned, command } = sheetLayoutCommand(model, "sh-1", { mode, gapMm: 12 });
      expect(planned.unplaced).toEqual([]);
      if (!command) throw new Error("Nothing moved");
      const out = executeCommand(model, command);
      if (!out.ok) throw new Error(out.error.message);
      return out.model;
    };
    const model = arrange("Main Building West Wing Level 1");
    const heading = text(model, /MAIN BUILDING/);
    const next = text(model, /LEVEL 2 PLAN/);
    const title = layout(model);
    expect(title.ruleEndX - title.ruleStartX).toBeCloseTo(34);
    expect(heading.at.y).toBeCloseTo(next.at.y);
    expect(title.northArrowCenter.x - 6).toBeGreaterThan(heading.at.x + paperTextWidth(heading.text, heading.size, true));
    expect(next.at.x - (title.northArrowCenter.x + 6)).toBeGreaterThanOrEqual(11.99);
    expect(sheetViewportOverlaps(model, "sh-1")).toEqual([]);
    expect(sheetViewportOverhangs(model, "sh-1")).toEqual([]);
    const short = arrange("Ground");
    expect(text(short, /LEVEL 2 PLAN/).at.x - text(short, /GROUND/).at.x).toBeCloseTo(112);
  });

  it("Arrange says when a title is wider than the sheet, even for one view", () => {
    const model = run([...emptySheet, ...narrow("1", "Enlarged Mechanical Equipment Room Plan, North and South Wings"), style({ textSizeMm: 20, fontFamily: "Courier New" })]);
    const { moves, unplaced } = layoutSheet(model, "sh-1", { mode: "pack" });
    expect(moves).toEqual([]);
    expect(unplaced).toEqual([expect.objectContaining({ viewportId: "vp-1", reason: expect.stringContaining("Shorten the view's name") })]);
  });

  it("Arrange shrinks a view to a scale where its title fits too", () => {
    const model = run([
      ...emptySheet,
      { type: "set_sheet_properties", sheetId: "sh-1", titleBlock: "ansi_b_mutinybim" },
      { type: "create_view", viewId: "v-1", name: "Plan", viewType: "floor_plan", crop: { min: { x: 0, y: 0 }, max: { x: 15504, y: 4800 } }, props: { level: "Level 1", scale: 48 } },
      { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "v-1", center: { x: 200, y: 150 } },
      style({ textSizeMm: 10, background: "opaque" }),
    ]);
    const { moves, unplaced } = layoutSheet(model, "sh-1", { mode: "pack", fitScales: true });
    expect(unplaced).toEqual([]);
    expect(moves).toEqual([expect.objectContaining({ viewportId: "vp-1", scale: 64 })]);
  });

  it("Arrange keeps no room for a scale line that isn't printed", () => {
    const step = (title: "with_line" | "no_scale" | "number_only") => {
      const model = run([
        ...emptySheet, ...narrow("1"), ...narrow("2"),
        ...["1", "2"].flatMap((id): Command[] => [{ type: "set_viewport_title", viewportId: `vp-${id}`, title }, { type: "set_viewport_north_arrow", viewportId: `vp-${id}`, show: false }]),
        style({ textSizeMm: 20 }),
      ]);
      const { moves } = layoutSheet(model, "sh-1", { mode: "grid", columns: 1 });
      return (moves[1]?.center.y ?? 0) - (moves[0]?.center.y ?? 0);
    };
    expect(step("no_scale")).toBeCloseTo(step("number_only"), 2);
    expect(step("with_line") - step("no_scale")).toBeGreaterThan(12);
  });

  it("keeps long standard headings clear of the north arrow, including with a short custom rule", () => {
    const frame = { center: { x: 255, y: 245 }, size: { x: 400, y: 200 } };
    const name = "Site Landscape & Buffer Planting Plan (Unified Campus)";
    for (const options of [{}, { titleRuleMm: 34 }]) {
      const layout = viewportTitleLayout(frame, options, name, false);
      const end = layout.textX + paperTextWidth(`1  ${name.toUpperCase()}`, 3.5, true);
      expect(layout.northArrowCenter.x - 6).toBeGreaterThan(end);
      expect(layout.hitRect.x + layout.hitRect.w).toBeGreaterThanOrEqual(end);
      if (options.titleRuleMm) expect(layout.ruleEndX - layout.ruleStartX).toBeCloseTo(options.titleRuleMm);
      else expect(layout.ruleEndX).toBeLessThan(end);
    }
  });

  it("measures a Courier title at the standard height, so its pick area covers it", () => {
    const frame = { center: { x: 100, y: 100 }, size: { x: 30, y: 30 } };
    const name = "Enlarged mechanical room plan, north";
    const courier = viewTitleLook(run([...placed, style({ textSizeMm: 3.5, bold: true, uppercase: true, fontFamily: "Courier New" })]));
    const { hitRect, ruleEndX, textX } = viewportTitleLayout(frame, {}, name, false, courier, "");
    const end = textX + `1  ${name}`.length * 0.6 * (3.5 / 0.718);
    expect(ruleEndX).toBeGreaterThan(end);
    expect(hitRect.x + hitRect.w).toBeGreaterThan(end);
  });

  it("counts an opaque background as printed, so collision checks see it", () => {
    const boxOf = (background: "opaque" | "transparent") => {
      const model = run([...placed, style({ textSizeMm: 20, background })]);
      const viewport = model.elements["vp-1"];
      const view = model.elements["v-1"];
      if (viewport?.kind !== "viewport" || view?.kind !== "view") throw new Error("Missing placed view");
      const box = viewportPrintBoxes(model, viewport, view, 1, frameForViewport(model, viewport, view)).find((b) => b.part === "title");
      if (!box) throw new Error("No title box");
      return box;
    };
    const scaleSize = 2.2 * (20 / 3.5);
    expect(boxOf("opaque").max.y - boxOf("transparent").max.y).toBeCloseTo(scaleSize * 0.4, 2);
  });

  it("has one text type for view titles at a time", () => {
    const model = run([...placed, style({ textSizeMm: 5 }), style({ styleId: "other", name: "Other", textSizeMm: 6 })]);
    expect(viewTitleLook(model).nameSizeMm).toBe(6);
  });

  it("refuses the role in words when the model server can't store it, and still saves other changes", () => {
    const save = (command: Command, model = plain) => withUpgradePolicy((feature) => feature !== VIEW_TITLE_TEXT_STYLE_FEATURE, () => executeCommand(model, command));
    const refused = save(style({}));
    expect(refused.ok ? "" : refused.error.message).toMatch(/view titles can't be saved yet/);
    const update = save({ type: "update_text_style", styleId: "txt-note-3-32", defaultFor: ["view_title"] });
    expect(update.ok ? "" : update.error.message).toMatch(/view titles can't be saved yet/);
    expect(save(style({ defaultFor: ["note"] })).ok).toBe(true);
    // Already assigned: any edit that would write the role again is refused, whichever style is edited.
    const assigned = run([...placed, style({ defaultFor: ["note", "view_title"] })]);
    for (const command of [{ type: "update_text_style", styleId: "titles", textSizeMm: 5 }, style({ styleId: "b", name: "B", defaultFor: ["note"] })] as const) {
      const again = save(command, assigned);
      expect(again.ok ? "" : again.error.message).toMatch(/view titles can't be saved yet/);
    }
  });
});
