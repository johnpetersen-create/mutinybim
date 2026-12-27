/**
 * @jest-environment node
 *
 * A stack's callout stands in for its runs' own size labels. Where a tight
 * crop has no room for the callout, the runs must print their sizes
 * themselves: a pipe with no size on it is a gap nobody is told about.
 */
import { DEFAULT_SETTINGS, buildViewScene, planAutoPartMarks, pointInPolygon, paperToModel, type ModelState, type Vec2, type ViewElement } from "../src";
import { commit, FT, rect } from "./c7c-fixtures";

const pipe = (id: string, inches: number, elevationMm: number) => ({ type: "route_run", idPrefix: id, levelId: "L", domain: "pipe", size: { shape: "pipe", nominalMm: inches * 25.4, material: "copper" }, elevationMm, system: { id: `sys-${id}`, kind: "domestic_cold_water", name: id }, points: [{ x: -30 * FT, y: 0 }, { x: 30 * FT, y: 0 }] });

/** The sizes printed on a plan of three pipes stacked along y = 0, and the ones that can be picked. */
function sizes(turnDeg: number, crop: readonly Vec2[], { polygon = false, callout = true } = {}) {
  let m: ModelState = { modelId: "crop", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const xs = crop.map((q) => q.x);
  const ys = crop.map((q) => q.y);
  const window = { min: { x: Math.min(...xs), y: Math.min(...ys) }, max: { x: Math.max(...xs), y: Math.max(...ys) } };
  for (const command of [
    { type: "create_level", levelId: "L", name: "Level 1", elevationMm: 0 },
    ...(turnDeg ? [{ type: "set_true_north", angleDeg: turnDeg }] : []),
    pipe("a", 2, 2400), pipe("b", 3, 2600), pipe("c", 4, 2800),
    { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: window, props: { level: "Level 1", scale: 48, orientation: "true_north", showLineCodes: false, offsetStackedRuns: true, stackedRunCallout: callout, ...(polygon ? { cropPolygon: crop } : {}) } },
  ]) m = commit(m, command);
  const { scene, frame } = buildViewScene(m, "plan");
  const texts = scene.primitives.flatMap((p) => (p.kind === "text" && p.text.includes('"') ? [p.text] : []));
  const mask = scene.primitives.flatMap((p) => (p.kind === "fill" && p.grey === 1 ? [p.points.map((q) => paperToModel(frame, q))] : []));
  return {
    stacked: texts.filter((t) => t.includes("@")).length,
    own: texts.filter((t) => !t.includes("@")).map((t) => t.split('"')[0]).sort(),
    picked: planAutoPartMarks(m, m.elements["plan" as keyof typeof m.elements] as ViewElement, frame).map((h) => h.text.split('"')[0]).sort(),
    mask,
  };
}

const across = (half: number) => rect(-20 * FT, -half * 48, 20 * FT, half * 48);

it.each([[0, 5], [30, 10], [45, 12], [90, 12]])("prints the runs' own sizes where a plan turned %i degrees has no room for the callout", (turn, half) => {
  expect(sizes(turn, across(40))).toMatchObject({ stacked: 3, own: [], picked: [] });
  const tight = sizes(turn, across(half));
  expect(tight.own.length).toBeGreaterThan(0);
  // The same as on a plan with the callouts turned off.
  expect(tight).toEqual(sizes(turn, across(half), { callout: false }));
});

it("keeps the callout off a notch in the crop that cuts in between its corners", () => {
  const [open] = sizes(45, across(60), { polygon: true }).mask;
  if (!open) throw new Error("Missing the callout");
  const x = open.reduce((s, q) => s + q.x, 0) / 4;
  const y = open.reduce((s, q) => s + q.y, 0) / 4;
  // A slot 1 mm wide on paper, from the crop's edge to the middle of the callout.
  const edge = Math.sign(y) * 60 * 48;
  const crop = [{ x: -20 * FT, y: -edge }, { x: 20 * FT, y: -edge }, { x: 20 * FT, y: edge }, { x: x + 24, y: edge }, { x: x + 24, y }, { x: x - 24, y }, { x: x - 24, y: edge }, { x: -20 * FT, y: edge }];
  const { stacked, mask } = sizes(45, crop, { polygon: true });
  expect(stacked).toBe(3);
  const ring = mask[0] ?? [];
  const along = ring.flatMap((a, i) => {
    const b = ring[(i + 1) % ring.length] ?? a;
    return Array.from({ length: 100 }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / 100, y: a.y + ((b.y - a.y) * k) / 100 }));
  });
  expect(along.filter((q) => !pointInPolygon(q, crop, 1))).toEqual([]);
});
