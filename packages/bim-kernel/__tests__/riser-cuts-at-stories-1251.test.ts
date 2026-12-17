/**
 * @jest-environment node
 *
 * #1251: `route_run` cut a vertical riser at every level line it passed,
 * datums included (a ceiling, a beam underside, a roof bearing). Each cut was
 * a segment end, so the takeoff end clearance (11 13/16" by default on duct)
 * kept a branch about a foot clear of every datum. Pieces were already filed
 * under building stories only (`floorForPiece`), so the cuts and the filing
 * disagreed. Now a riser is cut at building stories only, the same set
 * `floorForPiece` files under, and the datum names real projects use
 * ("U.S. 4TH FLOOR BEAM", "B.O.JOIST", "T.O. STEEL", "TOS") read as datums.
 *
 * Fails on main: the riser below is three pieces (cut at the beam datum and
 * at 4TH FLOOR), and the branch 6" above the datum is refused.
 */
import { DEFAULT_SETTINGS, LEVELS_BUILDING_STORY_FEATURE, floorForPiece, floorsBetween, isBuildingStoryLevel, levelsByHeight, planCommit, validateModel, withUpgradePolicy, type Command, type Level, type ModelState, type RunFitting, type RunSegment, type RunSize } from "../src";

const FT = 304.8;
const IN = 25.4;
const SA = { id: "sys-sa", kind: "supply_air" as const, name: "Supply Air 1" };
const ROUND10: RunSize = { shape: "round", diameter: 10 * IN };
const DATUM_FT = 12;
const STORY_FT = 14;

let k = 0;
function submit(model: ModelState, command: Command) {
  return withUpgradePolicy(() => true, () => submitAs(model, command));
}
function submitAs(model: ModelState, command: Command) {
  return planCommit(model, [], { idempotencyKey: `r1251-${++k}`, baseRevision: model.revision, actor: { id: "avery", name: "Avery", kind: "human" }, command }, () => "2026-12-17T00:00:00.000Z");
}
function ok(model: ModelState, command: Command): ModelState {
  const d = submit(model, command);
  if (!d.ok) throw new Error(`${command.type}: ${d.error.message}`);
  return d.model;
}
function refused(model: ModelState, command: Command): string {
  const d = submit(model, command);
  if (d.ok) throw new Error(`${command.type} was expected to be refused`);
  return d.error.message;
}
const segs = (m: ModelState) => Object.values(m.elements).filter((e): e is RunSegment => e.kind === "run_segment");
const fits = (m: ModelState) => Object.values(m.elements).filter((e): e is RunFitting => e.kind === "run_fitting");
const plumb = (s: RunSegment) => Math.abs(s.start.x - s.end.x) < 1 && Math.abs(s.start.y - s.end.y) < 1 && Math.abs(s.start.z - s.end.z) > 1;

/** 3RD FLOOR at 0, the 4th floor beam underside at 12', 4TH FLOOR at 14'. */
function floors(datum = "U.S. 4TH FLOOR BEAM", buildingStory?: boolean): ModelState {
  let m: ModelState = { modelId: "r1251", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = ok(m, { type: "create_level", levelId: "lvl-3", name: "3RD FLOOR", elevationMm: 0 });
  m = ok(m, { type: "create_level", levelId: "lvl-us4", name: datum, elevationMm: DATUM_FT * FT, ...(buildingStory !== undefined ? { buildingStory } : {}) });
  return ok(m, { type: "create_level", levelId: "lvl-4", name: "4TH FLOOR", elevationMm: STORY_FT * FT });
}

/** A supply duct on 3RD FLOOR at 9' that rises at x = 10' through the beam datum and 4TH FLOOR to 18', then runs on. */
function riser(m: ModelState): ModelState {
  return ok(m, {
    type: "route_run", idPrefix: "R", levelId: "lvl-3", domain: "duct", size: ROUND10, elevationMm: 9 * FT, system: SA, riseStyle: "vertical",
    points: [{ x: 0, y: 0 }, { x: 10 * FT, y: 0 }, { x: 10 * FT, y: 0, elevationMm: 18 * FT }, { x: 20 * FT, y: 0 }],
  });
}

/** A branch off the riser's side, 6" above the datum, running out 6' in plan. */
function branch(hostId: string): Command {
  return {
    type: "route_run", idPrefix: "B", levelId: "lvl-3", domain: "duct", size: { shape: "round", diameter: 6 * IN }, elevationMm: DATUM_FT * FT + 6 * IN, system: SA,
    from: { kind: "run_branch", segmentId: hostId }, points: [{ x: 10 * FT, y: 0 }, { x: 10 * FT, y: 6 * FT }],
  };
}

describe("#1251 a riser is cut at building stories, never at a datum level", () => {
  it("a riser routed through a \"U.S. 4TH FLOOR BEAM\" datum is one piece through it, cut only at 4TH FLOOR", () => {
    const m = riser(floors());
    const risers = segs(m).filter(plumb).sort((a, b) => Math.min(a.start.z, a.end.z) - Math.min(b.start.z, b.end.z));
    expect(risers).toHaveLength(2);
    const [low, high] = risers;
    // No piece ends at the datum.
    for (const s of risers) for (const z of [s.start.z, s.end.z]) expect(Math.abs(z - DATUM_FT * FT)).toBeGreaterThan(1);
    expect(Math.min(low!.start.z, low!.end.z)).toBeLessThan(DATUM_FT * FT);
    expect(Math.max(low!.start.z, low!.end.z)).toBeCloseTo(STORY_FT * FT, 0);
    // Each piece is filed under the building story it runs through, the datum never.
    expect(low!.partition?.level).toBe("3RD FLOOR");
    expect(high!.partition?.level).toBe("4TH FLOOR");
    // The cut at 4TH FLOOR is a straight joint: no fitting between the two pieces.
    expect(Object.values(low!.links).some((l) => l?.elementId === high!.id)).toBe(true);
    expect(validateModel(m).filter((i) => i.elementIds.some((id) => id.startsWith("R-")))).toEqual([]);
  });

  it("a branch tapped 6\" above the datum is accepted", () => {
    const m = riser(floors());
    // The riser piece at the tap's height (on main, the short piece from the datum up to 4TH FLOOR).
    const at = DATUM_FT * FT + 6 * IN;
    const host = segs(m).filter(plumb).find((s) => Math.min(s.start.z, s.end.z) < at && Math.max(s.start.z, s.end.z) > at);
    if (!host) throw new Error("fixture: no riser piece at the tap");
    const after = ok(m, branch(host.id));
    const tap = fits(after).find((f) => f.host?.segmentId === host.id);
    expect(tap).toBeDefined();
    expect(tap!.host!.s).toBeGreaterThan(300);
    expect(validateModel(after).filter((i) => i.code === "outside_host")).toEqual([]);
  });

  it("still keeps a branch clear of the cut at a real story (4TH FLOOR)", () => {
    const m = riser(floors());
    const host = segs(m).filter(plumb).find((s) => Math.max(s.start.z, s.end.z) < STORY_FT * FT + 1);
    if (!host) throw new Error("fixture: no lower riser piece");
    const near = { ...branch(host.id), elevationMm: STORY_FT * FT - 6 * IN } as Command;
    expect(refused(m, near)).toMatch(/within .* of the end/);
  });

  it("an explicit buildingStory wins over the name: a datum-named level marked a story cuts the riser", () => {
    const m = riser(floors("U.S. 4TH FLOOR BEAM", true));
    expect(segs(m).filter(plumb)).toHaveLength(3);
    const story = riser(floors("Level 3A", false));
    expect(segs(story).filter(plumb)).toHaveLength(2);
  });

  it("floorsBetween and floorForPiece read the same set: stories, plus the run's own level", () => {
    const m = floors();
    const levels = levelsByHeight(m);
    const own = levels.find((l) => l.id === "lvl-3") as Level;
    expect(floorsBetween(levels, own, 9 * FT, 18 * FT).map((l) => l.name)).toEqual(["4TH FLOOR"]);
    expect(floorForPiece(levels, own, (DATUM_FT + 0.5) * FT).name).toBe("3RD FLOOR");
    // A run drawn on the datum itself is cut where it leaves it.
    const datum = levels.find((l) => l.id === "lvl-us4") as Level;
    expect(floorsBetween(levels, datum, 9 * FT, 13 * FT).map((l) => l.name)).toEqual(["U.S. 4TH FLOOR BEAM"]);
  });
});

describe("#1251 datum names", () => {
  it.each([
    "U.S. 4TH FLOOR BEAM", "B.O.JOIST", "B.O. JOIST", "T.O. STEEL", "TOS", "BOS", "TOS 2ND FLR", "U/S BEAM", "4TH FLR U.S.", "Truss Bearing",
    "Roof Bearing", "Metal Deck", "Joist Bearing", "Beam Underside", "Underside of Slab", "Top of Steel", "TO STEEL", "BO JOIST", "Ceiling", "Roof", "T.O. Parapet",
  ])("%s is a datum", (name) => {
    expect(isBuildingStoryLevel({ name })).toBe(false);
  });

  it.each([
    "Level 1", "Level 4", "LEVEL 02", "4th Floor", "4TH FLOOR", "Ground", "Basement", "Mezzanine", "Penthouse", "Pool Deck", "Observation Deck", "Tower B", "Bus Lobby",
    "Toscana", "Boston", "Studio", "Lot 3", "Auto Shop", "Top Floor", "US Bank Floor", "Upper Level", "Lower Level", "Bosque Level",
  ])("%s is a building story", (name) => {
    expect(isBuildingStoryLevel({ name })).toBe(true);
  });

  it("an explicit buildingStory always wins", () => {
    expect(isBuildingStoryLevel({ name: "U.S. 4TH FLOOR BEAM", buildingStory: true })).toBe(true);
    expect(isBuildingStoryLevel({ name: "Level 3", buildingStory: false })).toBe(false);
  });
});

describe("#1251 update_level marks a level a building story or a datum", () => {
  it("sets, clears and refuses a no-op", () => {
    let m = floors("Level 3A");
    m = ok(m, { type: "update_level", levelId: "lvl-us4", buildingStory: false });
    expect((m.elements["lvl-us4"] as Level).buildingStory).toBe(false);
    expect(refused(m, { type: "update_level", levelId: "lvl-us4", buildingStory: false })).toMatch(/already a datum/);
    // A riser routed now passes it uncut.
    expect(segs(riser(m)).filter(plumb)).toHaveLength(2);
    m = ok(m, { type: "update_level", levelId: "lvl-us4", buildingStory: null });
    expect("buildingStory" in (m.elements["lvl-us4"] as Level)).toBe(false);
    expect(segs(riser(m)).filter(plumb)).toHaveLength(3);
  });

  it("refuses in words when the server is too old to keep it", () => {
    const m = floors("Level 3A");
    const d = withUpgradePolicy((f) => f !== LEVELS_BUILDING_STORY_FEATURE, () => submitAs(m, { type: "update_level", levelId: "lvl-us4", buildingStory: false }));
    expect(d.ok).toBe(false);
    if (!d.ok) expect(d.error.message).toMatch(/older version/);
  });
});
