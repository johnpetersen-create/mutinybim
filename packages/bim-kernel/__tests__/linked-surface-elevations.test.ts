/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { asRevision, DEFAULT_SETTINGS, highestRoofTopAt, surfacesAt, type LinkedSurfaceElement, type LinkedSurfaceSource, type ModelState } from "../src";

const model: ModelState = { modelId: "surface-test", revision: asRevision(0), settings: DEFAULT_SETTINGS, elements: {}, connections: [] };

// The deck rises 100 mm per metre. A 2 m strip between the two panels is open.
function panel(left: number, right: number, base: number): number[] {
  const a = [left, 0, base + left / 10], b = [right, 0, base + right / 10];
  const c = [right, 4000, base + right / 10], d = [left, 4000, base + left / 10];
  return [a, b, c, a, c, d].flat();
}
const deck: LinkedSurfaceElement = {
  globalId: "deck", name: "Deck", kind: "roof", ifcClass: "IFCROOF", box: [0, 0, 4000, 10000, 4000, 5200],
  trianglesMm: [4000, 4200].flatMap(base => [...panel(0, 4000, base), ...panel(6000, 10000, base)]),
};
const link = (element: LinkedSurfaceElement): LinkedSurfaceSource => ({ modelId: "deck-link", label: "Deck", revision: "one", elements: [element] });
const at = (x: number, elevationMm: number, element = deck) => {
  const answer = surfacesAt(model, { point: { x, y: 2000 }, elevationMm }, [link(element)]);
  if (!answer.ok) throw new Error(answer.reason);
  return answer;
};

test.each([1000, 2000, 8000])("linked roof support and underside follow the slope at x = %i mm", x => {
  const top = 4200 + x / 10;
  expect(highestRoofTopAt(model, { x, y: 2000 }, [link(deck)])).toBe(top);
  expect(at(x, top)).toMatchObject({ floor: { elevationMm: top }, roof: { elevationMm: top }, structureAbove: null });
  expect(at(x, 0)).toMatchObject({ roof: { elevationMm: top - 200 }, structureAbove: { elevationMm: top - 200 } });
});

test("a gap in the measured deck has no support or structure, even inside its bounds", () => {
  expect(at(5000, 6000).floor).toBeNull();
  expect(at(5000, 0)).toMatchObject({ roof: null, structureAbove: null });
});

test("a simplified hull limits a bounds-only read but cannot cut off a measured face", () => {
  const source = { ...link(deck), revision: "simplified" };
  const hull = [0, 0, 7000, 0, 7000, 4000, 0, 4000];
  const ask = (trianglesMm?: readonly number[]) => surfacesAt(model, { point: { x: 8000, y: 2000 }, elevationMm: 6000 },
    [{ ...source, elements: [{ ...deck, hull, trianglesMm }] }]);
  expect(ask()).toMatchObject({ floor: null });
  expect(ask(deck.trianglesMm)).toMatchObject({ floor: { elevationMm: 5000 } });
});

test("reusing the grid for a revision never substitutes another read's face budget", () => {
  const bounds = { ...deck, trianglesMm: undefined };
  expect(at(1000, 6000, bounds).floor?.elevationMm).toBe(5200);
  expect(at(1000, 6000).floor?.elevationMm).toBe(4300);
  expect(at(1000, 6000, bounds).floor?.elevationMm).toBe(5200);
  expect(at(1000, 6000, { ...deck, trianglesMm: [1, 2] }).floor?.elevationMm).toBe(5200);
});

test("a re-ordered read at the same revision still sees the opening", () => {
  const other: LinkedSurfaceElement = { ...deck, globalId: "other", box: [20000, 0, 4000, 30000, 4000, 5200], trianglesMm: undefined };
  const ask = (elements: LinkedSurfaceElement[]) => surfacesAt(model, { point: { x: 5000, y: 2000 }, elevationMm: 6000 },
    [{ ...link(deck), revision: "reordered", elements }]);
  expect(ask([deck, other])).toMatchObject({ floor: null });
  expect(ask([other, deck])).toMatchObject({ floor: null });
});

test("a repeated GlobalId cannot swap a nearby roof with a distant one", () => {
  const other: LinkedSurfaceElement = { ...deck, box: [20000, 0, 4000, 30000, 4000, 5200],
    trianglesMm: deck.trianglesMm!.map((v, i) => i % 3 === 0 ? v + 20000 : v) };
  for (const elements of [[deck, other], [other, deck]]) {
    const sources = [{ ...link(deck), revision: "repeated-id", elements }];
    const point = { x: 1000, y: 2000 };
    expect(highestRoofTopAt(model, point, sources)).toBe(4300);
    expect(surfacesAt(model, { point, elevationMm: 6000 }, sources)).toMatchObject({ floor: { elevationMm: 4300 } });
  }
});

test("coincident bounds and repeated IDs still identify the face over an opening", () => {
  const solid = { ...deck, name: "Continuous deck", trianglesMm: [4000, 4200].flatMap(base => panel(0, 10000, base)) };
  for (const elements of [[deck, solid], [solid, deck]]) {
    const sources = [{ ...link(deck), revision: "coincident", elements }];
    expect(surfacesAt(model, { point: { x: 5000, y: 2000 }, elevationMm: 0 }, sources)).toMatchObject({
      structureAbove: { elevationMm: 4500, source: { name: "Continuous deck" } },
    });
  }
});

test("a bounds-only read uses its own hull even on a warm revision grid", () => {
  const bounds = { ...deck, trianglesMm: undefined };
  expect(at(8000, 6000, bounds).floor?.elevationMm).toBe(5200);
  expect(at(8000, 6000, { ...bounds, hull: [0, 0, 7000, 0, 7000, 4000, 0, 4000] }).floor).toBeNull();
  expect(at(8000, 6000, bounds).floor?.elevationMm).toBe(5200);
});

test("equal-length partial reads of one linked revision use their own bounds", () => {
  const left: LinkedSurfaceElement = { ...deck, kind: "slab", globalId: "left", box: [0, 0, 100, 4000, 4000, 200], trianglesMm: undefined };
  const right: LinkedSurfaceElement = { ...left, globalId: "right", box: [20000, 0, 250, 24000, 4000, 350] };
  const ask = (element: LinkedSurfaceElement, x: number) => surfacesAt(model, { point: { x, y: 2000 }, elevationMm: 1000 }, [
    { ...link(element), revision: "equal-partial", partlyRead: true, elements: [element] },
  ]);
  expect(ask(left, 2000)).toMatchObject({ floor: { elevationMm: 200, source: { globalId: "left" } } });
  expect(ask(right, 22000)).toMatchObject({ floor: { elevationMm: 350, source: { globalId: "right" } } });
  expect(ask(left, 2000)).toMatchObject({ floor: { elevationMm: 200, source: { globalId: "left" } } });
});

test("a rotated placement and a partial read cannot borrow another placement's warm grid", () => {
  // Rotate 90 degrees around Z and translate by (20000, 4000) in host mm.
  const turned: LinkedSurfaceElement = {
    ...deck, box: [16000, 4000, 4000, 20000, 14000, 5200],
    trianglesMm: deck.trianglesMm!.map((v, i, xyz) =>
      i % 3 === 0 ? 20000 - xyz[i + 1]! : i % 3 === 1 ? 4000 + xyz[i - 1]! : v),
  };
  const first = { ...link(deck), revision: "rotated", linkId: "first" };
  const second = { ...first, linkId: "second", elements: [turned] };
  const ask = (source: LinkedSurfaceSource, x: number, y: number) =>
    surfacesAt(model, { point: { x, y }, elevationMm: 6000 }, [{ ...source }]);
  expect(ask(first, 1000, 2000)).toMatchObject({ floor: { elevationMm: 4300 } });
  expect(ask(second, 18000, 5000)).toMatchObject({ floor: { elevationMm: 4300 } });
  expect(ask(second, 18000, 9000)).toMatchObject({ floor: null });
  expect(ask({ ...second, partlyRead: true, elements: [deck] }, 1000, 2000)).toMatchObject({ floor: { elevationMm: 4300 } });
  expect(ask(second, 18000, 12000)).toMatchObject({ floor: { elevationMm: 5000 } });
  expect(ask(first, 18000, 5000)).toMatchObject({ floor: null });
});

test("revision cache fields stay separate even when a placement ID contains the separator", () => {
  // The old delimited key was identical for these different model and placement pairs.
  const placed = (modelId: string, linkId: string, x: number): LinkedSurfaceSource => ({
    modelId, linkId, label: "Level", revision: "rev",
    elements: [{ globalId: "same", name: "Slab", kind: "slab", ifcClass: "IfcSlab", box: [x, 0, 0, x + 1000, 1000, 150] }],
  });
  const ask = (source: LinkedSurfaceSource, x: number) => surfacesAt(model, { point: { x: x + 500, y: 500 }, elevationMm: 500 }, [{ ...source }]);
  const a = placed("campus", "left\u0000A", 0);
  const b = placed("campus\u0000left", "A", 20000);
  expect(ask(a, 0)).toMatchObject({ floor: { elevationMm: 150, source: { modelId: a.modelId } } });
  expect(ask(b, 20000)).toMatchObject({ floor: { elevationMm: 150, source: { modelId: b.modelId } } });
  expect(ask(b, 0)).toMatchObject({ floor: null });
  expect(ask(a, 20000)).toMatchObject({ floor: null });
  expect(ask({ ...b, label: "Renamed" }, 20000)).toMatchObject({ floor: { source: { modelLabel: "Renamed" } } });
  expect(ask({ ...b, partlyRead: true, elements: a.elements }, 0)).toMatchObject({ floor: { elevationMm: 150 } });
  expect(ask(b, 20000)).toMatchObject({ floor: { elevationMm: 150 } });
});
