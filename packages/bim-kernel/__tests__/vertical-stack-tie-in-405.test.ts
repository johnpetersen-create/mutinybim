/**
 * @jest-environment node
 *
 * Joining a vertical stack (#405). A branch is measured from the stack's centreline, and one drawn from its face is the
 * same branch. An end that stops on the centreline, or too near it for the fitting, has its own pipe cut back. A branch
 * too near another fitting is refused, with the fitting, the heights and the spacing it needs.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { validateModel, type Command, type RunFitting, type RunSegment } from "../src";
import { odOf } from "../src/routing/pipe/geometry";
import { K15Model } from "./k15-fixtures";

installFirstPartyAddOns();

const FT = 304.8;
const IN = 25.4;
const pipe = (nominalIn: number, material: "pvc" | "copper" | "steel") => ({ shape: "pipe" as const, nominalMm: nominalIn * IN, material });
const SERVICES = {
  sanitary: { kind: "sanitary" as const, domain: "pipe" as const, stack: pipe(4, "pvc"), branch: pipe(2, "pvc") },
  "cold water": { kind: "domestic_cold_water" as const, domain: "pipe" as const, stack: pipe(2, "copper"), branch: pipe(1, "copper") },
  "chilled water": { kind: "chilled_water_supply" as const, domain: "pipe" as const, stack: pipe(4, "steel"), branch: pipe(2, "steel") },
  duct: { kind: "supply_air" as const, domain: "duct" as const, stack: { shape: "round" as const, diameter: 304.8 }, branch: { shape: "round" as const, diameter: 203.2 } },
};
type Service = keyof typeof SERVICES;
const EVERY = Object.keys(SERVICES) as Service[];
const PIPES = EVERY.filter((s) => s !== "duct");

const run = (service: Service) => ({ type: "route_run" as const, levelId: "lvl-1", domain: SERVICES[service].domain, system: { id: "s", kind: SERVICES[service].kind, name: "Service" } });
/** A stack at the origin from 12 ft down to 2 ft, turning away along x at its foot. */
function stacked(service: Service): K15Model {
  const m = new K15Model();
  m.ok({ ...run(service), size: SERVICES[service].stack, idPrefix: "stack", elevationMm: 12 * FT, points: [{ x: 0, y: 0 }, { x: 0, y: 0, elevationMm: 2 * FT }, { x: 10 * FT, y: 0 }] });
  return m;
}
const upright = (m: K15Model) => {
  const found = m.segs("stack-").find((s) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) < 1);
  if (!found) throw new Error("no stack");
  return found;
};
const off = (m: K15Model, service: Service, from: { x: number; y: number }, to: { x: number; y: number }, height: number, idPrefix = "branch"): Command => ({
  ...run(service), size: SERVICES[service].branch, idPrefix, elevationMm: height * FT, from: { kind: "run_branch", segmentId: upright(m).id }, points: [from, to],
});
const takeoffs = (m: K15Model) => m.takeoffsOn(upright(m).id) as readonly RunFitting[];

describe.each(EVERY)("a %s branch drawn off a stack", (service) => {
  it("is the same branch from the centreline as from the face it leaves", () => {
    const { stack } = SERVICES[service];
    const face = odOf(stack) / 2;
    const placed = [0, 5, face].map((y) => {
      const m = stacked(service);
      m.ok(off(m, service, { x: 0, y }, { x: 0, y: 5 * FT }, 7));
      expect(validateModel(m.head)).toEqual([]);
      return [takeoffs(m).map((f) => [f.family, f.host]), m.segs("branch-").map((s) => [s.start, s.end])];
    });
    expect(placed[1]).toEqual(placed[0]);
    expect(placed[2]).toEqual(placed[0]);
  });

  it("is refused from a point beside the centre, which would turn it, and changes nothing", () => {
    const m = stacked(service);
    const kept = JSON.stringify(m.head.elements);
    for (const from of [{ x: 20, y: 0 }, { x: 0, y: -20 }, { x: 0, y: 400 }]) {
      expect(m.refused(off(m, service, from, { x: 0, y: 5 * FT }, 7))).toContain("starts on its centreline (0, 0)");
    }
    expect(JSON.stringify(m.head.elements)).toBe(kept);
  });
});

describe.each(EVERY)("a loose %s end near a stack", (service) => {
  it.each([0, 0.5, 2, 4, 6, 12, 36])("joins from %d in. off the centreline, and moves only its own pipe", (inches) => {
    const m = stacked(service);
    m.ok({ ...run(service), size: SERVICES[service].branch, idPrefix: "loose", elevationMm: 7 * FT, points: [{ x: 0, y: 8 * FT }, { x: 0, y: inches * IN }] });
    const before = upright(m);
    const far = (m.el("loose-s1") as RunSegment).start;
    const saved = m.ok({ type: "connect_into", from: [{ elementId: "loose-s1", port: "end" }], into: upright(m).id, idPrefix: "join" });
    expect(validateModel(m.head)).toEqual([]);
    expect(takeoffs(m)).toHaveLength(1);
    expect([upright(m).start, upright(m).end]).toEqual([before.start, before.end]);
    expect((m.el("loose-s1") as RunSegment).start).toEqual(far);
    m.ok({ type: "undo", revision: saved.revision });
    expect(takeoffs(m)).toHaveLength(0);
    expect((m.el("loose-s1") as RunSegment).end.y).toBeCloseTo(inches * IN, 3);
  });
});

describe.each(PIPES)("spacing on a %s stack", (service) => {
  it("takes several branches clear of each other, and undoes one at a time", () => {
    const m = stacked(service);
    m.ok(off(m, service, { x: 0, y: 0 }, { x: 0, y: 5 * FT }, 6, "one"));
    m.ok(off(m, service, { x: 0, y: 0 }, { x: 5 * FT, y: 0 }, 7, "two"));
    const saved = m.ok(off(m, service, { x: 0, y: 0 }, { x: 0, y: 5 * FT }, 8, "three"));
    expect(validateModel(m.head)).toEqual([]);
    expect(takeoffs(m)).toHaveLength(3);
    m.ok({ type: "undo", revision: saved.revision });
    expect(takeoffs(m)).toHaveLength(2);
  });

  it("names both heights and the spacing needed when two would overlap", () => {
    const m = stacked(service);
    m.ok(off(m, service, { x: 0, y: 0 }, { x: 0, y: 5 * FT }, 7, "one"));
    const kept = JSON.stringify(m.head.elements);
    const refused = m.refused(off(m, service, { x: 0, y: 0 }, { x: 5 * FT, y: 0 }, 7 + 1 / 12, "two"));
    expect(refused).toMatch(/at a height of (6|7)'-.* at a height of (6|7)'-.* overlap on the/);
    const needs = /centres need at least 0'-(\d+)(?: (\d+)\/(\d+))?" between them/.exec(refused);
    if (!needs) throw new Error(refused);
    expect(JSON.stringify(m.head.elements)).toBe(kept);
    // The spacing it gives is enough.
    m.ok(off(m, service, { x: 0, y: 0 }, { x: 5 * FT, y: 0 }, 7 + (Number(needs[1]) + Number(needs[2] ?? 0) / Number(needs[3] ?? 1)) / 12, "two"));
  });

  it("names the fitting at the foot of the stack and a height that clears it", () => {
    const m = stacked(service);
    const refused = m.refused(off(m, service, { x: 0, y: 0 }, { x: 0, y: 5 * FT }, 2.1));
    expect(refused).toMatch(/it runs into the fitting at the end, the .*(elbow|bend)/);
    const height = /at a height of (\d+)'-(\d+)(?: (\d+)\/(\d+))?"$/.exec(refused);
    if (!height) throw new Error(refused);
    const feet = Number(height[1]) + (Number(height[2]) + Number(height[3] ?? 0) / Number(height[4] ?? 1)) / 12;
    // A drain's takeoff sits lower than the branch's far end by its fall, so allow that much more.
    m.ok(off(m, service, { x: 0, y: 0 }, { x: 0, y: 5 * FT }, feet + (service === "sanitary" ? 1.25 / 12 : 0) + 1 / 192));
    expect(validateModel(m.head)).toEqual([]);
  });
});
