/**
 * @jest-environment node
 *
 * A plain opening prints one thin line in plan, jamb to jamb along the middle of its wall. The line follows the wall
 * whichever way the wall runs. (It used to run east-west in every wall, so in a north-south wall it crossed the wall.)
 */
import { buildViewScene, paperToModel } from "../src";
import { twoLevels } from "./a13a-fixtures";

const LENGTH = 4000;
const WIDTH = 1200;
const SCALE = 50;

/** The thin lines a plan prints for one opening of `WIDTH` centred in a wall that starts at the origin, in model mm from the opening's middle. */
function printed(angleDeg: number, reversed = false): { readonly along: number[]; readonly across: number[] }[] {
  const angle = (angleDeg * Math.PI) / 180;
  const u = { x: Math.cos(angle), y: Math.sin(angle) };
  const far = { x: u.x * LENGTH, y: u.y * LENGTH };
  const origin = { x: 0, y: 0 };
  const m = twoLevels("plain-opening-line");
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 150, heightMm: 3000 }, placement: { kind: "line", start: reversed ? far : origin, end: reversed ? origin : far } });
  m.ok({ type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -5000, y: -5000 }, max: { x: 5000, y: 5000 } }, props: { level: "Level 1", scale: SCALE } });
  const thinLines = () => {
    const drawn = buildViewScene(m.head, "plan");
    if (!drawn) throw new Error("no plan");
    return drawn.scene.primitives.flatMap((p) => (p.kind === "line" && p.pen === "thin" ? [{ a: paperToModel(drawn.frame, p.a), b: paperToModel(drawn.frame, p.b) }] : []));
  };
  const before = new Set(thinLines().map((l) => JSON.stringify(l)));
  m.ok({ type: "create_hosted", elementId: "o", kind: "opening", openingType: "opening", hostId: "w", s: LENGTH / 2, side: 1, size: { widthMm: WIDTH, heightMm: 1200 } });
  const mid = { x: far.x / 2, y: far.y / 2 };
  const near = (n: number) => Math.round(n) + 0;
  return thinLines().filter((l) => !before.has(JSON.stringify(l))).map((l) => {
    const ends = [l.a, l.b].map((p) => ({ x: p.x - mid.x, y: p.y - mid.y }));
    return { along: ends.map((p) => near(p.x * u.x + p.y * u.y)).sort((a, b) => a - b), across: ends.map((p) => near(p.y * u.x - p.x * u.y)) };
  });
}

const JAMB_TO_JAMB = { along: [-WIDTH / 2, WIDTH / 2], across: [0, 0] };

describe("a plain opening's line in plan", () => {
  it.each([[0], [30], [45], [90], [135], [180], [270]])("runs along a wall at %i degrees", (angle) => {
    expect(printed(angle)).toEqual([JAMB_TO_JAMB]);
  });

  it.each([[0], [30], [90]])("prints the same in a wall at %i degrees drawn end to start", (angle) => {
    expect(printed(angle, true)).toEqual([JAMB_TO_JAMB]);
  });
});
