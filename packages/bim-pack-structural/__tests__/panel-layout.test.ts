/**
 * @jest-environment node
 *
 * Panels laid by hand first: sheets, cuts and nails counted on paper, then
 * compared with what the layout gives.
 */
import { cutPanels, layPanels, type FaceSupport, type PanelFace, type PanelGrid, type PanelNailing } from "../src/wood-panels/panel-layout";

const IN = 25.4;
const rect = (a: number, b: number, c: number, d: number) => [{ x: a * IN, y: b * IN }, { x: c * IN, y: b * IN }, { x: c * IN, y: d * IN }, { x: a * IN, y: d * IN }];
/** Joists 1-1/2 in. wide at 16 in. on centre, the first and last flush with the ends. */
const joists = (lengthIn: number, highIn: number): FaceSupport[] => Array.from({ length: lengthIn / 16 + 1 }, (_, i) => { const c = Math.min(Math.max(i * 16, 0.75), lengthIn - 0.75); return { key: `j${i}`, ring: rect(c - 0.75, 0, c + 0.75, highIn) }; });
const grid = (o: Partial<PanelGrid> = {}): PanelGrid => ({ lengthMm: 96 * IN, widthMm: 48 * IN, strength: "across", staggerMm: 0, originMm: [0, 0], ...o });
const nails: PanelNailing = { edgeMm: 6 * IN, fieldMm: 12 * IN, boundaryMm: null, insetMm: 0.375 * IN, everyPly: false };
const count = (l: ReturnType<typeof layPanels>) => l.panels.reduce((n, p) => ({ edge: n.edge + p.nails.edge.length, field: n.field + p.nails.field.length }), { edge: 0, field: 0 });

describe("a rectangular floor, 16 ft x 8 ft", () => {
  const face: PanelFace = { outline: rect(0, 0, 192, 96), holes: [], supports: joists(192, 96) };
  it("takes four whole panels in line", () => {
    const l = layPanels(face, grid(), null);
    expect(l.panels.map((p) => p.key)).toEqual(["1.1", "1.2", "2.1", "2.2"]);
    expect(l.panels.every((p) => p.whole)).toBe(true);
    expect(l.netMm2).toBeCloseTo(192 * 96 * IN * IN, 0);
  });
  it("staggers the second row by half a panel: two wholes, then a half, a whole and a half", () => {
    const l = layPanels(face, grid({ staggerMm: 48 * IN }), null);
    expect(l.panels.map((p) => [p.key, Math.round(p.lengthMm / IN)])).toEqual([["1.1", 96], ["1.2", 96], ["2.1", 48], ["2.2", 96], ["2.3", 48]]);
  });
  it("nails the ends, and reports the long joint between joists as open", () => {
    const l = layPanels(face, grid(), nails);
    // The joint along the middle is 16 ft: 13 joists stand under it, 1-1/2 in. each. Both long sides on the outline are the same.
    const between = 192 - 13 * 1.5;
    expect(l.looseJointMm / IN).toBeCloseTo(between, 0);
    expect(l.looseEdgeMm / IN).toBeCloseTo(2 * between, 0);
    // Each panel's two 48 in. ends run 3/8 in. to 47-5/8 in.: 8 spaces of 5.9 in. = 9 nails. Five joists stand between the ends (16 to 80 in.), and 47-1/4 in. at 12 in. is 4 spaces = 5 nails.
    expect(count(l)).toEqual({ edge: 4 * 2 * 9, field: 4 * 5 * 5 });
  });
  it("holds the long joint once blocking runs under it", () => {
    const l = layPanels({ ...face, supports: [...face.supports, { key: "blocking", ring: rect(0, 47.25, 192, 48.75) }, { key: "rim0", ring: rect(0, 0, 192, 1.5) }, { key: "rim1", ring: rect(0, 94.5, 192, 96) }] }, grid(), nails);
    expect(l.looseJointMm).toBeLessThan(1);
    expect(l.looseEdgeMm).toBeLessThan(1);
    // Round each panel: two sides of 95-1/4 in. = 16 spaces and two ends of 47-1/4 in. = 8, corners once.
    expect(count(l).edge).toBe(4 * (2 * 16 + 2 * 8));
  });
});

describe("openings, rakes and corners", () => {
  it("cuts round an opening, and the net area is the face less the opening", () => {
    const l = layPanels({ outline: rect(0, 0, 96, 96), holes: [rect(24, 24, 72, 72)], supports: joists(96, 96) }, grid(), null);
    expect(l.panels.map((p) => p.key)).toEqual(["1.1", "2.1"]);
    expect(l.panels.some((p) => p.whole)).toBe(false);
    expect(l.netMm2).toBeCloseTo((96 * 96 - 48 * 48) * IN * IN, 0);
    expect(l.panels[0]!.edges.filter((e) => e.kind === "opening")).toHaveLength(3);
  });
  it("gives two pieces where an opening parts one panel", () => {
    const l = layPanels({ outline: rect(0, 0, 96, 48), holes: [rect(30, 0, 60, 48)], supports: [] }, grid(), null);
    expect(l.panels.map((p) => [p.key, Math.round(p.lengthMm / IN)])).toEqual([["1.1", 30], ["1.1b", 36]]);
  });
  it("cuts a gable end's panels to the rake", () => {
    // 16 ft wide, 8 ft to the peak: half of the rectangle.
    const l = layPanels({ outline: [{ x: 0, y: 0 }, { x: 192 * IN, y: 0 }, { x: 96 * IN, y: 96 * IN }], holes: [], supports: [] }, grid({ strength: "along" }), null);
    expect(l.netMm2).toBeCloseTo((192 * 96 * IN * IN) / 2, 0);
    expect(l.panels.map((p) => Math.round(p.lengthMm / IN))).toEqual([48, 96, 96, 48]);
  });
  it("takes one line for a built-up post, or one for each ply when stated", () => {
    const post: FaceSupport[] = [0, 1, 2].map((i) => ({ key: `s${i}`, ring: rect(40 + i * 1.5, 0, 41.5 + i * 1.5, 48) }));
    const at = (everyPly: boolean) => count(layPanels({ outline: rect(0, 0, 96, 48), holes: [], supports: post }, grid(), { ...nails, everyPly })).field;
    expect(at(true)).toBe(3 * at(false));
  });
});

describe("cutting", () => {
  const panel = { lengthMm: 96 * IN, widthMm: 48 * IN };
  const piece = (key: string, l: number, w: number) => ({ key, lengthMm: l * IN, widthMm: w * IN });
  it("takes two halves from one panel only when the saw cut leaves room", () => {
    expect(cutPanels([piece("a", 48, 48), piece("b", 48, 48)], panel, 0.125 * IN).sheets).toHaveLength(2);
    expect(cutPanels([piece("a", 47.9375, 48), piece("b", 47.9375, 48)], panel, 0.125 * IN)).toMatchObject({ sheets: [{ pieces: [{ key: "a" }, { key: "b" }], offcuts: [] }], least: 1 });
  });
  it("never turns a piece, keeps every one, and overlaps none", () => {
    expect(cutPanels([piece("a", 40, 48), piece("b", 48, 40)], panel, 0).sheets).toHaveLength(1);
    expect(cutPanels([piece("a", 48, 30), piece("b", 30, 48), piece("c", 60, 30)], panel, 0).sheets.length).toBeGreaterThanOrEqual(2);
    const pieces = Array.from({ length: 60 }, (_, i) => piece(`p${i}`, 7 + ((i * 37) % 83), 5 + ((i * 23) % 41)));
    const r = cutPanels(pieces, panel, 3);
    expect(r.sheets.flatMap((s) => s.pieces.map((p) => p.key)).sort()).toEqual(pieces.map((p) => p.key).sort());
    for (const s of r.sheets) for (const [i, a] of s.pieces.entries()) {
      expect(a.atMm[0] + a.lengthMm).toBeLessThanOrEqual(panel.lengthMm + 0.1);
      expect(a.atMm[1] + a.widthMm).toBeLessThanOrEqual(panel.widthMm + 0.1);
      for (const b of s.pieces.slice(i + 1)) expect(a.atMm[0] + a.lengthMm <= b.atMm[0] || b.atMm[0] + b.lengthMm <= a.atMm[0] || a.atMm[1] + a.widthMm <= b.atMm[1] || b.atMm[1] + b.widthMm <= a.atMm[1]).toBe(true);
    }
    expect(r.sheets.length).toBeGreaterThanOrEqual(r.least);
  });
});
