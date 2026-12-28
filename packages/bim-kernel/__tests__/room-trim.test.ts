// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * Baseboard and crown lengths come from a room's own wall faces, less the openings that reach the trim.
 */
import { withUpgradePolicy, type BimElement, type ModelState, type Vec2 } from "../src";
import { withPackSet } from "../src/packs";
import { roomTrimTakeoff, type RoomTrimOptions, type TrimRun } from "../src/qto/room-trim";
import { executeSpaceDesignCommand } from "../src/spaces/space-commands";
import { BUILTINS, box, modelWith, wall } from "./a13b-fixtures";

const run = <T>(fn: () => T): T => withPackSet(BUILTINS, () => withUpgradePolicy(() => true, fn));

/** A room traced from walls, then given its openings. Inside faces of the default box: 5,800 × 3,800, so 19,200 round. */
function room(walls: readonly BimElement[], openings: readonly BimElement[] = [], seed: Vec2 = { x: 2500, y: 1500 }): ModelState {
  const made = run(() => executeSpaceDesignCommand(modelWith(walls), { type: "place_space_in_walls", spaceId: "s-1", levelId: "L1", seed, number: "101", name: "Office" }));
  if (!made.ok) throw new Error(made.error.message);
  return { ...made.model, elements: { ...made.model.elements, ...Object.fromEntries(openings.map((o) => [o.id, o])) } };
}

const opening = (id: string, hostId: string, offset: number, width: number, height: number, sillMm = 0, type = "door"): BimElement =>
  ({ id, kind: "opening", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, hostId, openingType: type, offset, width, height, values: { "opening.sill_mm": sillMm } }) as unknown as BimElement;

const BOTH: RoomTrimOptions = { baseboardHeightMm: 100, crown: { topMm: 2700, heightMm: 90 } };

function measure(model: ModelState, options: RoomTrimOptions = BOTH): { base: TrimRun; crown: TrimRun; virtualMm: number } {
  const { rooms, notMeasured } = run(() => roomTrimTakeoff(model.elements, options));
  expect(notMeasured).toEqual([]);
  const [r] = rooms;
  if (!r?.baseboard || !r.crown) throw new Error("not measured");
  return { base: r.baseboard, crown: r.crown, virtualMm: r.virtualMm };
}

const box6x4 = box("w", 0, 0, 6000, 4000);

describe("room trim lengths", () => {
  it("runs round the inside faces, not the wall centrelines, and names the walls", () => {
    const { base, crown } = measure(room(box6x4));
    expect(base).toMatchObject({ grossMm: 19200, deductedMm: 0, netMm: 19200, openings: [], issues: [], band: { bottomMm: 0, topMm: 100 } });
    expect(crown).toMatchObject({ grossMm: 19200, netMm: 19200, band: { bottomMm: 2610, topMm: 2700 } });
    expect([...base.sourceIds].sort()).toEqual(["w-e", "w-n", "w-s", "w-w"]);
  });

  it("a door cuts the baseboard, a window above it does not, and neither reaches the crown", () => {
    const { base, crown } = measure(room(box6x4, [opening("d", "w-s", 2000, 900, 2100), opening("win", "w-n", 3000, 1200, 1200, 900, "window")]));
    expect(base).toMatchObject({ grossMm: 19200, deductedMm: 900, netMm: 18300, openings: [{ elementId: "d", hostId: "w-s", lengthMm: 900 }] });
    expect(crown).toMatchObject({ deductedMm: 0, netMm: 19200, openings: [] });
  });

  it("a full-height opening cuts both; a window that starts on the trim's top edge cuts neither", () => {
    const { base, crown } = measure(room(box6x4, [opening("tall", "w-s", 2000, 1000, 3000), opening("low", "w-n", 3000, 1200, 2510, 100, "window")]));
    expect(base.openings.map((o) => o.elementId)).toEqual(["tall"]);
    expect(crown).toMatchObject({ deductedMm: 1000, netMm: 18200 });
    expect(crown.openings.map((o) => o.elementId)).toEqual(["tall"]);
  });

  it("deducts the stretch two overlapping openings share once", () => {
    const { base } = measure(room(box6x4, [opening("a", "w-s", 2000, 1000, 2100), opening("b", "w-s", 2600, 1000, 2100)]));
    expect(base.openings.map((o) => o.lengthMm)).toEqual([1000, 1000]);
    expect(base).toMatchObject({ deductedMm: 1600, netMm: 17600 });
  });

  it("takes out only the width a round opening has at the trim's height", () => {
    const hole = (sillMm: number, shape: Record<string, unknown> = { "opening.shape": "round" }): BimElement =>
      ({ ...opening("o", "w-s", 2000, 1000, 1000, sillMm, "opening"), values: { "opening.sill_mm": sillMm, ...shape } }) as BimElement;
    // 500 mm radius, standing on the floor: 100 mm up it is 2√(500² − 400²) = 600 wide.
    const { base } = measure(room(box6x4, [hole(0)]));
    expect(Math.abs(base.deductedMm - 600)).toBeLessThan(5);
    expect(base.openings).toEqual([{ elementId: "o", hostId: "w-s", lengthMm: base.deductedMm }]);
    // A square one is as wide all the way up.
    expect(measure(room(box6x4, [hole(0, {})])).base.deductedMm).toBe(1000);
    // Resting on the trim's top edge, it takes out nothing.
    expect(measure(room(box6x4, [hole(100)])).base).toMatchObject({ deductedMm: 0, openings: [] });
    // Across the middle, a crown drawn as a line loses the full width.
    const line = measure(room(box6x4, [hole(2000)]), { baseboardHeightMm: 100, crown: { topMm: 2500 } });
    expect(Math.abs(line.crown.deductedMm - 1000)).toBeLessThan(5);
    // At an internal seam the circle still spans over 998 mm. Its outside tangent takes nothing.
    const crown = (topMm: number) => measure(room(box6x4, [hole(2000)]), { baseboardHeightMm: 100, crown: { topMm } }).crown;
    expect(Math.abs(crown(2524.56).deductedMm - 1000)).toBeLessThan(5);
    expect(crown(2000)).toMatchObject({ deductedMm: 0, openings: [] });
  });

  it("clips an opening at the corner, and gives each room only its part of a shared wall", () => {
    const corner = measure(room(box6x4, [opening("c", "w-s", 300, 1000, 2100)]));
    // The opening runs from -200 to 800 along the wall; the room's face starts at 100.
    expect(corner.base.deductedMm).toBeCloseTo(700, 6);
    const split = [...box6x4, wall("mid", { x: 3000, y: 0 }, { x: 3000, y: 4000 })];
    const west = measure(room(split, [opening("e", "w-s", 4500, 900, 2100)], { x: 1000, y: 2000 }));
    expect(west.base).toMatchObject({ grossMm: 13200, deductedMm: 0 });
  });

  it("follows a curve drawn as short walls, facet by facet", () => {
    const arc = Array.from({ length: 9 }, (_, i) => ({ x: 3000 + 3000 * Math.cos((Math.PI * i) / 8), y: 4000 + 3000 * Math.sin((Math.PI * i) / 8) }));
    const curved = arc.slice(1).map((p, i) => wall(`arc-${i}`, arc[i] as Vec2, p));
    const { base } = measure(room([...box6x4.filter((w) => w.id !== "w-n"), ...curved]));
    // Three straight inside faces, and a half circle at the inside face radius.
    const facets = 8 * 2 * 2900 * Math.sin(Math.PI / 16);
    expect(base.netMm).toBeGreaterThan(5800 + 2 * 3900 + facets - 60);
    expect(base.netMm).toBeLessThan(5800 + 2 * 3900 + Math.PI * 2900 + 60);
    expect(base.sourceIds).toHaveLength(11);
  });

  it("leaves out a separation line and reports its length", () => {
    const line = { id: "sep", kind: "space_separator", version: 1, authoredRev: {}, partition: { level: "Level 1", zone: "A", discipline: "architecture" }, levelId: "L1", start: { x: 3000, y: 0 }, end: { x: 3000, y: 4000 } } as unknown as BimElement;
    const { base, virtualMm } = measure(room([...box6x4, line], [], { x: 1000, y: 2000 }));
    expect(virtualMm).toBeCloseTo(3800, 0);
    expect(base.netMm).toBeCloseTo(2900 * 2 + 3800, 0);
    expect(base.sourceIds).not.toContain("sep");
  });

  it("withholds the net when an opening has no usable size", () => {
    const { base, crown } = measure(room(box6x4, [opening("bad", "w-s", 2000, 0, 2100)]));
    expect(base).toMatchObject({ grossMm: 19200, netMm: null, issues: [{ problem: "unknown_opening", elementIds: ["bad"] }] });
    expect(crown.netMm).toBeNull();
  });

  it("withholds the net only where a door of unknown height could cut the shared wall", () => {
    const split = [...box6x4, wall("mid", { x: 3000, y: 0 }, { x: 3000, y: 4000 })];
    const west = (door: BimElement) => measure(room(split, [door], { x: 1000, y: 2000 })).base;
    const unknown = { netMm: null, issues: [{ problem: "unknown_opening", elementIds: ["d"] }] };
    // This face ends at 2900 mm. The first door reaches 350 mm into it.
    expect(west(opening("d", "w-s", 3000, 900, 0))).toMatchObject(unknown);
    const beyond = opening("d", "w-s", 3400, 900, 0);
    expect(west({ ...beyond, values: { "opening.cut_start_mm": 100 } } as BimElement)).toMatchObject(unknown);
    expect(west(opening("d", "w-s", 4500, 900, 0))).toMatchObject({ netMm: 13200, issues: [] });
  });

  it("leaves out a wall that stops below the crown, and says so", () => {
    const { base, crown } = measure(room(box6x4.map((w) => (w.id === "w-e" ? ({ ...w, height: 1200 } as BimElement) : w))));
    expect(base.netMm).toBe(19200);
    expect(crown).toMatchObject({ grossMm: 15400, netMm: 15400, issues: [{ problem: "wall_misses_trim", elementIds: ["w-e"], lengthMm: 3800 }] });
  });

  it("reads both sides of a step in the wall's height", () => {
    const at = (atMm: number, topMm: number, baseMm = 0) => ({ atMm, baseMm, topMm });
    const south = (bodyProfile: readonly unknown[]) => measure(room(box6x4.map((w) => (w.id === "w-s" ? ({ ...w, bodyProfile } as BimElement) : w))));
    const misses = { grossMm: 13400, issues: [{ problem: "wall_misses_trim", elementIds: ["w-s"], lengthMm: 5800 }] };
    // Down to 2,000 mm at a step, and back up at the next: the low part is found from either side.
    expect(south([at(0, 3000), at(2000, 3000), at(2000, 2000), at(3000, 2000), at(3000, 3000), at(6000, 3000)]).crown).toMatchObject(misses);
    expect(south([at(0, 3000), at(5899.5, 3000), at(5899.5, 2000), at(6000, 2000)]).crown).toMatchObject(misses);
    // A step at the room's corner leaves its low side out of the room.
    expect(south([at(0, 2000), at(100, 2000), at(100, 3000), at(6000, 3000)]).crown).toMatchObject({ grossMm: 19200, issues: [] });
    expect(south([at(0, 3000), at(5900, 3000), at(5900, 2000), at(6000, 2000)]).crown).toMatchObject({ grossMm: 19200, issues: [] });
  });

  it("gives the unbroken pieces between corners and openings, in order round the room", () => {
    const { base, crown } = measure(room(box6x4, [opening("d", "w-s", 2000, 900, 2100)]));
    // The south face runs 100 to 5900. The door takes 1550 to 2450.
    const south = base.pieces.filter((p) => p.hostId === "w-s");
    expect(south.map((p) => p.lengthMm).sort((a, b) => a - b)).toEqual([1450, 3450]);
    expect(south.map((p) => [Math.min(p.start.x, p.end.x), Math.max(p.start.x, p.end.x)]).sort((a, b) => a[0]! - b[0]!)).toEqual([[100, 1550], [2450, 5900]]);
    expect(base.pieces.reduce((sum, p) => sum + p.lengthMm, 0)).toBeCloseTo(base.netMm ?? NaN, 6);
    expect(crown.pieces.map((p) => p.lengthMm)).toEqual(expect.arrayContaining([5800, 3800]));
    // Each starts where the last ended, unless an opening lies between.
    crown.pieces.forEach((p, i) => { const q = crown.pieces[(i + 1) % 4]!; expect(Math.hypot(q.start.x - p.end.x, q.start.y - p.end.y)).toBeLessThan(1); });
  });

  it("counts the short edge where a thicker wall steps into the room", () => {
    const walls = [
      wall("thin", { x: 0, y: 0 }, { x: 3000, y: 0 }), { ...wall("thick", { x: 3000, y: 0 }, { x: 6000, y: 0 }), thickness: 300 } as BimElement,
      ...box6x4.filter((w) => w.id !== "w-s"),
    ];
    const { base } = measure(room(walls));
    // The faces are 50 mm apart, and that step gets a piece too.
    expect(base.pieces.map((p) => Math.round(p.lengthMm))).toContain(50);
    expect(base.pieces.reduce((sum, p) => sum + p.lengthMm, 0)).toBeCloseTo(base.netMm ?? NaN, 6);
  });

  it("gives no pieces for an edge whose opening isn't known", () => {
    const { base } = measure(room(box6x4, [opening("bad", "w-s", 2000, 0, 2100)]));
    expect(base.pieces.map((p) => p.hostId)).not.toContain("w-s");
  });

  it("names rooms it can't measure, and refuses bad heights", () => {
    const model = room(box6x4);
    const drawn = { ...model.elements["s-1"], id: "s-2", bounds: { kind: "outline", outline: [] } } as unknown as BimElement;
    const elements = { ...model.elements, "s-2": drawn };
    expect(run(() => roomTrimTakeoff(elements, { ...BOTH, spaceIds: ["s-2", "nope"] }))).toEqual({
      rooms: [],
      notMeasured: [{ spaceId: "nope", reason: "not_found" }, { spaceId: "s-2", reason: "no_wall_edges" }],
    });
    // A drawn room is named, as the wall finishes name it, whether asked for or not.
    const sketch = { id: "r-1", kind: "room", number: "9", name: "Sketch" } as unknown as BimElement;
    expect(roomTrimTakeoff({ ...model.elements, "r-1": sketch }, BOTH).notMeasured).toEqual([{ spaceId: "r-1", reason: "no_wall_edges" }]);
    expect(roomTrimTakeoff({ ...model.elements, "r-1": sketch }, { ...BOTH, spaceIds: ["r-1"] })).toEqual({ rooms: [], notMeasured: [{ spaceId: "r-1", reason: "no_wall_edges" }] });
    expect(() => roomTrimTakeoff(elements, {})).toThrow("baseboard height, a crown, or both");
    expect(() => roomTrimTakeoff(elements, { baseboardHeightMm: 0 })).toThrow("more than 0");
    expect(() => roomTrimTakeoff(elements, { crown: { topMm: 50, heightMm: 90 } })).toThrow("above the floor");
  });
});
