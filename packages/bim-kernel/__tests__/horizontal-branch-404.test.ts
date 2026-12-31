/**
 * @jest-environment node
 *
 * An end facing a level pipe at its own height, a few inches short of it, was told to go higher (#404). It joins the
 * side. One a little above or below joins on a 45° slope where square elbows have no room, and a drain that would
 * have to run uphill is refused with that reason.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { validateModel, type Command, type RunFitting } from "../src";
import { K15Model } from "./k15-fixtures";

installFirstPartyAddOns();

const FT = 304.8;
const SERVICES = {
  "cold water": { system: { id: "s", kind: "domestic_cold_water" as const, name: "Service" }, size: { shape: "pipe" as const, nominalMm: 50.8, material: "copper" as const } },
  "chilled water": { system: { id: "s", kind: "chilled_water_supply" as const, name: "Service" }, size: { shape: "pipe" as const, nominalMm: 50.8, material: "steel" as const } },
  sanitary: { system: { id: "s", kind: "sanitary" as const, name: "Service" }, size: { shape: "pipe" as const, nominalMm: 76.2, material: "pvc" as const } },
};
type Service = keyof typeof SERVICES;
const TRUNK_Z = 10;

/** A level trunk along x at 10 ft (a drain falls 1/4 in. per ft), and a branch whose open end is at `end` ft. */
function building(service: Service, start: readonly number[], end: readonly number[]): K15Model {
  const m = new K15Model();
  const run = { type: "route_run" as const, levelId: "lvl-1", domain: "pipe" as const, ...SERVICES[service] };
  m.ok({ ...run, idPrefix: "trunk", elevationMm: TRUNK_Z * FT, points: [{ x: 0, y: 0 }, { x: 40 * FT, y: 0 }], ...(service === "sanitary" ? { slopeInPerFt: 0.25 } : {}) });
  const point = ([x = 0, y = 0, z = 0]: readonly number[]) => ({ x: x * FT, y: y * FT, elevationMm: z * FT });
  m.ok({ ...run, idPrefix: "branch", elevationMm: (start[2] ?? 0) * FT, points: [point(start), point(end)] });
  return m;
}
const into = (over: Partial<Extract<Command, { type: "connect_into" }>> = {}): Command => ({ type: "connect_into", from: [{ elementId: "branch-s1", port: "end" }], into: "trunk-s1", idPrefix: "join", ...over });
const drag: Command = { type: "stretch_to_side", from: { elementId: "branch-s1", port: "end" }, onto: "trunk-s1", idPrefix: "join" };
const fittings = (m: K15Model) => Object.values(m.head.elements).filter((e): e is RunFitting => e.kind === "run_fitting");
const joinedOnce = (m: K15Model) => {
  expect(validateModel(m.head)).toEqual([]);
  expect(fittings(m).filter((f) => f.fittingType === "tee")).toHaveLength(1);
  expect((m.el("branch-s1") as { links: Record<string, unknown> }).links.end).toBeDefined();
};

describe.each(["cold water", "chilled water"] as const)("a %s branch at the trunk's height", (service) => {
  it.each([2, 4, 6, 8, 10, 12, 18])("joins the side from %i in. off the centreline, as dragging it there does", (inches) => {
    for (const command of [into(), drag]) {
      const m = building(service, [20, 10, TRUNK_Z], [20, inches / 12, TRUNK_Z]);
      m.ok(command);
      joinedOnce(m);
      expect(fittings(m)).toHaveLength(1);
    }
  });

  it.each([-1, 1])("joins on a 45° slope when it is 4 in. off the trunk's height (%i)", (side) => {
    for (const command of [into(), drag]) {
      const m = building(service, [20, 10, TRUNK_Z + side / 3], [20, 4, TRUNK_Z + side / 3]);
      m.ok(command);
      joinedOnce(m);
      expect(fittings(m).filter((f) => f.fittingType === "elbow").map((f) => Math.round(f.angleDeg ?? 90))).toEqual([45, 45]);
    }
  });

  it("keeps square elbows where they fit, above and below", () => {
    for (const side of [-2, 2]) {
      const m = building(service, [20, 10, TRUNK_Z + side], [20, 4, TRUNK_Z + side]);
      m.ok(into());
      joinedOnce(m);
      expect(fittings(m).filter((f) => f.fittingType === "elbow").map((f) => Math.round(f.angleDeg ?? 90))).toEqual([90, 90]);
    }
  });

  it("joins the top from straight above and the bottom from straight below", () => {
    for (const [from, to] of [[14, 12], [6, 8]] as const) {
      const m = building(service, [20, 0, from], [20, 0, to]);
      m.ok(into());
      joinedOnce(m);
    }
  });

  it("undoes in one step, and changes nothing when it is refused", () => {
    const m = building(service, [20, 10, TRUNK_Z], [20, 0.5, TRUNK_Z]);
    // An undo is a change of its own, so the record's version moves on; everything else is as it was.
    const own = () => { const { version: _version, ...rest } = m.el("branch-s1") as { version: number }; return rest; };
    const before = own();
    const saved = m.ok(into());
    m.ok({ type: "undo", revision: saved.revision });
    expect(m.head.elements["join-1-s1"]).toBeUndefined();
    expect(own()).toEqual(before);
    const tight = building(service, [20, 10, TRUNK_Z + 1 / 12], [20, 4, TRUNK_Z + 1 / 12]);
    const kept = JSON.stringify(tight.head.elements);
    tight.refused(into());
    expect(JSON.stringify(tight.head.elements)).toBe(kept);
  });
});

describe("a sanitary branch", () => {
  it("still joins from above", () => {
    const m = building("sanitary", [20, 10, 12], [20, 4, 12]);
    m.ok(into());
    expect(validateModel(m.head)).toEqual([]);
  });

  it("is told how close it is, not to go higher, when it faces the drain with no room for the drop", () => {
    const m = building("sanitary", [20, 10, TRUNK_Z], [20, 0.5, TRUNK_Z]);
    const refused = m.refused(into());
    expect(refused).toContain("too close for the fittings that height change takes");
    expect(refused).not.toContain("sits over");
  });

  it.each([["level, 2 ft below", [20, 10, 8], [20, 4, 8]], ["level, 1 ft below", [20, 10, 8.6], [20, 4, 8.6]], ["straight below", [20, 0, 6], [20, 0, 8]]] as const)("%s is refused because it would run uphill", (_name, start, end) => {
    const m = building("sanitary", start, end);
    const kept = JSON.stringify(m.head.elements);
    const refused = m.refused(into());
    expect(refused).toContain("a gravity branch can't run uphill");
    expect(refused).toContain("below the drain there");
    expect(JSON.stringify(m.head.elements)).toBe(kept);
  });
});

it("says how a drawn branch at another height can still join, and only what the service allows", () => {
  const off = (service: Service, z: number): Command => ({
    type: "route_run", levelId: "lvl-1", domain: "pipe", ...SERVICES[service], idPrefix: "new", elevationMm: z * FT,
    from: { kind: "run_branch", segmentId: "trunk-s1" }, points: [{ x: 10 * FT, y: 0 }, { x: 10 * FT, y: -8 * FT }],
  });
  const m = building("cold water", [20, 10, 14], [20, 4, 14]);
  expect(m.refused(off("cold water", 8))).toContain('or join its bottom (face: "bottom")');
  expect(m.refused(off("cold water", 12))).toContain('or join its top (face: "top")');
  const drain = building("sanitary", [20, 10, 14], [20, 4, 14]);
  expect(drain.refused(off("sanitary", 7))).not.toContain("bottom");
});
