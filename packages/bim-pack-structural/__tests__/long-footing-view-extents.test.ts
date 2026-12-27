/**
 * @jest-environment node
 *
 * A strip footing is one component placed by a point, and a join can carry its concrete far past its stored size. A
 * section must cut it wherever its outline runs. Fails when a section skips an element by its insertion point: the cuts
 * at 18, 25 and 38 ft come back empty.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { buildViewScene } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { FOOTING_OUTLINE_KEY, outlineText } from "../src/footing-outline";

installFirstPartyAddOns();

const FT = 304.8;

const HALF = 1.5 * FT;
/** Placed at its west end: 5 ft long as stored, 40 ft along its joined outline. */
const JOINED = { lengthFt: 5, values: { [FOOTING_OUTLINE_KEY]: outlineText([{ x: 0, y: -HALF }, { x: 40 * FT, y: -HALF }, { x: 40 * FT, y: HALF }, { x: 0, y: HALF }]) } };
/** Placed at its center: 40 ft long as stored, 20 ft to each side. */
const PLAIN = { lengthFt: 40, values: {} };

/** Primitives a cut across the strip at `xFt` from its point gains from the footing. */
function cutAt(xFt: number, strip: { readonly lengthFt: number; readonly values: Record<string, string> }): number {
  const m = twoLevels("long-footing");
  m.ok({
    type: "create_element", elementId: "strip", levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
    placement: { kind: "point", position: { x: 0, y: 0 } }, size: { widthMm: strip.lengthFt * FT, depthMm: 3 * FT },
    values: strip.values,
  });
  const x = xFt * FT;
  m.ok({ type: "create_view", viewId: "v", name: "Cut", viewType: "section", crop: { min: { x: 0, y: -4 * FT }, max: { x: 8 * FT, y: 8 * FT } }, props: { scale: 48, section: { start: { x, y: -4 * FT }, end: { x, y: 4 * FT }, direction: 1, depthMm: FT } } });
  const count = (elements: typeof m.head.elements) => buildViewScene({ ...m.head, elements }, "v").scene.primitives.length;
  const { strip: _strip, ...rest } = m.head.elements;
  return count(m.head.elements) - count(rest);
}

it("a section cuts a joined footing at any point along its outline", () => {
  const near = cutAt(5, JOINED);
  expect(near).toBeGreaterThan(0);
  expect(cutAt(25, JOINED)).toBe(near);
  expect(cutAt(38, JOINED)).toBe(near);
  expect(cutAt(45, JOINED)).toBe(0);
});

it("a section cuts a 40 ft footing near either end, far from the center it was placed by", () => {
  const near = cutAt(0, PLAIN);
  expect(near).toBeGreaterThan(0);
  expect(cutAt(18, PLAIN)).toBe(near);
  expect(cutAt(-18, PLAIN)).toBe(near);
  expect(cutAt(22, PLAIN)).toBe(0);
});
