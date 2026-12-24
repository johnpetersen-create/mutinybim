/**
 * @jest-environment node
 *
 * A ceiling's height prints upright on the paper with its slope arrow and rise
 * under it, however the plan is turned. The room kept for them follows the
 * paper too, so a part's automatic mark lands on none of them. On a plan
 * turned a quarter it was kept to one side, along the model's own axes.
 */
import { buildViewScene, paperTextWidth, planAutoPartMarks, type ModelState, type PartTypeDefinition, type Primitive } from "../src";
import { commit, FT, officeModel, rect } from "./c7c-fixtures";

const SCALE = 48;
const DEVICE: PartTypeDefinition = {
  familyName: "Device", typeName: "test", category: "air_terminal", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 0], size: [100, 100, 100] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }],
  tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
};
const MID = { x: 20 * FT, y: 20 * FT };

type Box = { readonly x0: number; readonly x1: number; readonly y0: number; readonly y1: number };
const overlap = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
/** The ink of a line of text: paper y runs down and the text stands on its baseline. */
const ink = (p: Extract<Primitive, { kind: "text" }>): Box => {
  const half = paperTextWidth(p.text, p.size) / 2;
  return { x0: p.at.x - half, x1: p.at.x + half, y0: p.at.y - p.size * 0.72, y1: p.at.y };
};

/** One sloped ceiling on a plan turned by `turnDeg`, and a tag on it when `tagged`. */
function plan(turnDeg: number, directionDeg: number, tagged: boolean): ModelState {
  let m = commit(officeModel(), { type: "create_ceiling", ceilings: [{ ceilingId: "sl", levelId: "lvl-1", outline: rect(5 * FT, 5 * FT, 35 * FT, 35 * FT), heightMm: 9 * FT, slope: { directionDeg, pitch: 0.125 } }] });
  m = commit(m, { type: "save_part_types", label: "Device", types: [{ typeId: "t", definition: DEVICE }] });
  if (turnDeg !== 0) m = commit(m, { type: "set_true_north", angleDeg: turnDeg });
  m = commit(m, { type: "create_view", viewId: "rcp", name: "RCP", viewType: "ceiling_plan", props: { level: "Level 1", scale: SCALE, orientation: "true_north" }, crop: { min: { x: 0, y: 0 }, max: { x: 40 * FT, y: 40 * FT } } });
  return tagged ? commit(m, { type: "add_drawing_item", itemId: "tag", ownerId: "rcp", shape: "tag", points: [{ x: 9 * FT, y: 9 * FT }], tag: { elementId: "sl", template: "mark", leader: false } }) : m;
}

/** What the mark of a device `dx`, `dy` paper mm from the ceiling's middle lands on. */
function landsOn(base: ModelState, dx: number, dy: number): string[] {
  const m = commit(base, { type: "place_part", partId: "d", typeId: "t", levelId: "lvl-1", position: { x: MID.x + dx * SCALE, y: MID.y + dy * SCALE }, offsetMm: 2700, mark: "7" });
  const prims = buildViewScene(m, "rcp").scene.primitives;
  const words = prims.flatMap((p) => (p.kind === "text" ? [p] : []));
  const mark = words.find((p) => p.text === "7");
  if (!mark) return [];
  const rise = words.find((p) => /IN 12$/.test(p.text));
  if (!rise) throw new Error("Missing the rise");
  const height = words.find((p) => / TO /.test(p.text));
  const arrow = prims.find((p) => p.kind === "line" && Math.abs(Math.hypot(p.a.x - p.b.x, p.a.y - p.b.y) - 12) < 0.01 && Math.abs((p.a.x + p.b.x) / 2 - rise.at.x) < 0.01);
  if (arrow?.kind !== "line") throw new Error("Missing the arrow");
  const shaft: Box = { x0: Math.min(arrow.a.x, arrow.b.x), x1: Math.max(arrow.a.x, arrow.b.x), y0: Math.min(arrow.a.y, arrow.b.y), y1: Math.max(arrow.a.y, arrow.b.y) };
  const at = `${dx},${dy}`;
  return [
    ...(overlap(ink(mark), ink(rise)) ? [`rise from ${at}`] : []),
    ...(overlap(ink(mark), shaft) ? [`arrow from ${at}`] : []),
    ...(height && Math.abs(height.at.x - rise.at.x) < 0.01 && overlap(ink(mark), ink(height)) ? [`height from ${at}`] : []),
  ];
}

const AROUND = [-24, -18, -12, -6, 0, 6, 12, 18, 24];

describe.each([0, 90, 180, 270])("a ceiling plan turned %i degrees", (turnDeg) => {
  it.each([[0, false], [90, false], [0, true], [90, true]])("keeps part marks off the words and arrow of a slope toward %i (tagged: %s)", (directionDeg, tagged) => {
    const base = plan(turnDeg, directionDeg, tagged);
    expect(AROUND.flatMap((dx) => AROUND.flatMap((dy) => landsOn(base, dx, dy)))).toEqual([]);
  });

  it("offers the height for picking where it prints", () => {
    const m = plan(turnDeg, 0, false);
    const { scene, frame } = buildViewScene(m, "rcp");
    const printed = scene.primitives.find((p) => p.kind === "text" && / TO /.test(p.text));
    const view = m.elements["rcp" as keyof typeof m.elements];
    if (printed?.kind !== "text" || view?.kind !== "view") throw new Error("Missing the height");
    const hit = planAutoPartMarks(m, view, frame).find((h) => h.partId === "sl");
    expect(hit?.text).toBe(printed.text);
    const box = ink(printed);
    expect(hit?.box.min.x).toBeLessThanOrEqual(box.x0);
    expect(hit?.box.max.x).toBeGreaterThanOrEqual(box.x1);
    expect(hit?.box.min.y).toBeLessThanOrEqual(box.y0);
    expect(hit?.box.max.y).toBeGreaterThanOrEqual(box.y1);
  });
});
