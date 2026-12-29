/**
 * @jest-environment node
 *
 * Two walls whose ends are half a wall apart still make a corner, also when rounding puts them a hair further apart.
 */
import { lineJoinsOf, lineMeetingsOf, type Vec2 } from "../src";
import { twoLevels } from "./a13a-fixtures";

const THICK = 200, HALF = THICK / 2;
/** Wall `a` runs along x to 4000. Wall `b` starts `apart` below that end and runs up, so its start is flush with `a`'s side at 100. */
function corner(apart: number, turnDeg = 0) {
  const [cos, sin] = [Math.cos((turnDeg * Math.PI) / 180), Math.sin((turnDeg * Math.PI) / 180)];
  // To 0.1 mm, as a turned import is.
  const at = (x: number, y: number): Vec2 => ({ x: Math.round((x * cos - y * sin) * 10) / 10, y: Math.round((x * sin + y * cos) * 10) / 10 });
  const m = twoLevels();
  for (const [elementId, start, end] of [["a", at(0, 0), at(4000, 0)], ["b", at(4000, -apart), at(4000, 4000)]] as const)
    m.ok({ type: "create_element", elementId, kind: "wall", levelId: "L1", placement: { kind: "line", start, end }, size: { thicknessMm: THICK, heightMm: 3000 } });
  const { elements } = m.head;
  const joins = (id: string) => {
    const j = lineJoinsOf(elements, id);
    if (!j) throw new Error(`${id} has no joins`);
    return j;
  };
  return {
    styles: [joins("a").cleanups[1].style, joins("b").cleanups[0].style],
    /** Where each face ends, from the wall's own end. */
    faces: [joins("a"), joins("b")].flatMap((j) => [j.faces.startLeft, j.faces.startRight, j.length - j.faces.endLeft, j.length - j.faces.endRight]),
    a: lineMeetingsOf(elements, "a"), b: lineMeetingsOf(elements, "b"),
  };
}

const exact = corner(HALF);
it("half a wall apart is a corner", () => expect(exact.styles).toEqual(["miter", "miter"]));

it.each([-0.4, -0.1, 0.1, 0.2, 0.4])("%d mm further apart gives the same corner", (hair) => {
  const near = corner(HALF + hair);
  expect(near.styles).toEqual(exact.styles);
  near.faces.forEach((f, i) => expect(Math.abs(f - (exact.faces[i] ?? NaN))).toBeLessThan(0.5));
  // Moving a wall and framing it ask this instead. Both walls answer the same: a corner, not one wall against the other's side.
  expect([near.a, near.b]).toEqual([exact.a, exact.b]);
  expect(near.a).toEqual({ atEnds: [{ end: "end", otherId: "b", otherEnd: "start" }], onFace: [] });
});

it.each(Array.from({ length: 23 }, (_, i) => (i + 1) * 15).concat(37))("turned %i degrees it is the same corner", (turn) => {
  const turned = corner(HALF, turn);
  expect(turned.styles).toEqual(exact.styles);
  turned.faces.forEach((f, i) => expect(Math.abs(f - (exact.faces[i] ?? NaN))).toBeLessThan(0.5));
});

it("1 mm further apart, one wall still ends against the other's side", () => {
  expect(corner(HALF + 1).styles).toEqual(["tee", "free"]);
});
