/**
 * @jest-environment node
 *
 * Turning a plan and turning the building under it print the same page. So
 * the words of a building drawn square are what the same building, turned in
 * the model and turned back on paper, must print, each in the same place.
 */
import { DEFAULT_SETTINGS, buildViewScene, planAutoPartMarks, planPrintedText, type ModelState, type PartTypeDefinition, type Vec2, type ViewElement } from "../src";
import { commit, FT } from "./c7c-fixtures";

const IN = 25.4;
const DEVICE: PartTypeDefinition = {
  familyName: "Device", typeName: "test", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [900, 400, 600] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [900, 400] }, { kind: "text", at: [0, 0], text: "T", heightMm: 2, units: "paper" }, { kind: "text", at: [0, 200], uprightOffset: [2, 1.5], text: "GFI", heightMm: 1.5, units: "paper", anchor: "start" }],
  clearances: [{ id: "front", purpose: "service_access", name: "Service", face: "front", depth: 900, width: 1500 }],
  tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
} as unknown as PartTypeDefinition;

/** The building turned `deg` about the origin in the model, on a plan that turns it by `planDeg` on paper. */
function drawn(deg: number, planDeg: number, props: object = {}, halfFt = 22) {
  const a = (deg * Math.PI) / 180;
  const [c, s] = [Math.round(Math.cos(a)), Math.round(Math.sin(a))];
  const at = (x: number, y: number): Vec2 => ({ x: (x * c - y * s) * FT, y: (x * s + y * c) * FT });
  const box = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
  let m: ModelState = { modelId: "turn", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (command: { type: string } & Record<string, unknown>) => { m = commit(m, command); };
  run({ type: "create_level", levelId: "L", name: "Level 1", elevationMm: 0 });
  if (planDeg) run({ type: "set_true_north", angleDeg: planDeg });
  run({ type: "create_space", spaces: [
    { spaceId: "s1", number: "101", name: "Open Office", levelId: "L", outline: box(-20, -15, 5, 15), ceilingHeightMm: 9 * FT },
    { spaceId: "s2", number: "102", name: "Conference Room", levelId: "L", outline: box(5, -15, 20, 0), ceilingHeightMm: 9 * FT },
  ] });
  run({ type: "create_element", elementId: "w", levelId: "L", kind: "wall", placement: { kind: "line", start: at(5, -15), end: at(5, 15) }, size: { thicknessMm: 150, heightMm: 3000 } });
  run({ type: "save_part_types", label: "Device", types: [{ typeId: "t", definition: DEVICE }] });
  const parts: ReadonlyArray<readonly [number, number, number]> = [[-9, 1, 0], [-6, 1, 90], [-9, -4, 180], [10, -8, 0], [13, -8, 270], [12, 8, 0], [3, 6, 90]];
  parts.forEach(([x, y, r], i) => run({ type: "place_part", partId: `p${i}`, typeId: "t", levelId: "L", position: at(x, y), offsetMm: 0, rotationDeg: (r + deg) % 360, mark: `VAV-${i}1` }));
  const pipe = (id: string, inches: number, z: number, kind: string, points: Vec2[]) => run({ type: "route_run", idPrefix: id, levelId: "L", domain: "pipe", size: { shape: "pipe", nominalMm: inches * IN, material: "copper" }, elevationMm: z, system: { id: `sys-${id}`, kind, name: id }, points });
  pipe("cw", 2, 2600, "domestic_cold_water", [at(-19, -9), at(19, -9)]);
  pipe("hw", 1, 2900, "domestic_hot_water", [at(-19, -9), at(19, -9)]);
  pipe("sa", 1.5, 2700, "domestic_cold_water", [at(-15, -14), at(-15, 14)]);
  run({ type: "route_run", idPrefix: "d", levelId: "L", domain: "duct", size: { shape: "rect", width: 500, height: 300 }, elevationMm: 2600, system: { id: "sys-d", kind: "supply_air", name: "SA-1" }, points: [at(-19, 4), at(19, 4)] });
  // A riser, whose label prints up and to its right.
  run({ type: "route_run", idPrefix: "v", levelId: "L", domain: "pipe", size: { shape: "pipe", nominalMm: 2 * IN, material: "copper" }, elevationMm: 0, system: { id: "sys-v", kind: "domestic_cold_water", name: "v" }, points: [{ ...at(-3, 11), elevationMm: 0 }, { ...at(-3, 11), elevationMm: 3000 }] });
  run({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -halfFt * FT, y: -halfFt * FT }, max: { x: halfFt * FT, y: halfFt * FT } }, props: { level: "Level 1", scale: 64, orientation: "true_north", offsetStackedRuns: false, ...props } });
  run({ type: "add_drawing_item", itemId: "tag", ownerId: "plan", shape: "tag", points: [at(3, 8)], tag: { elementId: "p6", template: "mark", leader: false } });
  // A room as older models keep them, beside the spaces.
  const room = { ...m.elements["w" as keyof typeof m.elements], id: "r1", kind: "room", name: "Store", number: "103", outline: box(6, 2, 19, 14), areaSqM: 0 };
  // Two flex ducts, one across the page and one up it.
  const flex = (id: string, from: Vec2, to: Vec2) => {
    const [start, end] = [from, to].map((q) => ({ ...q, z: 2600 }));
    return { [id]: { ...m.elements["d-s1" as keyof typeof m.elements], id, start, end, links: {}, branches: [], size: { shape: "round", diameter: 200 }, flex: { path: [start, end] } } };
  };
  m = { ...m, elements: { ...m.elements, r1: room, ...flex("fx", at(-18, 9), at(-12, 9)), ...flex("fy", at(-7, 6), at(-7, 13)) } } as unknown as ModelState;
  const { scene, frame } = buildViewScene(m, "plan");
  const view = m.elements["plan" as keyof typeof m.elements] as ViewElement;
  const word = (w: Word): Word => ({ text: w.text, at: { x: w.at.x, y: w.at.y } });
  return {
    words: scene.primitives.flatMap((p) => (p.kind === "text" ? [word(p)] : [])),
    hits: planAutoPartMarks(m, view, frame).map(word),
    printed: planPrintedText(m, view).map((t) => t.text).sort(),
  };
}

type Word = { readonly text: string; readonly at: Vec2 };
const spot = (w: Word) => `${w.text} at ${w.at.x.toFixed(2)}, ${w.at.y.toFixed(2)}`;
/** Words of one plan that the other doesn't print within 0.05 mm of the same place. */
function moved(a: readonly Word[], b: readonly Word[]) {
  const left = [...b];
  const missing = a.filter((w) => {
    const i = left.findIndex((v) => v.text === w.text && Math.hypot(v.at.x - w.at.x, v.at.y - w.at.y) < 0.05);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  return { missing: missing.map(spot), extra: left.map(spot) };
}
const NONE = { missing: [], extra: [] };

describe.each([90, 180, 270])("a building turned %i degrees and drawn square", (deg) => {
  const back = 360 - deg;
  it("prints every word where the building drawn square prints it", () => {
    const square = drawn(0, 0);
    expect(square.words.length).toBeGreaterThan(20);
    const turned = drawn(deg, back);
    expect(moved(square.words, turned.words)).toEqual(NONE);
    expect(moved(square.hits, turned.hits)).toEqual(NONE);
    expect(turned.printed).toEqual(square.printed);
  });

  it("leaves off the same words at a crop that cuts through them", () => {
    const square = drawn(0, 0, {}, 13);
    expect(square.words.length).toBeLessThan(drawn(0, 0).words.length);
    expect(moved(square.words, drawn(deg, back, {}, 13).words)).toEqual(NONE);
  });
});

// Stacked runs fan out by their direction in the model, so only this quarter turn keeps them on the same side.
it("prints a stacked run's callout the same on a building turned 90 degrees", () => {
  const props = { offsetStackedRuns: true, stackedRunCallout: true };
  const square = drawn(0, 0, props);
  expect(square.words.some((w) => w.text.includes("@"))).toBe(true);
  expect(moved(square.words, drawn(90, 270, props).words)).toEqual(NONE);
});
