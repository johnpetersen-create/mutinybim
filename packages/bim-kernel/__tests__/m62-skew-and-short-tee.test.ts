/**
 * @jest-environment node
 *
 * Idea #62 (snap-and-connect within a tolerance), first step: a branch that
 * stops 30 mm short of a main joins it with one takeoff, and a leg drawn a
 * hair off square (1 mm over 475 mm, 0.12°) is refused with both the angle
 * and the sideways miss in the words, so the person knows which point to
 * move and by how much.
 */
import { executeCommand, validateModel } from "../src";
import { COPPER, CW, K15Model, SA } from "./k15-fixtures";

function metric(): K15Model {
  const m = new K15Model();
  m.head = { ...m.head, settings: { ...m.head.settings, unitSystem: "metric" } };
  return m;
}

describe("a branch 30 mm short of a main", () => {
  it("continues onto the main's side with one takeoff, in one edit", () => {
    const m = metric();
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 2700, system: CW, points: [{ x: 0, y: 1000 }, { x: 3000, y: 1000 }] });
    // Its open end is 30 mm short of the main's centreline.
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: COPPER(1), elevationMm: 2700, system: CW, points: [{ x: 1500, y: 0 }, { x: 1500, y: 970 }] });
    const before = m.log.length;
    const said = executeCommand(m.head, { type: "stretch_to_side", from: { elementId: "br-s1", port: "end" }, onto: "main-s1", idPrefix: "tap" });
    expect(said.ok && (said.summary ?? []).join(" ")).toContain("the end was 30 mm short of it");
    m.ok({ type: "stretch_to_side", from: { elementId: "br-s1", port: "end" }, onto: "main-s1", idPrefix: "tap" });
    expect(m.log.length).toBe(before + 1);
    // Still one straight line from the branch's start to the main's centreline.
    const branch = m.segs().filter((s) => s.id.startsWith("br") || s.id.startsWith("tap"));
    expect(Math.min(...branch.map((s) => Math.min(s.start.y, s.end.y)))).toBeCloseTo(0, 3);
    expect(Math.max(...branch.map((s) => Math.max(s.start.y, s.end.y)))).toBeCloseTo(1000, 3);
    for (const s of branch) expect([s.start.x, s.end.x]).toEqual([1500, 1500]);
    const takeoffs = m.fits().filter((f) => f.host !== undefined);
    expect(takeoffs).toHaveLength(1);
    expect(m.seg("br-s1").links.end).toBeDefined();
    expect(validateModel(m.head)).toEqual([]);
  });

  it.each([149.5, 149.8, 150])("joins a gap of %s mm at the minimum straight threshold", (gap) => {
    const m = metric();
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 2700, system: CW, points: [{ x: 0, y: 1000 }, { x: 3000, y: 1000 }] });
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: COPPER(1), elevationMm: 2700, system: CW, points: [{ x: 1500, y: 0 }, { x: 1500, y: 1000 - gap }] });
    m.ok({ type: "stretch_to_side", from: { elementId: "br-s1", port: "end" }, onto: "main-s1", idPrefix: "tap" });
    expect(m.seg("br-s1").end.y).toBeLessThanOrEqual(850);
    if (gap === 150) expect(m.seg("br-s1").end.y).toBe(850);
    expect(m.fits().filter((f) => f.host !== undefined)).toHaveLength(1);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("can continue the start port without moving the branch's far end", () => {
    const m = metric();
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "pipe", size: COPPER(2), elevationMm: 2700, system: CW, points: [{ x: 0, y: 1000 }, { x: 3000, y: 1000 }] });
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: COPPER(1), elevationMm: 2700, system: CW, points: [{ x: 1500, y: 970 }, { x: 1500, y: 0 }] });
    const far = m.seg("br-s1").end;
    m.ok({ type: "stretch_to_side", from: { elementId: "br-s1", port: "start" }, onto: "main-s1", idPrefix: "tap" });
    expect(m.seg("br-s1").end).toEqual(far);
    expect(m.seg("br-s1").links.start).toBeDefined();
    expect(m.fits().filter((f) => f.host !== undefined)).toHaveLength(1);
    expect(validateModel(m.head)).toEqual([]);
  });

  it("does not leave the branch shortened if the takeoff is refused", () => {
    const m = metric();
    m.ok({ type: "route_run", idPrefix: "main", levelId: "lvl-1", domain: "duct", size: { shape: "round", diameter: 150 }, elevationMm: 2700, system: SA, points: [{ x: 0, y: 1000 }, { x: 3000, y: 1000 }] });
    m.ok({ type: "route_run", idPrefix: "br", levelId: "lvl-1", domain: "pipe", size: COPPER(1), elevationMm: 2700, system: CW, points: [{ x: 1500, y: 0 }, { x: 1500, y: 970 }] });
    const before = m.head;
    expect(m.refused({ type: "stretch_to_side", from: { elementId: "br-s1", port: "end" }, onto: "main-s1", idPrefix: "tap" })).toContain("can't tap into");
    expect(m.head).toBe(before);
    expect(m.seg("br-s1").end.y).toBe(970);
    expect(m.fits()).toHaveLength(0);
  });
});

describe("a leg a hair off square", () => {
  it("is refused with the angle and the sideways miss: 0.12° and 1 mm over 475 mm", () => {
    const m = metric();
    const message = m.refused({ type: "route_run", idPrefix: "skew", levelId: "lvl-1", domain: "pipe", size: COPPER(1), elevationMm: 2700, system: CW, points: [{ x: 0, y: 0 }, { x: 1, y: 475 }] });
    expect(message).toContain("0.12°");
    expect(message).toContain("1 mm off that line over 475 mm");
    expect(message).toContain("line its points up on 90°");
  });

  it("writes the miss in inches in a feet-and-inches model", () => {
    const m = new K15Model();
    const message = m.refused({ type: "route_run", idPrefix: "skew", levelId: "lvl-1", domain: "pipe", size: COPPER(1), elevationMm: 2700, system: CW, points: [{ x: 0, y: 0 }, { x: 1, y: 475 }] });
    expect(message).toContain("0.12°");
    expect(message).toContain(`0.039" off that line over 1'-6 11/16"`);
  });

  it("a leg well off square keeps the short words (no miss to report)", () => {
    const m = metric();
    const message = m.refused({ type: "route_run", idPrefix: "skew", levelId: "lvl-1", domain: "pipe", size: COPPER(1), elevationMm: 2700, system: CW, points: [{ x: 0, y: 0 }, { x: 300, y: 475 }] });
    expect(message).toMatch(/Leg 1 runs at 58°;/);
    expect(message).not.toContain("off that line");
  });
});
