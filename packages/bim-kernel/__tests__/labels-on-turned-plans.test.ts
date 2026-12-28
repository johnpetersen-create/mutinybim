/**
 * @jest-environment node
 *
 * A plan's own words print upright however the plan is turned, so they are
 * laid out on the page too. They were laid out along the model's axes: on a
 * plan turned a quarter a room's number printed on top of its name, and a
 * part's mark landed on words it had been kept clear of.
 */
import { buildViewScene, modelToPaper, paperTextWidth, paperToModel, type ModelState, type PartTypeDefinition, type Primitive, type Vec2 } from "../src";
import { commit, FT, officeModel, rect } from "./c7c-fixtures";

const SCALE = 48;
const DEVICE: PartTypeDefinition = {
  familyName: "Device", typeName: "test", category: "air_terminal", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 0], size: [100, 100, 100] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [100, 100] }],
  tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
};
const TURNS = [0, 30, 90, 180, 270];
/** The middle of Office 101. */
const MID = { x: 10 * FT, y: 7.5 * FT };

type Text = Extract<Primitive, { kind: "text" }>;
const texts = (m: ModelState): Text[] => buildViewScene(m, "plan").scene.primitives.flatMap((p) => (p.kind === "text" ? [p] : []));
/** The ink of a line of text: paper y runs down and the text stands on its baseline. */
const ink = (p: Text) => {
  const half = paperTextWidth(p.text, p.size) / 2;
  return { x0: p.at.x - half, x1: p.at.x + half, y0: p.at.y - p.size * 0.72, y1: p.at.y };
};
const overlap = (a: Text, b: Text) => {
  const [p, q] = [ink(a), ink(b)];
  return p.x0 < q.x1 && q.x0 < p.x1 && p.y0 < q.y1 && q.y0 < p.y1;
};

function plan(turnDeg: number, viewType: "floor_plan" | "ceiling_plan" = "floor_plan"): ModelState {
  let m = commit(officeModel(), { type: "save_part_types", label: "Device", types: [{ typeId: "t", definition: DEVICE }] });
  if (turnDeg !== 0) m = commit(m, { type: "set_true_north", angleDeg: turnDeg });
  return commit(m, { type: "create_view", viewId: "plan", name: "Plan", viewType, props: { level: "Level 1", scale: SCALE, orientation: "true_north" }, crop: { min: { x: -30 * FT, y: -30 * FT }, max: { x: 50 * FT, y: 50 * FT } } });
}
const device = (m: ModelState, x: number, y: number, mark = "DIFF-1234") =>
  commit(m, { type: "place_part", partId: "d", typeId: "t", levelId: "lvl-1", position: { x, y }, offsetMm: 900, mark });

const AROUND = [-24, -18, -12, -6, 0, 6, 12, 18, 24];

describe.each(TURNS)("a plan turned %i degrees", (turnDeg) => {
  it("prints a space's number under its name", () => {
    const words = texts(plan(turnDeg));
    const [name, number] = ["OFFICE", "101"].map((t) => words.find((w) => w.text === t));
    if (!name || !number) throw new Error("Missing the space's words");
    expect(number.at.x).toBeCloseTo(name.at.x, 6);
    expect(number.at.y - name.at.y).toBeCloseTo(name.size + 1.2, 6);
  });

  it("keeps a part's mark off a space's name and number", () => {
    const base = plan(turnDeg);
    const hits = AROUND.flatMap((dx) => AROUND.flatMap((dy) => {
      const words = texts(device(base, MID.x + dx * SCALE, MID.y + dy * SCALE));
      const mark = words.find((w) => w.text === "DIFF-1234");
      return words.filter((w) => mark && (w.text === "OFFICE" || w.text === "101") && overlap(mark, w)).map((w) => `${w.text} from ${dx},${dy}`);
    }));
    expect(hits).toEqual([]);
  });

  it("keeps a long mark off a sloped ceiling's words", () => {
    const base = commit(plan(turnDeg, "ceiling_plan"), { type: "create_ceiling", ceilings: [{ ceilingId: "sl", levelId: "lvl-1", outline: rect(22 * FT, 20 * FT, 46 * FT, 44 * FT), heightMm: 9 * FT, slope: { directionDeg: 0, pitch: 0.125 } }] });
    const hits = AROUND.flatMap((dx) => AROUND.flatMap((dy) => {
      const words = texts(device(base, 34 * FT + dx * SCALE, 32 * FT + dy * SCALE));
      const mark = words.find((w) => w.text === "DIFF-1234");
      return words.filter((w) => mark && / TO |IN 12$/.test(w.text) && overlap(mark, w)).map((w) => `${w.text} from ${dx},${dy}`);
    }));
    expect(hits).toEqual([]);
  });

  it.each(["east", "north"])("moves a part's mark off a small pipe running %s through it", (way) => {
    const at = { x: -12 * FT, y: -12 * FT };
    // The pipe's own words would push the mark aside too, so they are off.
    const base = commit(device(plan(turnDeg), at.x, at.y), { type: "set_view_properties", viewId: "plan", props: { showLineCodes: false, hiddenCategories: ["run_labels"] } });
    const markOf = (m: ModelState) => ink(texts(m).find((w) => w.text === "DIFF-1234")!);
    const first = markOf(base);
    const { frame } = buildViewScene(base, "plan");
    const mid = paperToModel(frame, { x: (first.x0 + first.x1) / 2, y: (first.y0 + first.y1) / 2 });
    const points = way === "east" ? [{ x: mid.x - 8 * FT, y: mid.y }, { x: mid.x + 8 * FT, y: mid.y }] : [{ x: mid.x, y: mid.y - 8 * FT }, { x: mid.x, y: mid.y + 8 * FT }];
    const piped = commit(base, { type: "route_run", idPrefix: "p", levelId: "lvl-1", domain: "pipe", size: { shape: "pipe", nominalMm: 50.8, material: "pex" }, elevationMm: 300, system: { id: "cw", kind: "domestic_cold_water", name: "CW" }, points });
    const mark = markOf(piped);
    const [a, b] = points.map((q) => modelToPaper(frame, q)) as [Vec2, Vec2];
    const struck = Array.from({ length: 2001 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / 2000, y: a.y + ((b.y - a.y) * i) / 2000 }))
      .filter((q) => q.x > mark.x0 && q.x < mark.x1 && q.y > mark.y0 && q.y < mark.y1);
    expect(struck).toEqual([]);
  });
});

it.each(TURNS)("moves a space's words off a symbol without covering a ceiling's height, on a ceiling plan turned %i degrees", (turnDeg) => {
  let base = commit(plan(turnDeg, "ceiling_plan"), { type: "save_part_types", label: "Light", types: [{ typeId: "light", definition: { ...DEVICE, typeName: "light", geometry: [{ kind: "box", center: [0, 0, 0], size: [600, 600, 100] }], symbol: [{ kind: "rect", center: [0, 0], size: [600, 600], fill: "mask" }] } }] });
  base = commit(base, { type: "place_part", partId: "light-1", typeId: "light", levelId: "lvl-1", position: MID, offsetMm: 2700 });
  const hits = AROUND.flatMap((dx) => AROUND.flatMap((dy) => {
    const [x, y] = [MID.x + dx * SCALE, MID.y + dy * SCALE];
    const words = texts(commit(base, { type: "create_ceiling", ceilings: [{ ceilingId: "c", levelId: "lvl-1", outline: rect(x - 2 * FT, y - 2 * FT, x + 2 * FT, y + 2 * FT), heightMm: 9 * FT }] }));
    const height = words.find((w) => w.text === "9'-0\"");
    if (!height) throw new Error("Missing the ceiling's height");
    return words.filter((w) => (w.text === "OFFICE" || w.text === "101") && overlap(height, w)).map((w) => `${w.text} from ${dx},${dy}`);
  }));
  expect(hits).toEqual([]);
});

it("prints a mark beside its part when a long wall runs by at an angle on the page", () => {
  // The wall is 8 ft from the part, but a box around it on the page covers the part and every spot beside it: the mark fell back to the middle of the symbol.
  let m = commit(plan(30), { type: "save_part_types", label: "Diffuser", types: [{ typeId: "big", definition: { ...DEVICE, typeName: "24x24", geometry: [{ kind: "box", center: [0, 0, 0], size: [610, 610, 100] }], symbol: [{ kind: "rect", center: [0, 0], size: [610, 610] }] } }] });
  m = commit(m, { type: "place_part", partId: "d", typeId: "big", levelId: "lvl-1", position: { x: 0, y: 0 }, offsetMm: 900, mark: "SD-1" });
  m = commit(m, { type: "create_element", elementId: "w", kind: "wall", levelId: "lvl-1", placement: { kind: "line", start: { x: -25 * FT, y: -8 * FT }, end: { x: 40 * FT, y: -8 * FT } } });
  const { scene, frame } = buildViewScene(m, "plan");
  const at = modelToPaper(frame, { x: 0, y: 0 });
  const mark = scene.primitives.find((p): p is Text => p.kind === "text" && p.text === "SD-1");
  if (!mark) throw new Error("Missing the mark");
  // The symbol reaches 8.7 mm above and below its middle on the page.
  const away = Math.hypot(mark.at.x - at.x, mark.at.y - at.y);
  expect(away).toBeGreaterThan(8.7);
  expect(away).toBeLessThan(16);
});
