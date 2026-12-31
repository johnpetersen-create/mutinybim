/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import {
  asElementId, asRevision, buildSheetSceneFor, DEFAULT_SETTINGS, projectIssueVariant, sceneToSvg,
  type BimElement, type IssueVariantSelection, type ModelState, type Opening, type Sheet, type ViewElement, type Viewport, type Wall, type WallCut, type WallRecess,
} from "../src";
import { lineJoinPlanGraphics } from "../src/joins/plan";

const id = asElementId;
const meta = (key: string) => ({ id: id(key), version: 1, authoredRev: {} });
const DOCS = { level: "project", zone: "documents", discipline: "general" } as const;
const GEOM = { level: "Level 1", zone: "default", discipline: "general" } as const;

const baseSheet: Sheet = {
  ...meta("src-sheet"), kind: "sheet", number: "G-101", title: "Private Sheet Title",
  props: { titleBlock: "ansi_b_mutinybim" }, viewIds: [id("src-view")], partition: DOCS,
};
const baseView = (cutHeightMm?: number): ViewElement => ({
  ...meta("src-view"), kind: "view", name: "Private View", viewType: "floor_plan", partition: DOCS,
  cropMin: { x: 0, y: 0 }, cropMax: { x: 6000, y: 4000 },
  props: { level: "Level 1", scale: 48, ...(cutHeightMm !== undefined ? { cutHeightMm } : {}) },
});
const baseViewport: Viewport = {
  ...meta("src-vp"), kind: "viewport", sheetId: id("src-sheet"), viewId: id("src-view"), partition: DOCS,
  center: { x: 170, y: 142 }, size: { x: 6000 / 48, y: 4000 / 48 }, scale: 48,
};
const baseWall = (more: Partial<Wall> = {}): Wall => ({
  ...meta("src-wall"), kind: "wall", partition: GEOM, wallType: "private-wall-type",
  start: { x: 500, y: 1500 }, end: { x: 4500, y: 1500 }, thickness: 200, height: 2800,
  values: { internal_tag: "SECRET-WALL-TAG" }, ...more,
});

function fixture(moreWall: Partial<Wall> = {}, extra: readonly BimElement[] = [], cutHeightMm?: number): ModelState {
  const elements: BimElement[] = [
    { ...meta("L1"), kind: "level", name: "Level 1", elevationMm: 0 },
    baseSheet, baseView(cutHeightMm), baseViewport, baseWall(moreWall), ...extra,
  ];
  return {
    modelId: "private-model-id", revision: asRevision(5), settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(elements.map((el) => [el.id, el])), connections: [],
  };
}

const selection: IssueVariantSelection = {
  id: "review", name: "Public review", projectLabel: "Public project", monochrome: false,
  sheets: [{ sheetId: "src-sheet", number: "G-101", title: "Public Plan", views: [{ viewportId: "src-vp", title: "Level Plan", wallIds: ["src-wall"] }], noteIds: [] }],
};

const recess = (rid: string, face: "left" | "right", fromMm: number | undefined, toMm: number | undefined, bottomMm: number, topMm: number, depthMm: number): WallRecess => ({
  id: rid, kind: "recess", face, ...(fromMm !== undefined ? { fromMm } : {}), ...(toMm !== undefined ? { toMm } : {}), bottomMm, topMm, depthMm,
});

describe("projectIssueVariant with wall recesses", () => {
  it("projects single, multiple, opposing, and end-running recesses with synthetic IDs and matching plan geometry", () => {
    const cuts = [
      { ...recess("SECRET-END-RECESS", "left", undefined, 800, 0, 2200, 60), hiddenNote: "DO-NOT-LEAK" },
      recess("SECRET-MID-LEFT", "left", 1400, 2600, 600, 2100, 100),
      recess("SECRET-MID-RIGHT", "right", 1800, 3000, 600, 2100, 80),
      recess("SECRET-TO-END", "right", 3400, undefined, 0, 2000, 50),
    ] as unknown as readonly WallCut[];
    const model = fixture({ cuts });
    const projected = projectIssueVariant(model, selection);
    const page = projected.pages[0]!;
    const walls = Object.values(page.model.elements).filter((el): el is Wall => el.kind === "wall");
    expect(walls).toHaveLength(1);
    const out = walls[0]!;
    expect(out.cuts).toEqual([
      { id: `${out.id}-recess-1`, kind: "recess", face: "left", fromMm: 0, toMm: 800, bottomMm: 0, topMm: 2200, depthMm: 60 },
      { id: `${out.id}-recess-2`, kind: "recess", face: "left", fromMm: 1400, toMm: 2600, bottomMm: 600, topMm: 2100, depthMm: 100 },
      { id: `${out.id}-recess-3`, kind: "recess", face: "right", fromMm: 1800, toMm: 3000, bottomMm: 600, topMm: 2100, depthMm: 80 },
      { id: `${out.id}-recess-4`, kind: "recess", face: "right", fromMm: 3400, toMm: 4000, bottomMm: 0, topMm: 2000, depthMm: 50 },
    ]);
    expect(JSON.stringify(projected)).not.toMatch(/SECRET-|DO-NOT-LEAK|hiddenNote|src-wall|private-wall-type|private-model-id/);

    // Verify projected plan graphics draw the exact same notched wall lines as the source wall.
    const planLines = (m: ModelState, wallId: string) => (lineJoinPlanGraphics(m.elements[wallId]!, { elements: m.elements, detail: "medium", scale: 48 } as Parameters<typeof lineJoinPlanGraphics>[1]) ?? [])
      .filter((g) => g.form === "line")
      .map((g) => [Math.round(g.a.x), Math.round(g.a.y), Math.round(g.b.x), Math.round(g.b.y)])
      .sort((a, b) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]! || a[3]! - b[3]!);
    expect(planLines(page.model, out.id)).toEqual(planLines(model, "src-wall"));
    expect(planLines(page.model, out.id)).not.toEqual(planLines(fixture(), "src-wall"));

    // Verify sheet scene SVG differs from plain wall and leaks no source identifiers.
    const plain = projectIssueVariant(fixture(), selection);
    const plainSvg = sceneToSvg(buildSheetSceneFor(plain.pages[0]!.model, plain.pages[0]!.sheetId, { projectName: "Public project" }));
    const cutSvg = sceneToSvg(buildSheetSceneFor(page.model, page.sheetId, { projectName: "Public project" }));
    expect(cutSvg).not.toBe(plainSvg);
    expect(cutSvg).not.toMatch(/SECRET-|DO-NOT-LEAK|src-wall/);
  });

  it("preserves a custom plan cut height so high recesses draw accurately", () => {
    const highRecess = recess("high-niche", "left", 1000, 2200, 1600, 2400, 100);
    const plainHigh = projectIssueVariant(fixture({}, [], 2000), selection);
    const cutHigh = projectIssueVariant(fixture({ cuts: [highRecess] }, [], 2000), selection);
    const cutDefault = projectIssueVariant(fixture({ cuts: [highRecess] }), selection);
    // At cut height 2000 mm, the 1600..2400 recess is cut and changes the rendered scene.
    expect(cutHigh.plan.sheets[0]!.appearanceDigest).not.toBe(plainHigh.plan.sheets[0]!.appearanceDigest);
    // At default 1219 mm cut height, the high recess is above the cut plane and matches plain default.
    expect(cutDefault.plan.sheets[0]!.appearanceDigest).toBe(projectIssueVariant(fixture(), selection).plan.sheets[0]!.appearanceDigest);
  });

  it("fails closed on unreadable cuts, unknown kinds, duplicate recess IDs, and invalid cut height", () => {
    const valid = recess("ok", "left", 500, 1500, 0, 2000, 80);
    expect(() => projectIssueVariant(fixture({ cuts: "corrupt" as unknown as readonly WallCut[] }), selection)).toThrow("can't be read");
    expect(() => projectIssueVariant(fixture({ cuts: [null as unknown as WallCut] }), selection)).toThrow("can't be read");
    expect(() => projectIssueVariant(fixture({ cuts: [{ id: "g", kind: "groove" }] }), selection)).toThrow("can't be read");
    expect(() => projectIssueVariant(fixture({ cuts: [valid, { id: "g", kind: "groove" }] }), selection)).toThrow("can't be read");
    expect(() => projectIssueVariant(fixture({ cuts: [{ ...valid, depthMm: Number.NaN }] }), selection)).toThrow("can't be read");
    expect(() => projectIssueVariant(fixture({ cuts: [valid, recess("ok", "right", 2000, 3000, 0, 2000, 60)] }), selection)).toThrow("can't be read");
    expect(() => projectIssueVariant(fixture({}, [], -50), selection)).toThrow(/cut height/);
  });

  it("fails closed on out-of-bounds, overlapping, thickness-violating, opening-violating, and raised-base recesses", () => {
    const valid = recess("r1", "left", 1000, 2000, 500, 2000, 100);
    // Completely outside wall
    expect(() => projectIssueVariant(fixture({ cuts: [recess("out", "left", 4500, 5000, 0, 1000, 50)] }), selection)).toThrow(/does not fit cleanly/);
    // Partially out of bounds along length or height
    expect(() => projectIssueVariant(fixture({ cuts: [recess("past-start", "left", -50, 500, 0, 1000, 50)] }), selection)).toThrow(/does not fit cleanly/);
    expect(() => projectIssueVariant(fixture({ cuts: [recess("past-end", "left", 3500, 4200, 0, 1000, 50)] }), selection)).toThrow(/does not fit cleanly/);
    expect(() => projectIssueVariant(fixture({ cuts: [recess("past-top", "left", 1000, 2000, 500, 3200, 50)] }), selection)).toThrow(/does not fit cleanly/);
    // Too shallow / zero size / too many
    expect(() => projectIssueVariant(fixture({ cuts: [recess("thin", "left", 1000, 2000, 500, 2000, 4)] }), selection)).toThrow(/does not fit cleanly/);
    expect(() => projectIssueVariant(fixture({ cuts: Array.from({ length: 65 }, (_, i) => recess(`c${i}`, "left", i * 50, i * 50 + 40, 0, 1000, 50)) }), selection)).toThrow(/does not fit cleanly/);
    // Violates wall thickness (single or back-to-back opposing)
    expect(() => projectIssueVariant(fixture({ cuts: [recess("deep", "left", 1000, 2000, 500, 2000, 196)] }), selection)).toThrow(/does not fit cleanly/);
    expect(() => projectIssueVariant(fixture({ cuts: [valid, recess("back", "right", 1500, 2500, 500, 2000, 96)] }), selection)).toThrow(/does not fit cleanly/);
    // Overlapping on the same face
    expect(() => projectIssueVariant(fixture({ cuts: [valid, recess("overlap", "left", 1500, 2500, 500, 2000, 60)] }), selection)).toThrow(/does not fit cleanly/);
    // Partially overlapping a hosted opening's jamb
    const opening: Opening = {
      ...meta("src-door"), kind: "opening", openingType: "door", hostId: id("src-wall"), mark: "D-1",
      position: { x: 2500, y: 1500 }, offset: 2000, width: 900, height: 2100, partition: GEOM,
    };
    expect(() => projectIssueVariant(fixture({ cuts: [valid] }, [opening]), selection)).toThrow(/does not fit cleanly/);
    // Raised base via placement offset on a recessed wall
    expect(() => projectIssueVariant(fixture({
      cuts: [valid],
      placement: { kind: "line", levelId: id("L1"), start: { x: 500, y: 1500 }, end: { x: 4500, y: 1500 }, startOffsetMm: 300, endOffsetMm: 300, lateral: "center", vertical: "bottom" },
    }), selection)).toThrow(/does not fit cleanly/);
    // Empty cuts array is stripped cleanly
    const emptyCuts = projectIssueVariant(fixture({ cuts: [] }), selection);
    const outWall = Object.values(emptyCuts.pages[0]!.model.elements).find((el): el is Wall => el.kind === "wall");
    expect(outWall?.cuts).toBeUndefined();
  });
});
