/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, legalRunAngles, pipeTakeoffs, snapRouteWaypoint, validateModel, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";

installFirstPartyAddOns();
const FT = 304.8;
type Route = Extract<Command, { type: "route_run" }>;
const pvc = (inches: number) => ({ shape: "pipe" as const, nominalMm: inches * 25.4, material: "pvc" as const });
const exec = (m: ModelState, c: Command) => withUpgradePolicy(() => true, () => executeCommand(m, c));
const ok = (m: ModelState, c: Command): ModelState => {
  const r = exec(m, c);
  if (!r.ok) throw new Error(r.error.message);
  expect(validateModel(r.model)).toEqual([]);
  return r.model;
};
const base = ok({ modelId: "a", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { type: "create_level", levelId: "L", name: "L", elevationMm: 0 });
const O = { x: 0, y: 0 };
const polar = (o: { x: number; y: number }, feet: number, deg: number) => ({ x: o.x + feet * FT * Math.cos((deg * Math.PI) / 180), y: o.y + feet * FT * Math.sin((deg * Math.PI) / 180) });
const route = (kind: Route["system"]["kind"], idPrefix: string, points: Route["points"], more: Partial<Route> = {}): Command => ({
  type: "route_run", idPrefix, levelId: "L", domain: "pipe", system: { id: "s", kind, name: "S" }, size: pvc(2), elevationMm: 8 * FT, flow: "with_points", slopeInPerFt: 0.25, points, ...more });
const refused = (m: ModelState, c: Command) => {
  const r = exec(m, c);
  if (r.ok) throw new Error("expected a refusal");
  return r.error.message;
};
const families = (m: ModelState, prefix: string) => Object.values(m.elements).flatMap((e) => (e.kind === "run_fitting" && e.id.startsWith(prefix) ? [`${e.family}@${e.angleDeg ?? "-"}`] : []));

describe.each(["sanitary", "condensate"] as const)("%s drainage angles (#382)", (kind) => {
  const bent = (first: number, turn: number, legFt = 10) => {
    const p = polar(O, 10, first);
    return route(kind, "r", [O, p, polar(p, legFt, first + turn)]);
  };
  const trunk = ok(base, route(kind, "t", [O, polar(O, 40, 0)], { size: pvc(4) }));
  const joining = (deg: number, angleDeg?: number, id = "b", feet = 10): Command => {
    const on = polar(O, 20, 0);
    return route(kind, id, [polar(on, feet, deg), on], { to: { kind: "run_branch", segmentId: "t-s1", ...(angleDeg !== undefined ? { angleDeg } : {}) }, elevationMm: 8 * FT - 20 * 6.35 });
  };

  it("reaches a heading off the plan grid with a real bend, instead of two bends", () => {
    const m = ok(base, bent(45, 60));
    expect(families(m, "r")).toEqual(["dwv.sixth_bend@60"]);
    // The next leg is measured from the last, not from the first.
    const p1 = polar(O, 10, 45);
    const p2 = polar(p1, 10, 105);
    expect(families(ok(base, route(kind, "r", [O, p1, p2, polar(p2, 10, 127.5)])), "r")).toEqual(["dwv.sixth_bend@60", "dwv.sixteenth_bend@22.5"]);
  });

  it("refuses a plan turn no elbow makes, where it used to place a 22½° bend on a 30° turn", () => {
    expect(refused(base, bent(0, 30))).toBe("The turn at point 2 is 30°; this run's pipe elbows turn 22½°, 45°, 60° or 90°");
    expect(refused(base, bent(45, 15))).toMatch(/turn at point 2 is 15°/);
  });

  it("keeps routes already allowed, and the first leg's plan headings", () => {
    for (const [turn, family] of [[22.5, "dwv.sixteenth_bend@22.5"], [45, "dwv.eighth_bend@45"], [60, "dwv.sixth_bend@60"], [90, "dwv.quarter_bend_long_sweep@90"]] as const) expect(families(ok(base, bent(0, turn)), "r")).toEqual([family]);
    expect(refused(base, route(kind, "r", [O, polar(O, 10, 10)]))).toMatch(/^Leg 1 runs at 10°.*Any plan heading/);
  });

  it("joins straight into a wye or square, and with one bend into a wye", () => {
    expect(families(ok(trunk, joining(135)), "b")).toEqual(["dwv.wye@45"]);
    expect(families(ok(trunk, joining(90)), "b")).toEqual(["dwv.combo_wye_eighth@-"]);
    const on = polar(O, 20, 0);
    const bend = polar(on, 5, 135);
    const m = ok(trunk, route(kind, "b", [polar(bend, 6, 112.5), bend, on], { to: { kind: "run_branch", segmentId: "t-s1" }, elevationMm: 8 * FT - 20 * 6.35 + 11 * 6.35 }));
    expect(families(m, "b").sort()).toEqual(["dwv.sixteenth_bend@22.5", "dwv.wye@45"]);
  });

  it("names the takeoffs made when an angle has none, and never a 60° or 68° wye", () => {
    expect(pipeTakeoffs(kind, pvc(2)).map((t) => t.angleDeg)).toEqual([45, 90]);
    for (const deg of [112.5, 120]) for (const angle of [undefined, 180 - deg]) {
      const why = refused(trunk, joining(deg, angle));
      expect(why).toMatch(/through a wye \(45°\), its pipe heading back upstream, or square to the trunk/);
      expect(why).toMatch(/elbow/);
      expect(why).not.toMatch(/68°|wye \(60°\)/);
    }
  });

  it("refuses a branch that would flow back against the trunk", () => {
    expect(refused(trunk, joining(45))).toMatch(/has to head upstream/);
    expect(refused(trunk, joining(60))).toMatch(/at 60° to the trunk, heading downstream/);
  });

  it("refuses a leg shorter than its fittings need and leaves the model as it was", () => {
    const before = JSON.stringify(trunk);
    expect(refused(trunk, joining(135, undefined, "b", 0.2))).toMatch(/shortest|too short|need|long/i);
    expect(refused(base, bent(45, 60, 0.1))).toMatch(/shortest|too short|need|long/i);
    expect(JSON.stringify(trunk)).toBe(before);
  });
});

it("snaps the Route tool's next leg to what an elbow reaches from the last one", () => {
  const legal = legalRunAngles({ domain: "pipe", systemKind: "sanitary", size: pvc(2) });
  const next = snapRouteWaypoint({ from: O, raw: polar(O, 10, 104), legal, mode: "snap", gridMm: 0, incomingDir: { x: 1, y: 1 } });
  expect(next.headingDeg).toBeCloseTo(105, 3);
  // Water elbows turn 45° and 90° only, so nothing new appears there.
  const water = legalRunAngles({ domain: "pipe", systemKind: "domestic_cold_water", size: { ...pvc(2), material: "copper" } });
  expect(snapRouteWaypoint({ from: O, raw: polar(O, 10, 104), legal: water, mode: "snap", gridMm: 0, incomingDir: { x: 1, y: 1 } }).headingDeg).toBe(90);
});
