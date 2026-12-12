/**
 * @jest-environment node
 *
 * Wave 4: routing honours the model's working angle, placed run tags keep the
 * model's default tag style through moves and edits, and `hideDrafting` takes
 * granular toggles next to the classic drafting categories.
 *
 * - A rotated working frame (a building drawn at an angle) used to be ignored:
 *   `route_run` refused legs square to the building, and orthogonal L-bends and
 *   auto-route corners ran along model X/Y. With no working angle every case
 *   here behaves exactly as before.
 * - A run's size tag placed without a `styleId` printed the verbose fallback
 *   even though the run's automatic inline label printed in the model's
 *   `defaultFor` style, so dragging or editing the tag "lost" the style.
 * - `hideDrafting: ["tags"]` was all-or-nothing for annotation.
 */
import {
  DEFAULT_SETTINGS,
  autoRoutePaths,
  buildViewScene,
  commandSchema,
  ductLegPlanIssue,
  executeCommand,
  legalRunAngles,
  partitionHideDrafting,
  planCommit,
  planHeadingOk,
  planOrthogonalLRoute,
  resolvedTagStyleId,
  snapRouteWaypoint,
  tagFieldValue,
  tagInheritsDefaultStyle,
  tagLines,
  withUpgradePolicy,
  workingAngleOf,
  type Command,
  type ModelState,
  type RunSize,
  type TagSpec,
} from "../src";

const FT = 304.8;
const IN = 25.4;
const NOW = () => "2026-12-11T12:00:00.000Z";

let seq = 0;
function commit(model: ModelState, command: Command): ModelState {
  seq += 1;
  const res = withUpgradePolicy(
    () => true,
    () =>
      planCommit(
        model,
        [],
        { idempotencyKey: `w4-${seq}`, baseRevision: model.revision, actor: { id: "tester", name: "Tester", kind: "human" }, command, clientSessionId: "test" },
        NOW,
        [],
      ),
  );
  if (!res.ok) throw new Error(`${command.type} refused: ${res.error.message}`);
  return res.model;
}

function refusal(model: ModelState, command: Record<string, unknown> & { type: string }): string {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  return res.ok ? "" : res.error.message;
}

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const res = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!res.ok) throw new Error(`${command.type} failed: ${res.error.message}`);
  return { ...res.model, revision: (model.revision + 1) as ModelState["revision"] };
}

const pipe = (inches: number, material: Extract<RunSize, { shape: "pipe" }>["material"]): RunSize => ({ shape: "pipe", nominalMm: inches * IN, material });
const CW = { id: "sys-cw", kind: "domestic_cold_water" as const, name: "Cold Water" };

function emptyModel(): ModelState {
  let m: ModelState = { modelId: "w4", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = commit(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  return m;
}

/** A 3-4-5 frame: the building's long wall runs from (0,0) to (4000,3000), about 36.87° off model X. */
const FRAME_DEG = (Math.atan2(3, 4) * 180) / Math.PI;

describe("routing on a rotated working angle", () => {
  it("accepts plan headings square to (or 45° off) the working frame and keeps model-axis headings legal", () => {
    const along = { x: 4000, y: 3000, z: 0 };
    const across = { x: -3000, y: 4000, z: 0 };
    const offAxis = { x: 1000, y: 100, z: 0 };
    // No working angle: unchanged (a 36.87° pipe leg is refused, model X is fine).
    expect(planHeadingOk("pipe", along)).toBe(false);
    expect(ductLegPlanIssue(0, along, true)).toMatch(/east-west, north-south or at 45°|multiple of/);
    expect(planHeadingOk("pipe", { x: 1000, y: 0, z: 0 })).toBe(true);
    // With the frame: along and across the building are legal, an arbitrary heading is not.
    expect(planHeadingOk("pipe", along, undefined, FRAME_DEG)).toBe(true);
    expect(planHeadingOk("pipe", across, undefined, FRAME_DEG)).toBe(true);
    expect(planHeadingOk("pipe", offAxis, undefined, FRAME_DEG)).toBe(false);
    expect(ductLegPlanIssue(0, along, true, undefined, FRAME_DEG)).toBeNull();
    expect(ductLegPlanIssue(0, offAxis, true, undefined, FRAME_DEG)).toMatch(/working angle/);
    // Existing model-axis runs stay legal after a working angle is set.
    expect(planHeadingOk("pipe", { x: 0, y: 1000, z: 0 }, undefined, FRAME_DEG)).toBe(true);
  });

  it("route_run follows set_working_angle: a rotated L is refused on a model-aligned building and accepted once the angle is set", () => {
    const base = emptyModel();
    const rotatedL = {
      type: "route_run",
      idPrefix: "rot",
      levelId: "L1",
      domain: "pipe",
      size: pipe(1, "copper"),
      elevationMm: 9 * FT,
      system: CW,
      points: [
        { x: 0, y: 0 },
        { x: 8000, y: 6000 },
        { x: 2000, y: 14000 },
      ],
    } as const;
    expect(refusal(base, rotatedL)).toMatch(/Leg 1 runs at/);
    const angled = commit(base, { type: "set_working_angle", from: { x: 0, y: 0 }, to: { x: 4000, y: 3000 } } as Command);
    expect(workingAngleOf(angled)).toBeCloseTo(FRAME_DEG, 4);
    const routed = commit(angled, rotatedL as unknown as Command);
    const segs = Object.values(routed.elements).filter((e) => e.kind === "run_segment" && e.id.startsWith("rot"));
    expect(segs.length).toBe(2);
    expect(Object.values(routed.elements).some((e) => e.kind === "run_fitting" && e.id.startsWith("rot"))).toBe(true);
  });

  it("orthogonal L-bends and auto-route corners run along the working axes; frame 0 is model X/Y exactly", () => {
    const from = { x: 0, y: 0 };
    const to = { x: 1000, y: 7000 };
    const worldL = planOrthogonalLRoute({ from, to, gridMm: 0 });
    expect(worldL).not.toBeNull();
    const cornerW = worldL![0]!;
    expect(cornerW.x === 0 || cornerW.y === 0).toBe(true);
    const rotL = planOrthogonalLRoute({ from, to, gridMm: 0, workFrameDeg: FRAME_DEG });
    expect(rotL).not.toBeNull();
    const c = rotL![0]!;
    // First leg lies along (4,3) or (-3,4): cross product with one of them is ~0.
    const alongU = Math.abs(c.x * 3 - c.y * 4) < 2;
    const alongV = Math.abs(c.x * 4 + c.y * 3) < 2;
    expect(alongU || alongV).toBe(true);

    const a = { at: { x: 0, y: 0, z: 0 }, out: { x: 0.8, y: 0.6, z: 0 } };
    const b = { at: { x: 5000, y: 9000, z: 0 }, out: { x: 0.6, y: -0.8, z: 0 } };
    const zero = autoRoutePaths(a, b, 300);
    const zeroAgain = autoRoutePaths(a, b, 300, 0);
    expect(zeroAgain).toEqual(zero);
    const rotated = autoRoutePaths(a, b, 300, FRAME_DEG);
    const twoLeg = rotated[1]!;
    const [p, k] = [twoLeg[0]!, twoLeg[1]!];
    const d = { x: k.x - p.x, y: k.y - p.y };
    expect(Math.abs(d.x * 3 - d.y * 4) < 1 || Math.abs(d.x * 4 + d.y * 3) < 1).toBe(true);
  });

  it("legalRunAngles folds the working angle into headings once; snapRouteWaypoint never rotates twice", () => {
    const plain = legalRunAngles({ domain: "pipe" });
    expect(plain.workFrameDeg).toBeUndefined();
    const framed = legalRunAngles({ domain: "pipe", workFrameDeg: FRAME_DEG });
    expect(framed.workFrameDeg).toBeCloseTo(FRAME_DEG, 4);
    expect(framed.headingsDeg.some((h) => Math.abs(h - FRAME_DEG) < 1e-3)).toBe(true);
    // Unchanged for frame 0 / absent.
    expect(legalRunAngles({ domain: "pipe", workFrameDeg: 0 })).toEqual(plain);

    const raw = { x: 4100, y: 2950 };
    const once = snapRouteWaypoint({ from: { x: 0, y: 0 }, raw, legal: framed, mode: "90", gridMm: 0 });
    const again = snapRouteWaypoint({ from: { x: 0, y: 0 }, raw, legal: framed, mode: "90", gridMm: 0, workFrameDeg: FRAME_DEG });
    const honoured = snapRouteWaypoint({ from: { x: 0, y: 0 }, raw, legal: plain, mode: "90", gridMm: 0, workFrameDeg: FRAME_DEG, honorWorkFrame: true });
    for (const r of [once, again, honoured]) expect(r.headingDeg).toBeCloseTo(FRAME_DEG, 3);
    // Default (no honorWorkFrame, model-axis legal): pipe snaps stay on model axes as before.
    const legacy = snapRouteWaypoint({ from: { x: 0, y: 0 }, raw, legal: plain, mode: "90", gridMm: 0, workFrameDeg: FRAME_DEG });
    expect(legacy.headingDeg % 90).toBeCloseTo(0, 6);
  });
});

function taggedModel(): { m: ModelState; segId: string } {
  let m = emptyModel();
  m = commit(m, { type: "route_run", idPrefix: "cw", levelId: "L1", domain: "pipe", size: pipe(2, "copper"), elevationMm: 8 * FT, system: CW, points: [{ x: 2 * FT, y: 12 * FT }, { x: 26 * FT, y: 12 * FT }] });
  m = commit(m, { type: "create_view", viewId: "v-plan", name: "Level 1 Plan", viewType: "floor_plan", props: { level: "Level 1", scale: 48 }, crop: { min: { x: -4 * FT, y: -4 * FT }, max: { x: 34 * FT, y: 22 * FT } } });
  const segId = Object.keys(m.elements).find((id) => id.startsWith("cw") && m.elements[id]?.kind === "run_segment")!;
  m = commit(m, { type: "add_drawing_item", itemId: "tag-cw", ownerId: "v-plan", shape: "tag", points: [{ x: 14 * FT, y: 14 * FT }], tag: { elementId: segId, template: "pipe_size", leader: false } });
  return { m, segId };
}

describe("placed run tags keep the model's default tag style", () => {
  it("prints the verbose size with no default style and the default style once one is saved, through moves and tag edits", () => {
    const { m: base, segId } = taggedModel();
    const spec = (mm: ModelState) => (mm.elements["tag-cw"] as { tag: TagSpec }).tag;
    expect(tagLines(base, spec(base))).toEqual(['2" copper']);
    expect(resolvedTagStyleId(base, spec(base))).toBeNull();

    const styled = run(base, { type: "create_tag_style", styleId: "tst-run-short", name: "Short run", lines: ["{pipe.size} {pipe.material_code}"], appliesTo: ["pipe"], defaultFor: ["pipe"] });
    expect(tagInheritsDefaultStyle(styled, spec(styled))).toBe(true);
    expect(resolvedTagStyleId(styled, spec(styled))).toBe("tst-run-short");
    expect(tagLines(styled, spec(styled))).toEqual(['2" C']);

    // Move the tag: style still applies.
    const moved = commit(styled, { type: "update_drawing_item", itemId: "tag-cw", points: [{ x: 18 * FT, y: 16 * FT }] });
    expect(tagLines(moved, spec(moved))).toEqual(['2" C']);
    // Edit the tag (as the editor's inspector does, a full spec without a styleId): still the default style.
    const edited = commit(moved, { type: "update_drawing_item", itemId: "tag-cw", tag: { elementId: segId, template: "pipe_size", leader: true, elbow: "auto" } });
    expect(tagLines(edited, spec(edited))).toEqual(['2" C']);
    // The plan prints the placed tag in the style too (and the auto label is suppressed for a tagged run).
    const texts = buildViewScene(edited, "v-plan").scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    expect(texts).toContain('2" C');
    expect(texts).not.toContain('2" copper');
  });

  it("explicit styles, field lists and other templates are never overridden", () => {
    const { m: base, segId } = taggedModel();
    const styled = run(base, { type: "create_tag_style", styleId: "tst-run-short", name: "Short run", lines: ["{pipe.size} {pipe.material_code}"], appliesTo: ["pipe"], defaultFor: ["pipe"] });
    const fields: TagSpec = { elementId: segId, template: "fields", fields: ["pipe.size"], leader: false };
    expect(tagInheritsDefaultStyle(styled, fields)).toBe(false);
    expect(tagLines(styled, fields)).toEqual(['2"']);
    const mark: TagSpec = { elementId: segId, template: "mark", leader: false };
    expect(tagInheritsDefaultStyle(styled, mark)).toBe(false);
    const own = run(styled, { type: "create_tag_style", styleId: "tst-own", name: "Own", lines: ["{pipe.material}"], appliesTo: ["pipe"] });
    expect(resolvedTagStyleId(own, { elementId: segId, template: "pipe_size", leader: false, styleId: "tst-own" })).toBe("tst-own");
  });

  it("exposes material and material_code on fitting tags", () => {
    const { m } = taggedModel();
    let withElbow = commit(m, { type: "route_run", idPrefix: "el", levelId: "L1", domain: "pipe", size: pipe(1, "pex"), elevationMm: 9 * FT, system: CW, points: [{ x: 0, y: 0 }, { x: 6 * FT, y: 0 }, { x: 6 * FT, y: 6 * FT }] });
    const fit = Object.values(withElbow.elements).find((e) => e.kind === "run_fitting" && e.id.startsWith("el"));
    expect(fit).toBeDefined();
    expect(tagFieldValue(withElbow, fit!, "material_code")).toBe("PEX");
    expect(tagFieldValue(withElbow, fit!, "material")).toBeTruthy();
    withElbow = { ...withElbow };
  });
});

describe("granular hideDrafting toggles", () => {
  it("partitions classic drafting categories, granular toggles and canonical view categories", () => {
    expect(partitionHideDrafting(["tags", "pipe_labels", "room_labels", "run_insulation", "explicit_tags", "tags"])).toEqual({
      drafting: ["tags"],
      granular: ["run_labels", "space_labels", "run_insulation", "explicit_tags"],
      categories: ["run_labels", "space_labels", "insulation", "explicit_tags"],
    });
    expect(partitionHideDrafting([])).toEqual({ drafting: [], granular: [], categories: [] });
  });

  it("hides auto run labels or placed tags via canonical hiddenCategories; preserves unrelated hidden categories", () => {
    const { m: base, segId } = taggedModel();
    // A second, untagged run keeps an automatic inline label.
    let m = commit(base, { type: "route_run", idPrefix: "hw", levelId: "L1", domain: "pipe", size: pipe(3, "cast_iron"), elevationMm: 8 * FT, system: { id: "sys-hw", kind: "domestic_hot_water", name: "Hot Water" }, points: [{ x: 2 * FT, y: 4 * FT }, { x: 26 * FT, y: 4 * FT }] });
    const texts = (mm: ModelState) => buildViewScene(mm, "v-plan").scene.primitives.flatMap((p) => (p.kind === "text" ? [p.text] : []));
    const before = texts(m);
    expect(before).toContain('2" copper');
    expect(before).toContain('3" cast iron');
    expect(segId).toBeTruthy();

    const withDuctHidden = commit(m, { type: "set_view_properties", viewId: "v-plan", props: { hiddenCategories: ["duct"] } });
    const noAuto = commit(withDuctHidden, { type: "set_view_properties", viewId: "v-plan", props: { hideDrafting: ["pipe_labels"] } } as Command);
    expect((noAuto.elements["v-plan"] as { props: { hiddenCategories?: readonly string[] } }).props.hiddenCategories).toEqual(["duct", "run_labels"]);
    expect(texts(noAuto)).toContain('2" copper');
    expect(texts(noAuto)).not.toContain('3" cast iron');

    const noPlaced = commit(m, { type: "set_view_properties", viewId: "v-plan", props: { hideDrafting: ["explicit_tags"] } } as Command);
    expect((noPlaced.elements["v-plan"] as { props: { hiddenCategories?: readonly string[] } }).props.hiddenCategories).toEqual(["explicit_tags"]);
    expect(texts(noPlaced)).not.toContain('2" copper');
    expect(texts(noPlaced)).toContain('3" cast iron');

    const classic = commit(m, { type: "set_view_properties", viewId: "v-plan", props: { hiddenDraftingCategories: ["tags"] } });
    expect(texts(classic)).not.toContain('2" copper');
    expect(texts(classic)).not.toContain('3" cast iron');

    // hideDrafting: [] clears granular categories and hiddenDraftingCategories while preserving non-granular hiddenCategories ("duct").
    m = commit(noAuto, { type: "set_view_properties", viewId: "v-plan", props: { hideDrafting: [] } } as Command);
    const props = (m.elements["v-plan"] as { props: { hiddenCategories?: readonly string[]; hiddenDraftingCategories?: unknown } }).props;
    expect(props.hiddenCategories).toEqual(["duct"]);
    expect(props.hiddenDraftingCategories).toBeUndefined();
  });
});
