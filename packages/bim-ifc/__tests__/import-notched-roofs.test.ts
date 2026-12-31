// SPDX-License-Identifier: Apache-2.0
/**
 * A flat roof comes in with the outline the file draws: its notches stay notches, and an opening its pieces leave
 * stays an opening. Pieces that don't make one outline stay linked with the reason.
 */
import { asRoof } from "@permitzip/bim-pack-architecture";
import { signedPolygonArea } from "@permitzip/bim-kernel";
import { importIfc } from "../src";
import { IfcText, hostModel } from "./i9-fixtures";

type Ring = readonly (readonly [number, number])[];
interface Piece { readonly ring: Ring; readonly from?: number; readonly thick?: number; readonly lean?: readonly [number, number, number] }

const rect = (x0: number, y0: number, x1: number, y1: number): Ring => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const SQUARE = rect(0, 0, 8000, 8000);
const L: Ring = [[0, 0], [8000, 0], [8000, 3000], [3000, 3000], [3000, 8000], [0, 8000]];
const U: Ring = [[0, 0], [9000, 0], [9000, 6000], [6000, 6000], [6000, 2000], [3000, 2000], [3000, 6000], [0, 6000]];

/** One IfcRoof made of `pieces`, and what it came in as. */
function brought(pieces: readonly Piece[], turn: readonly [number, number, number] | null = null) {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const solids = pieces.map(({ ring, from = 0, thick = 200, lean }) => t.extrude(t.polygon(ring), thick, t.axis3([0, 0, from], [0, 0, 1], turn ?? [1, 0, 0]), lean ? [...lean] : undefined));
  t.product("Level 1", "IFCROOF", "Roof", [0, 0, 3000], t.body(solids), ".FLAT_ROOF.");
  const got = importIfc(t.text(), { model: hostModel(), referenceId: "ref", sourceKey: "sw", sourceId: "v1", label: "Other tool", disciplines: ["architecture"] });
  return {
    roofs: got.records.flatMap((r) => asRoof(r) ?? []),
    linked: got.report.classes.flatMap((c) => c.linked.map((l) => l.reason)),
    notes: got.report.notes,
  };
}

/** A ring's corners, whichever it starts at and whichever way it runs. */
const corners = (ring: readonly { readonly x: number; readonly y: number }[]) => ring.map(({ x, y }) => `${x},${y}`).sort();
const asDrawn = (ring: Ring) => ring.map(([x, y]) => `${x},${y}`).sort();

/** The one roof it came in as, with nothing left linked. */
function oneRoof(pieces: readonly Piece[], turn?: readonly [number, number, number]) {
  const { roofs, linked } = brought(pieces, turn);
  expect(linked).toEqual([]);
  expect(roofs).toHaveLength(1);
  return roofs[0]!;
}

describe("a flat roof's outline from IFC", () => {
  it.each([["L", L], ["U", U]] as const)("keeps the notch of a roof in one piece: %s", (_name, ring) => {
    const roof = oneRoof([{ ring }]);
    expect(corners(roof.outline)).toEqual(asDrawn(ring));
    expect(roof.holes).toBeUndefined();
    expect(roof).toMatchObject({ thicknessMm: 200, baseOffsetMm: 3000 });
  });

  it("keeps it whichever way round the file draws it, and turned on plan", () => {
    expect(corners(oneRoof([{ ring: [...L].reverse() }]).outline)).toEqual(asDrawn(L));
    const turned = oneRoof([{ ring: L }], [0.8, 0.6, 0]);
    expect(turned.outline).toHaveLength(6);
    expect(Math.abs(signedPolygonArea(turned.outline))).toBeCloseTo(39e6, -4);
  });

  it("joins pieces that share edges into the outline they make", () => {
    // The second piece meets part of the first one's long edge.
    expect(corners(oneRoof([{ ring: rect(0, 0, 8000, 3000) }, { ring: rect(0, 3000, 3000, 8000) }]).outline)).toEqual(asDrawn(L));
    // Turned on plan, their corners no longer round to the same straight line.
    expect(oneRoof([{ ring: rect(0, 0, 8000, 3000) }, { ring: rect(0, 3000, 3000, 8000) }], [0.8, 0.6, 0]).outline).toHaveLength(6);
    // A seam finer than a roof is stored to (0.1 mm) is no gap.
    expect(corners(oneRoof([{ ring: rect(0, 0, 8000, 3000) }, { ring: rect(0, 3000.04, 3000, 8000) }]).outline)).toEqual(asDrawn(L));
  });

  it("keeps the opening its pieces leave", () => {
    const roof = oneRoof([{ ring: rect(0, 0, 8000, 3000) }, { ring: rect(0, 5000, 8000, 8000) }, { ring: rect(0, 3000, 3000, 5000) }, { ring: rect(5000, 3000, 8000, 5000) }]);
    expect(corners(roof.outline)).toEqual(asDrawn(SQUARE));
    expect((roof.holes ?? []).map(corners)).toEqual([asDrawn(rect(3000, 3000, 5000, 5000))]);
  });

  it("reads layers of one outline as one roof, as thick as all of them", () => {
    const roof = oneRoof([{ ring: L, from: 150, thick: 50 }, { ring: L, thick: 150 }]);
    expect(corners(roof.outline)).toEqual(asDrawn(L));
    expect(roof).toMatchObject({ thicknessMm: 200, baseOffsetMm: 3000 });
  });

  it.each<[string, readonly Piece[]]>([
    ["a gap between them", [{ ring: rect(0, 0, 3000, 8000) }, { ring: rect(5000, 0, 8000, 8000) }]],
    ["only a corner shared", [{ ring: rect(0, 0, 4000, 4000) }, { ring: rect(4000, 4000, 8000, 8000) }]],
    ["the same piece twice", [{ ring: L }, { ring: L }]],
    ["one over part of the other", [{ ring: rect(0, 0, 5000, 8000) }, { ring: rect(3000, 2000, 8000, 6000) }]],
    ["two thicknesses", [{ ring: rect(0, 0, 4000, 8000) }, { ring: rect(4000, 0, 8000, 8000), thick: 300 }]],
    ["two heights", [{ ring: rect(0, 0, 4000, 8000) }, { ring: rect(4000, 0, 8000, 8000), from: 500 }]],
    ["a layer smaller than the one under it", [{ ring: SQUARE }, { ring: L, from: 200 }]],
    ["an air gap between layers", [{ ring: L }, { ring: L, from: 600 }]],
    ["a 1 mm air gap between layers", [{ ring: L, thick: 150 }, { ring: L, from: 151, thick: 50 }]],
    ["a gap that small differences between layers add up to", [{ ring: rect(0, 0, 4000, 8000), thick: 150.02 }, { ring: rect(4000, 0, 8000, 8000), thick: 149.94 }, { ring: SQUARE, from: 150.11, thick: 50 }]],
    ["a 1 mm gap over one piece of a layer", [{ ring: rect(0, 0, 4000, 8000), thick: 150 }, { ring: rect(4000, 0, 8000, 8000), thick: 149 }, { ring: SQUARE, from: 150, thick: 50 }]],
  ])("leaves pieces linked with the reason when they aren't one roof: %s", (_name, pieces) => {
    const { roofs, linked } = brought(pieces);
    expect(roofs).toEqual([]);
    expect(linked).toEqual([expect.stringContaining("don't join into one outline of one thickness")]);
  });

  it("leaves an outline that crosses itself linked", () => {
    const { roofs, linked } = brought([{ ring: [[0, 0], [8000, 8000], [8000, 0], [0, 8000]] }]);
    expect(roofs).toEqual([]);
    expect(linked).toEqual([expect.stringContaining("crosses or touches itself")]);
  });

  it("refuses a leaning self-crossing roof even if every corner turns the same way", () => {
    const star: Ring = [[4000, 0], [6300, 7200], [200, 2800], [7800, 2800], [1700, 7200]];
    const got = brought([{ ring: star, lean: [0.3, 0, 1] }]);
    expect(got.roofs).toEqual([]);
    expect(got.linked).toEqual([expect.stringMatching(/cross|touch/)]);
  });

  it("does not give a collinear profile area just because its extrusion leans", () => {
    const got = brought([{ ring: [[0, 0], [4000, 0], [8000, 0]], lean: [0, 0.3, 1] }]);
    expect(got.roofs).toEqual([]);
    expect(got.linked).not.toHaveLength(0);
  });

  it("leaves a notched roof whose edges lean linked, and still brings in a plain one", () => {
    const lean = [0.2, 0, 1] as const;
    const notched = brought([{ ring: L, lean }]);
    expect(notched.roofs).toEqual([]);
    expect(notched.linked).toEqual([expect.stringContaining("lean")]);
    expect(oneRoof([{ ring: SQUARE, lean }]).outline).toHaveLength(4);
  });

  it.each<[string, readonly Piece[]]>([
    ["whole", [{ ring: SQUARE }]],
    ["in two halves", [{ ring: rect(0, 0, 4000, 8000) }, { ring: rect(4000, 0, 8000, 8000) }]],
  ])("still brings in a plain roof: %s", (_name, pieces) => {
    const roof = oneRoof(pieces);
    expect(corners(roof.outline)).toEqual(asDrawn(SQUARE));
    expect(roof.holes).toBeUndefined();
    expect(roof).toMatchObject({ thicknessMm: 200, baseOffsetMm: 3000 });
  });

  it("doesn't claim openings for a roof in two halves", () => {
    expect(brought([{ ring: rect(0, 0, 4000, 8000) }, { ring: rect(4000, 0, 8000, 8000) }]).notes).toEqual([]);
  });
});

it("keeps layers linked when one is shifted sideways by more than a seam", () => {
  const shifted = (by: number) => brought([{ ring: SQUARE, thick: 150 }, { ring: rect(by, 0, 8000 + by, 8000), from: 150, thick: 50 }]);
  expect(shifted(0.5).roofs).toEqual([]);
  expect(shifted(0.5).linked).not.toHaveLength(0);
  // Within the 0.1 mm a roof is stored to, they are one outline.
  expect(shifted(0.05).roofs).toHaveLength(1);
});

it("compares every layer with every other, not only with the lowest", () => {
  const layers = (...shifts: number[]) => brought([{ ring: SQUARE, thick: 50 }, ...shifts.map((x, i) => ({ ring: rect(x, 0, 8000 + x, 8000), from: 50 * (i + 1), thick: 50 }))]);
  // Each is within 0.1 mm of the lowest, and 0.2 mm from the other.
  const apart = layers(0.1, -0.1);
  expect(apart.roofs).toEqual([]);
  expect(apart.linked).not.toHaveLength(0);
  expect(layers(0.1, 0.1).roofs).toHaveLength(1);
});

it("still brings in a round roof", () => {
  const t = IfcText.start();
  t.storey("Level 1", 0);
  const circle = t.add("IFCCIRCLEPROFILEDEF", `.AREA.,$,#${t.axis2([0, 0])},4000.`);
  t.product("Level 1", "IFCROOF", "Roof", [0, 0, 3000], t.body([t.extrude(circle, 200)]), ".FLAT_ROOF.");
  const got = importIfc(t.text(), { model: hostModel(), referenceId: "ref", sourceKey: "sw", sourceId: "v1", label: "Other tool", disciplines: ["architecture"] });
  const [roof] = got.records.flatMap((r) => asRoof(r) ?? []);
  expect(roof?.outline.length).toBeGreaterThan(8);
  expect(roof?.outline.every((p) => Math.abs(Math.hypot(p.x, p.y) - 4000) < 1)).toBe(true);
});
