/**
 * @jest-environment node
 *
 * Round 7 lane C: a ceiling plan draws the ceilings on its level: outline,
 * openings, its height, a cloud dashed with its role, and a sloped plane's
 * lowest and highest height with an arrow and its rise. A floor plan of the same level draws
 * none of it (its cut is below the ceiling).
 *
 * Fails on the old code: the plan drawing had no `ceiling` case, so a
 * ceiling plan showed nothing of a typed ceiling.
 */
import { asElementId, buildViewPickIndex, buildViewScene, pickAt, pickInBox, planAutoPartMarks, type ModelState, type Primitive } from "../src";
import { commit, FT, officeModel, OFFICE, rect } from "./c7c-fixtures";

function texts(prims: readonly Primitive[]): string[] {
  return prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));
}

function withViews(m: ModelState): ModelState {
  const crop = { min: { x: -5 * FT, y: -5 * FT }, max: { x: 45 * FT, y: 25 * FT } };
  m = commit(m, { type: "create_view", viewId: "rcp-1", name: "Level 1 RCP", viewType: "ceiling_plan", props: { level: "Level 1" }, crop });
  return commit(m, { type: "create_view", viewId: "fp-1", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1" }, crop });
}

describe("c7c ceiling plans draw ceilings", () => {
  const m = withViews(
    commit(officeModel(), {
      type: "create_ceiling",
      ceilings: [
        { ceilingId: "c1", levelId: "lvl-1", spaceId: "s101", outline: OFFICE, heightMm: 9 * FT, holes: [rect(1 * FT, 1 * FT, 3 * FT, 3 * FT)] },
        { ceilingId: "cl", levelId: "lvl-1", outline: rect(25 * FT, 0, 35 * FT, 10 * FT), form: "cloud", heightMm: 10 * FT },
        { ceilingId: "sl", levelId: "lvl-1", outline: rect(25 * FT, 12 * FT, 41 * FT, 20 * FT), heightMm: 8 * FT, reference: { x: 25 * FT, y: 12 * FT }, slope: { directionDeg: 0, pitch: 0.25 } },
      ],
    }),
  );

  it("draws each ceiling's height, role and slope in the ceiling plan", () => {
    const { scene } = buildViewScene(m, "rcp-1");
    const words = texts(scene.primitives);
    expect(words).toContain("9'-0\"");
    expect(words).toContain("CLOUD 10'-0\"");
    expect(words).toContain("UP 3 IN 12");
    // 16 ft of run at 3 in 12 from 8 ft: one height would be true along one line only.
    expect(words).toContain("8'-0\" TO 12'-0\"");
    expect(words).not.toContain("10'-0\"");
    const dashed = scene.primitives.filter((p) => p.kind === "line" && p.dash !== undefined);
    expect(dashed.length).toBeGreaterThanOrEqual(4);
  });

  it("prints a slope in degrees in a metric model, and a slight one in percent", () => {
    const metric = commit(m, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
    expect(texts(buildViewScene(metric, "rcp-1").scene.primitives)).toContain("UP 14°");
    const slight = commit(metric, { type: "edit_ceiling", ceilingId: "sl", slope: { directionDeg: 0, pitch: -0.02 } });
    expect(texts(buildViewScene(slight, "rcp-1").scene.primitives)).toContain("DOWN 2%");
  });

  it("uses the same dashed outline and label for an open role or form, ignoring a retained grid", () => {
    const sceneFor = (mode: "form" | "role") => {
      const open = commit(m, { type: "edit_ceiling", ceilingId: "c1", [mode]: "open_to_structure", grid: { spacingXMm: 609.6, spacingYMm: 609.6 } });
      const { scene, frame } = buildViewScene(open, "rcp-1");
      const view = open.elements[asElementId("rcp-1")];
      if (view?.kind !== "view") throw new Error("Missing the ceiling plan");
      expect(planAutoPartMarks(open, view, frame).find((h) => h.partId === "c1")?.text).toBe("OPEN TO STRUCTURE");
      expect(texts(scene.primitives)).toContain("OPEN TO STRUCTURE");
      return scene.primitives;
    };
    expect(sceneFor("role")).toEqual(sceneFor("form"));
  });

  it("prints and picks the height in the model's units", () => {
    const metric = commit(m, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
    const { scene, frame } = buildViewScene(metric, "rcp-1");
    const words = texts(scene.primitives).map((w) => w.replace(/\s/gu, " "));
    for (const label of ["2 743 mm", "CLOUD 3 048 mm", "2 438 mm TO 3 658 mm"]) expect(words).toContain(label);
    expect(words.filter((w) => /\d'-\d/.test(w))).toEqual([]);
    const view = metric.elements[asElementId("rcp-1")];
    if (view?.kind !== "view") throw new Error("Missing the ceiling plan");
    expect(planAutoPartMarks(metric, view, frame).find((h) => h.partId === "cl")?.text.replace(/\s/gu, " ")).toBe("CLOUD 3 048 mm");
  });

  it("a tag says what the plan says, wherever it sits", () => {
    const spots = [[26, 13], [33, 16], [40, 19]] as const;
    const tagged = spots.reduce((s, [x, y], i) => commit(s, { type: "add_drawing_item", itemId: `t${i}`, ownerId: "rcp-1", shape: "tag", points: [{ x: x * FT, y: y * FT }], tag: { elementId: "sl", template: "mark", leader: false } }), m);
    const words = texts(buildViewScene(tagged, "rcp-1").scene.primitives);
    // Three tags, and the plan leaves its own words out for them.
    expect(words.filter((w) => w === "8'-0\" TO 12'-0\"")).toHaveLength(3);
    expect(words.filter((w) => /^10'-/.test(w))).toEqual([]);
  });

  it("prints a height that is off the inch as closely in the plan as in a tag", () => {
    const off = commit(m, { type: "edit_ceiling", ceilingId: "c1", heightMm: 2700 });
    const tagged = commit(off, { type: "add_drawing_item", itemId: "t", ownerId: "rcp-1", shape: "tag", points: [{ x: 15 * FT, y: 2 * FT }], tag: { elementId: "c1", template: "mark", leader: false } });
    expect(texts(buildViewScene(off, "rcp-1").scene.primitives)).toContain("8'-10 5/16\"");
    expect(texts(buildViewScene(tagged, "rcp-1").scene.primitives)).toContain("8'-10 5/16\"");
  });

  it.each([0, 45, 90, 180, 270])("keeps the height, the slope arrow and the rise apart on a slope toward %i degrees", (directionDeg) => {
    const sloped = commit(m, { type: "edit_ceiling", ceilingId: "sl", slope: { directionDeg, pitch: 0.125 } });
    const { scene } = buildViewScene(sloped, "rcp-1");
    const height = scene.primitives.find((p) => p.kind === "text" && / TO /.test(p.text));
    const rise = scene.primitives.find((p) => p.kind === "text" && /IN 12$/.test(p.text));
    if (height?.kind !== "text" || rise?.kind !== "text") throw new Error("Missing the words");
    const arrow = scene.primitives.filter((p) => p.kind === "line" && Math.abs(Math.hypot(p.a.x - p.b.x, p.a.y - p.b.y) - 12) < 0.01 && Math.abs((p.a.x + p.b.x) / 2 - height.at.x) < 1);
    expect(arrow).toHaveLength(1);
    const ys = arrow.flatMap((p) => (p.kind === "line" ? [p.a.y, p.b.y] : []));
    // Paper y runs down: the height, then the arrow, then the rise under it.
    expect(Math.min(...ys)).toBeGreaterThan(height.at.y);
    expect(rise.at.y - rise.size).toBeGreaterThan(Math.max(...ys));
  });

  it("a floor plan of the same level draws none of it", () => {
    const { scene } = buildViewScene(m, "fp-1");
    const words = texts(scene.primitives);
    expect(words).not.toContain("9'-0\"");
    expect(words).not.toContain("CLOUD 10'-0\"");
  });
});

describe("hosted ceiling sections", () => {
  const model = commit(officeModel(), {
    type: "create_ceiling",
    ceilings: [{ ceilingId: "cloud", levelId: "lvl-1", spaceId: "s101", outline: rect(1000, 1000, 5000, 4000), form: "cloud", heightMm: 2600 }],
  });
  function section(y: number, viewType = "section") {
    const m = commit(model, {
      type: "create_view", viewId: "cut", name: "Cut", viewType,
      props: { section: { start: { x: -1000, y }, end: { x: 7000, y }, direction: 1, depthMm: 5000 } },
      crop: { min: { x: 0, y: 0 }, max: { x: 8000, y: 5000 } },
    });
    const view = m.elements[asElementId("cut")];
    if (view?.kind !== "view") throw new Error("Missing section");
    return buildViewPickIndex(m, view);
  }

  it("picks only the drawn span at its elevation and honors crossing and window selections", () => {
    const index = section(3000);
    for (const x of [2000, 4000, 6000]) expect(pickAt(index, { x, y: 2600 }, 0)).toContain("cloud");
    expect(pickAt(index, { x: 6001, y: 2600 }, 0)).not.toContain("cloud");
    expect(pickAt(index, { x: 4000, y: 2610 }, 9)).not.toContain("cloud");
    expect(pickAt(index, { x: 4000, y: 2610 }, 10)).toContain("cloud");
    const a = { x: 3500, y: 2500 };
    const b = { x: 4500, y: 2700 };
    expect(pickInBox(index, a, b, "crossing")).toContain("cloud");
    expect(pickInBox(index, a, b, "window")).not.toContain("cloud");
    expect(pickInBox(index, { x: 2000, y: 2500 }, { x: 6000, y: 2700 }, "window")).toContain("cloud");
    for (const other of [section(1000), section(500), section(3000, "elevation")]) expect(other.footprints.has("cloud")).toBe(false);
  });

  it("preserves gaps between separate cuts and drops cuts when the host disappears", () => {
    const index = section(3000);
    const cloud = index.model.elements[asElementId("cloud")];
    if (cloud?.kind !== "ceiling") throw new Error("Missing cloud");
    const outline = [{ x: 1000, y: 4000 }, { x: 3000, y: 1000 }, { x: 5000, y: 4000 }, { x: 3000, y: 2000 }];
    const elements = { ...index.model.elements, [cloud.id]: { ...cloud, outline } };
    const split = buildViewPickIndex({ ...index.model, elements }, index.view, index, [cloud.id]);
    for (const x of [2800, 5200]) expect(pickAt(split, { x, y: 2600 }, 0)).toContain("cloud");
    expect(pickAt(split, { x: 4000, y: 2600 }, 0)).not.toContain("cloud");
    expect(pickInBox(split, { x: 3500, y: 2500 }, { x: 4500, y: 2700 }, "crossing")).not.toContain("cloud");
    const orphan = { ...elements };
    delete orphan[asElementId("s101")];
    const updated = buildViewPickIndex({ ...index.model, elements: orphan }, index.view, split, ["s101"]);
    expect(updated.footprints.has("cloud")).toBe(false);
  });
});
