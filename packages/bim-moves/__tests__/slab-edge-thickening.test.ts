/** @jest-environment node */
// A slab's turned-down edge is concrete below its underside. Synthetic model, distances worked by hand.
import { extractExportScene } from "@permitzip/bim-kernel/formats";
import { checkStraightMove, isMoveAnswerCurrent, type MoveAnswer } from "@permitzip/bim-moves";
import { twoLevels, type Log } from "../../bim-kernel/__tests__/a13a-fixtures";

/** 6 x 4 m, 200 thick, its top at 4000: the underside is at 3800. Edge 0 is the south edge, y = 0. */
const OUTLINE = [{ x: 0, y: 0 }, { x: 6000, y: 0 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }];
const BLOCK = { kind: "box", center: [0, 0, 50], size: [100, 100, 100] };
const ROUND = { kind: "cylinder", center: [0, 0, 50], axis: "z", radius: 50, height: 100 };

interface Start { readonly x?: number; readonly y?: number; readonly z: number; readonly shape?: object }
/** The slab, with a 100 mm probe standing at `z`, 1 m outside the south edge unless said otherwise. */
function bay({ x = 3000, y = -1000, z, shape = BLOCK }: Start): Log {
  const m = twoLevels();
  m.ok({ type: "create_element", kind: "slab", elementId: "slab", levelId: "L2", placement: { kind: "area", outline: OUTLINE }, size: { thicknessMm: 200 } });
  m.ok({ type: "place_part", levelId: "L1", partId: "probe", typeId: "probe-type", mark: "P", position: { x, y }, offsetMm: z, partType: {
    familyName: "Probe", typeName: "100", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: [shape],
    symbol: [{ kind: "line", from: [0, 0], to: [50, 0] }], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" },
  } });
  return m;
}
/** 300 wide and 400 deep: concrete at y 0 to 300, z 3400 to 3800. */
function turnDown(m: Log, extra: object = {}): Log {
  m.ok({ type: "set_slab_edge_thickening", slabId: "slab", thickeningId: "edge", thickening: { edge: 0, widthMm: 300, depthMm: 400, ...extra } });
  return m;
}
const slide = (m: Log, localAxis: [number, number, number], toMm: number): MoveAnswer =>
  checkStraightMove(m.head, { partId: "probe", kind: "slide", localAxis, fromMm: 0, toMm }, []);
const IN: [number, number, number] = [0, 1, 0], OUT: [number, number, number] = [0, -1, 0], ALONG: [number, number, number] = [1, 0, 0];
const slabGrade = (a: MoveAnswer) => a.coverage.find((c) => c.id === "slab")?.grade;

describe("exact contact with a slab's turned-down edge", () => {
  it("stops where the exported mesh has concrete, and the plain slab still lets the slide through", () => {
    const m = bay({ z: 3550 });
    expect(slide(m, IN, 2500)).toMatchObject({ state: "clear", clearBeforeMm: 2500 });
    turnDown(m);
    const mesh = extractExportScene(m.head, { kind: "model" }, { centerAtOrigin: false }).nodes.find((n) => n.id === "slab");
    const below = Array.from(mesh?.positions ?? []).flatMap((_, i, p) => (i % 3 === 0 && p[i + 2]! < 3800 ? [[p[i + 1], p[i + 2]]] : []));
    expect([...new Set(below.map(String))].sort()).toEqual(["0,3400", "300,3400"]);
    // The probe's front face starts at y = -950 and its back face at y = -1050.
    const answer = slide(m, IN, 2500);
    expect(answer).toMatchObject({ state: "blocked", unresolved: [], contacts: [{ obstacleId: "slab", enterMm: 950, exitMm: 1350 }] });
    expect(slabGrade(answer)).toBe("exact");
  });

  it("follows a tapered edge's sloping inner side", () => {
    // 300 wide at the underside, 100 at the bottom. At the probe's top, z = 3510, the band is 100 + 200 x 110 / 400 = 155 wide.
    const m = turnDown(bay({ y: 1500, z: 3410 }), { profile: "tapered", bottomWidthMm: 100 });
    const [contact, ...more] = slide(m, OUT, 2500).contacts;
    expect(more).toEqual([]);
    expect(contact?.enterMm).toBeCloseTo(1500 - 50 - 155, 6);
    expect(contact?.exitMm).toBeCloseTo(1500 + 50, 6);
  });

  it("keeps a barely sloping inner side, so a probe just past it stays clear", () => {
    // 300 wide at the underside, 299.9 at the bottom, 4000 deep: z -200 to 3800. At the probe's top, z = 100, the band is 299.9075 wide.
    const taper = { depthMm: 4000, profile: "tapered", bottomWidthMm: 299.9 };
    const past = turnDown(bay({ x: 500, y: 350, z: 0 }), taper), into = turnDown(bay({ x: 500, y: 349.9, z: 0 }), taper);
    expect(slide(past, ALONG, 5000)).toMatchObject({ state: "clear", unresolved: [], clearBeforeMm: 5000 });
    expect(slide(into, ALONG, 5000)).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "slab", enterMm: 0, exitMm: 5000 }] });
  });

  it("counts a touch as contact and a hair's gap as clear", () => {
    expect(slide(turnDown(bay({ z: 3300 })), IN, 2500)).toMatchObject({ state: "blocked", firstContactMm: 950 });
    expect(slide(turnDown(bay({ z: 3299.99 })), IN, 2500)).toMatchObject({ state: "clear", unresolved: [] });
  });

  it("leaves the space behind a deep edge free", () => {
    const m = turnDown(bay({ x: 500, y: 2000, z: 3000 }), { depthMm: 900 });
    expect(slide(m, ALONG, 5000)).toMatchObject({ state: "clear", unresolved: [], clearBeforeMm: 5000 });
  });
});

it("never reads clear past an edge the kernel keeps but cannot place", () => {
  // Three corners now make the south side, so the stored edge has no outline edge to follow.
  const moved = turnDown(bay({ z: 3550 }));
  moved.ok({ type: "set_element_placement", elementId: "slab", placement: { kind: "area", levelId: "L2", offsetMm: 0, vertical: "top",
    outline: [{ x: 10, y: -20 }, { x: 3000, y: -30 }, { x: 6000, y: -40 }, { x: 6000, y: 4000 }, { x: 0, y: 4000 }] } });
  // A profile written by a later version.
  const head = turnDown(bay({ z: 3550 })).head, slab = head.elements.slab;
  if (slab?.kind !== "slab" || !slab.edgeThickenings) throw new Error("fixture");
  const later = { ...head, elements: { ...head.elements, slab: { ...slab, edgeThickenings: slab.edgeThickenings.map((t) => ({ ...t, profile: "stepped" as never })) } } };
  for (const model of [moved.head, later]) {
    const answer = checkStraightMove(model, { partId: "probe", kind: "slide", localAxis: IN, fromMm: 0, toMm: 2500 }, []);
    expect(answer).toMatchObject({ state: "not-proven", unresolved: ["slab"] });
    expect(answer.coverage.find((c) => c.id === "slab")).toMatchObject({ grade: "unknown", reason: "slab-edge-not-resolved" });
  }
});

it("a round probe's enclosing shape gives a bound at the edge, never a contact", () => {
  const answer = slide(turnDown(bay({ z: 3550, shape: ROUND })), IN, 2500);
  expect(answer).toMatchObject({ state: "not-proven", contacts: [], firstContactMm: null, unresolved: ["slab"] });
  // True contact is at 950. The bound may come early, never late.
  expect(answer.clearBeforeMm).toBeLessThanOrEqual(950);
  expect(answer.clearBeforeMm).toBeGreaterThan(940);
});

it("adding or deepening the edge changes the geometry fingerprint, even out of the slide's way", () => {
  const m = bay({ z: 1000 });
  const plain = slide(m, IN, 2500), edged = slide(turnDown(m), IN, 2500), deeper = slide(turnDown(m, { depthMm: 900 }), IN, 2500);
  expect([plain, edged, deeper].map((a) => a.state)).toEqual(["clear", "clear", "clear"]);
  expect(new Set([plain, edged, deeper].map((a) => a.basis.geometryKey)).size).toBe(3);
  expect(isMoveAnswerCurrent(plain, edged)).toBe(false);
});
