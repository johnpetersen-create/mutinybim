/**
 * @jest-environment node
 *
 * annotation-lost-anchor: a note, tag or dimension on a locked 3D view is
 * tied to the model. When its element is hidden in the view or deleted, the
 * print leaves it off, and the check says so instead of leaving a silent gap.
 * On a plan or a section a dimension that lost its element still prints, at
 * the place it last had, so the check says it can be wrong. A tag in a section
 * whose element is outside the view prints without its leader, and the check
 * says that too.
 */
import { type ModelState, type View3dCamera } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { commit, FT } from "../../bim-kernel/__tests__/c7c-fixtures";
import { config, engineFor } from "./fixtures";

const SW: View3dCamera = { eye: { x: -40 * FT, y: -60 * FT, z: 69 * FT }, target: { x: 20 * FT, y: 0, z: 9 * FT }, up: { x: 0, y: 0, z: 1 }, fovDeg: 45, orthoHeightMm: 30000 };
const BOX = { center: { x: 20 * FT, y: 0, z: 7 * FT }, halfSize: { x: 25 * FT, y: 8 * FT, z: 7 * FT }, rotationDeg: 0 };
const TRUNK = "seg-trunk";

const lost = (m: ModelState): string[] =>
  engineFor(m)
    .check({ config: config({ ruleset: "documents" }) })
    .filter((f) => f.rule === "annotation-lost-anchor")
    .map((f) => f.message);

/** The demo trunk in a locked isometric, with a note on a leader and a dimension along its length. */
function annotated(): ModelState {
  let m = createDemoModel();
  m = commit(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  m = commit(m, { type: "create_3d_view", viewId: "v-3d", name: "Trunk detail", camera: SW, cropBox: BOX, projection: "orthographic" });
  m = commit(m, { type: "set_view_properties", viewId: "v-3d", props: { locked: true } });
  m = commit(m, {
    type: "create_text_note",
    itemId: "n-1",
    ownerId: "v-3d",
    at: { x: -4000, y: 3500 },
    width: 40,
    paragraphs: [{ runs: [{ text: "SEAL ALL JOINTS" }] }],
    leaders: [{ to: { x: 0, y: 0 }, anchor: { elementId: TRUNK, point: { x: 0.25, y: 0.5, z: 1 } } }],
  });
  return commit(m, {
    type: "add_drawing_item",
    itemId: "d-1",
    ownerId: "v-3d",
    shape: "dimension",
    points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
    dim: { kind: "aligned", offsetMm: -10, anchors3d: [{ elementId: TRUNK, point: { x: 0, y: 0.5, z: 0.5 } }, { elementId: TRUNK, point: { x: 1, y: 0.5, z: 0.5 } }] },
  });
}

describe("annotation-lost-anchor", () => {
  it("near miss: annotation whose element the view draws raises nothing", () => {
    expect(lost(annotated())).toEqual([]);
  });

  it("fires once for each note and dimension whose element the view hides, and names the element", () => {
    const m = commit(annotated(), { type: "set_view_properties", viewId: "v-3d", props: { hiddenElementIds: [TRUNK] } });
    expect(lost(m).sort()).toEqual([
      `A dimension on 3D view Trunk detail does not print: the view does not draw ${TRUNK}, which it points at`,
      `A note on 3D view Trunk detail does not print: the view does not draw ${TRUNK}, which it points at`,
    ]);
  });

  it("fires for annotation left behind when its element is deleted", () => {
    let m = annotated();
    m = commit(m, { type: "create_elements", idPrefix: "w", kind: "wall", levelId: "lvl-1", points: [{ x: 5 * FT, y: 6 * FT }, { x: 15 * FT, y: 6 * FT }], size: { thicknessMm: 200, heightMm: 3000 } });
    const wall = Object.values(m.elements).find((el) => el.kind === "wall")?.id;
    if (!wall) throw new Error("no wall");
    m = commit(m, {
      type: "add_drawing_item",
      itemId: "d-w",
      ownerId: "v-3d",
      shape: "dimension",
      points: [{ x: 0, y: 0 }, { x: 1000, y: 0 }],
      dim: { kind: "aligned", offsetMm: 8, anchors3d: [{ elementId: wall, point: { x: 0, y: 0.5, z: 1 } }, { elementId: wall, point: { x: 1, y: 0.5, z: 1 } }] },
    });
    expect(lost(m)).toEqual([]);
    m = commit(m, { type: "delete_elements", ids: [wall], policy: "refuse" });
    expect(lost(m)).toEqual([`A dimension on 3D view Trunk detail does not print: ${wall}, which it points at, was deleted`]);
  });
});

describe("annotation-lost-anchor on a plan", () => {
  function plan(): ModelState {
    let m = commit(createDemoModel(), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "create_element", kind: "grid", elementId: "g-1", levelId: "lvl-1", label: "1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 0, y: 20 * FT } }, values: {} });
    m = commit(m, { type: "create_element", kind: "grid", elementId: "g-2", levelId: "lvl-1", label: "2", placement: { kind: "line", start: { x: 20 * FT, y: 0 }, end: { x: 20 * FT, y: 20 * FT } }, values: {} });
    m = commit(m, { type: "create_view", viewId: "v-p", name: "Grid plan", viewType: "floor_plan", crop: { min: { x: -5 * FT, y: -5 * FT }, max: { x: 25 * FT, y: 25 * FT } }, props: { level: "Level 1", scale: 96 } });
    return commit(m, { type: "add_drawing_item", itemId: "d-p", ownerId: "v-p", shape: "dimension", points: [{ x: 0, y: 0 }, { x: 20 * FT, y: 0 }], dim: { kind: "linear", direction: "horizontal", offsetMm: -10, refs: [{ elementId: "g-1", anchor: "start" }, { elementId: "g-2", anchor: "start" }] } });
  }
  /** The dimension as an older model could hold it: its second end on another point. */
  function stored(elementId: string, anchor: "edge_minx" | "center"): ModelState {
    const m = plan();
    const d = m.elements["d-p"];
    if (d?.kind !== "drawing_item" || !d.dim) throw new Error("no dimension");
    return { ...m, elements: { ...m.elements, [d.id]: { ...d, dim: { ...d.dim, refs: [{ elementId: "g-1", anchor: "start" }, { elementId, anchor }] } } } };
  }

  it("near miss: a dimension that follows both its grid lines raises nothing", () => {
    expect(lost(plan())).toEqual([]);
  });

  it("fires for a stored dimension on a point its element doesn't have", () => {
    expect(lost(stored("g-2", "edge_minx"))).toEqual([expect.stringMatching(/^A dimension on Grid plan no longer follows the model at one end, so it can be wrong: .*has no "edge_minx" to follow there$/)]);
    expect(lost(stored("lvl-1", "center"))).toEqual([expect.stringContaining('Level 1 has no "center" to follow there')]);
  });

  it("fires when an element it follows is deleted", () => {
    const m = commit(plan(), { type: "delete_elements", ids: ["g-2"], policy: "refuse" });
    expect(lost(m)).toEqual([expect.stringContaining("which it follows, was deleted")]);
  });
});

describe("annotation-lost-anchor on a section", () => {
  /** Two walls 20 ft apart, tagged in a section whose crop reaches `right`. */
  function section(right: number): ModelState {
    let m = commit(createDemoModel(), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    for (const [id, x] of [["w-a", 0], ["w-b", 20 * FT]] as const)
      m = commit(m, { type: "create_element", kind: "wall", elementId: id, levelId: "lvl-1", placement: { kind: "line", start: { x, y: 0 }, end: { x: x + 5 * FT, y: 0 } }, size: { heightMm: 10 * FT, thicknessMm: 200 } });
    m = commit(m, { type: "create_view", viewId: "v-s", name: "Section A", viewType: "section", crop: { min: { x: -5 * FT, y: 0 }, max: { x: right, y: 15 * FT } }, props: { scale: 48, section: { start: { x: 0, y: -5 * FT }, end: { x: 25 * FT, y: -5 * FT }, depthMm: 10 * FT, direction: 1 } } });
    for (const id of ["w-a", "w-b"]) m = commit(m, { type: "add_drawing_item", itemId: `t-${id}`, ownerId: "v-s", shape: "tag", points: [{ x: 8 * FT, y: 12 * FT }], tag: { elementId: id, template: "mark", leader: true } });
    return m;
  }

  it("near miss: tags whose elements the section shows raise nothing", () => {
    expect(lost(section(30 * FT))).toEqual([]);
  });

  it("fires for the tag whose element is outside the crop, and only for it", () => {
    const found = engineFor(section(12 * FT)).check({ config: config({ ruleset: "documents" }) }).filter((f) => f.rule === "annotation-lost-anchor");
    expect(found.map((f) => f.elementIds)).toEqual([["t-w-b", "v-s", "w-b"]]);
    expect(found[0]?.message).toMatch(/^A tag on Section A prints without its leader: the view shows none of .+, which it points at$/);
  });

  it("names a plan's note standing wholly outside the crop, and leaves one inside it alone", () => {
    const note = (itemId: string, x: number) => ({ type: "create_text_note" as const, itemId, ownerId: "v-crop", at: { x, y: 0 }, width: 30, paragraphs: [{ runs: [{ text: "BY OTHERS" }] }] });
    let m = commit(createDemoModel(), { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
    m = commit(m, { type: "create_view", viewId: "v-crop", name: "Cropped plan", viewType: "floor_plan", crop: { min: { x: 0, y: -5000 }, max: { x: 10_000, y: 5000 } }, props: { level: "Level 1", scale: 50 } });
    m = commit(commit(m, note("n-in", 2000)), note("n-out", 40_000));
    expect(lost(m)).toEqual(["A note on Cropped plan does not print: it stands outside the view's crop"]);
  });
});
