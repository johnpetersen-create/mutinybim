/**
 * @jest-environment node
 *
 * A sloped side branch off a vertical riser that ends on a fixture's
 * side-facing connector (a 1¼" trap arm off a 2" riser to a lavatory's
 * waste). The riser has no one height of its own, so a branch with no height
 * takes the connector's, and the drain's fall slides the tee down the riser.
 * Before this, leaving the height out was refused ("runs straight up and
 * down … give the branch its height") while a height off the connector's was
 * refused with "or leave out elevation_ft": each refusal sent the caller to
 * the other.
 */
import { asElementId, portInfo, type Command, type RunSegment } from "../src";
import { FT, IN, K15Model, LAV, PVC, SAN } from "./k15-fixtures";

/** A lavatory with its waste facing +y at (0, 0), and a 2" riser 4 ft in front of it. */
function site(): { m: K15Model; waste: { x: number; y: number; z: number } } {
  const m = new K15Model();
  m.place("lav", LAV, 0, 0, 0, "LAV-1");
  m.ok({ type: "route_run", idPrefix: "riser", levelId: "lvl-1", domain: "pipe", size: PVC(2), elevationMm: 0, system: SAN, points: [{ x: 0, y: 4 * FT }, { x: 0, y: 4 * FT, elevationMm: 8 * FT }] });
  const info = portInfo(m.head.elements, { elementId: asElementId("lav"), port: "waste" });
  if (!info) throw new Error("the lavatory has no waste connector");
  expect(info.direction).toEqual({ x: 0, y: 1, z: 0 });
  return { m, waste: info.position };
}

const riser = (m: K15Model): RunSegment => {
  const found = m.segs("riser-").find((s) => Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y) < 0.01);
  if (!found) throw new Error("no riser");
  return found;
};

const arm = (overrides: Partial<Extract<Command, { type: "route_run" }>> = {}, riserId = "riser-s1"): Extract<Command, { type: "route_run" }> => ({
  type: "route_run",
  idPrefix: "arm",
  levelId: "lvl-1",
  domain: "pipe",
  size: PVC(1.25),
  system: SAN,
  points: [{ x: 0, y: 4 * FT }, { x: 0, y: 0 }],
  from: { kind: "run_branch", segmentId: riserId },
  to: { kind: "part", partId: "lav", connectorId: "waste" },
  ...overrides,
});

describe("a sloped side branch off a vertical riser to a fixture's connector", () => {
  it("with no height takes the connector's, and the tee sits below it by the drain's fall", () => {
    const { m, waste } = site();
    m.ok(arm({}, riser(m).id));
    expect(m.part("lav").links?.waste?.elementId).toMatch(/^arm-s/);
    const legs = m.segs("arm-");
    expect(legs.length).toBeGreaterThan(0);
    // Meets the waste at its height.
    const atWaste = legs.find((s) => Math.hypot(s.end.x - waste.x, s.end.y - waste.y) < 1 || Math.hypot(s.start.x - waste.x, s.start.y - waste.y) < 1);
    if (!atWaste) throw new Error("no leg meets the waste");
    const wasteEnd = Math.hypot(atWaste.end.x - waste.x, atWaste.end.y - waste.y) < 1 ? atWaste.end : atWaste.start;
    expect(wasteEnd.z).toBeCloseTo(waste.z, 1);
    // Every level leg falls towards the riser at the system's 1/4" per ft.
    for (const s of legs) {
      const plan = Math.hypot(s.end.x - s.start.x, s.end.y - s.start.y);
      if (plan < 1) continue;
      const nearRiser = Math.abs(s.start.y - 4 * FT) < Math.abs(s.end.y - 4 * FT) ? s.start : s.end;
      const nearLav = nearRiser === s.start ? s.end : s.start;
      expect((nearLav.z - nearRiser.z) / (plan / FT)).toBeCloseTo(0.25 * IN, 1);
    }
    // The tee on the riser is lower than the waste: the fall over the arm's plan length.
    const tee = m.takeoffsOn(riser(m).id);
    expect(tee).toHaveLength(1);
    const teeZ = Math.min(...legs.flatMap((s) => [s.start.z, s.end.z]));
    expect(teeZ).toBeLessThan(waste.z);
    expect(waste.z - teeZ).toBeGreaterThan(0.5 * IN);
    expect(waste.z - teeZ).toBeLessThan(1.25 * IN);
  });

  it("refuses a drawn tee that leaves no fall and still grades a free tee", () => {
    const { m, waste } = site();
    const stack = riser(m);
    const join = { type: "connect_into" as const, from: [{ elementId: "lav", port: "waste" }], into: stack.id, idPrefix: "arm" };
    const axis = { x: 0, y: 4 * FT };
    expect(m.refused({ ...join, points: [{ ...axis, elevationMm: waste.z }] })).toMatch(/Sloped at/);
    expect(m.takeoffsOn(stack.id)).toEqual([]);
    m.ok({ ...join, points: [axis] });
    // The default fall is 1/4 inch per foot for this 1¼ inch drain.
    const fall = (axis.y - waste.y) * 0.25 / 12;
    expect(m.takeoffsOn(stack.id)[0]?.position.z).toBeCloseTo(waste.z - fall, 2);
  });

  it("with exactly the connector's height routes the same as with none", () => {
    const a = site();
    a.m.ok(arm({}, riser(a.m).id));
    const b = site();
    b.m.ok(arm({ elevationMm: b.waste.z }, riser(b.m).id));
    const shape = (m: K15Model) => m.segs("arm-").map((s) => [s.start, s.end]);
    expect(shape(a.m)).toEqual(shape(b.m));
  });

  it("with a height off the connector's is refused, and the leave-it-out it suggests then routes", () => {
    const { m, waste } = site();
    const id = riser(m).id;
    const message = m.refused(arm({ elevationMm: waste.z + 1.25 * IN }, id));
    expect(message).toMatch(/route at that height to meet it/);
    expect(message).toMatch(/leave the height out/);
    expect(message).not.toMatch(/elevation_ft/);
    m.ok(arm({}, id));
  });

  it("with nothing at its far end still asks for a height, and offers ending it on a connector", () => {
    const { m } = site();
    const message = m.refused(arm({ to: undefined, points: [{ x: 0, y: 4 * FT }, { x: 0, y: 2 * FT }] }, riser(m).id));
    expect(message).toMatch(/runs straight up and down/);
    expect(message).toMatch(/end it on a connector or open end/);
  });
});

describe("no refusal suggests leaving the height out when that is refused too", () => {
  it("does not offer to omit the route height when a waypoint controls the end height", () => {
    const { m, waste } = site();
    const points = [{ x: 0, y: 4 * FT }, { x: 0, y: 2 * FT, elevationMm: waste.z + 300 }, { x: 0, y: 0 }];
    const id = riser(m).id;
    for (const command of [arm({ points, elevationMm: waste.z }, id), arm({ points }, id)]) {
      const message = m.refused(command);
      expect(message).toMatch(/last height change/);
      expect(message).not.toMatch(/leave the height out/);
    }
  });

  it("a connector at the other end at a different height: the hint is withheld (leaving it out would take the start's height)", () => {
    const m = new K15Model();
    m.place("lav", LAV, 0, 0, 0, "LAV-1");
    // An open pipe end 300 mm below the waste, 4 ft in front of it, pointing back at it.
    m.ok({ type: "route_run", idPrefix: "stub", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), elevationMm: 300, system: SAN, slopeInPerFt: 0.25, points: [{ x: 0, y: 8 * FT }, { x: 0, y: 4 * FT }] });
    const stub = m.seg("stub-s1");
    const command: Command = { type: "route_run", idPrefix: "arm", levelId: "lvl-1", domain: "pipe", size: PVC(1.25), system: SAN, pumped: true, elevationMm: stub.end.z, points: [{ x: 0, y: 4 * FT }, { x: 0, y: 0 }], from: { kind: "run_end", elementId: stub.id, port: "end" }, to: { kind: "part", partId: "lav", connectorId: "waste" } };
    const message = m.refused(command);
    expect(message).toMatch(/route at that height to meet it/);
    expect(message).not.toMatch(/leave the height out/);
  });
});
