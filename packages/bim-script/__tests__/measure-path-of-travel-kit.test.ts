/**
 * @jest-environment node
 *
 * `building.measurePathOfTravel`: a route the caller gives, measured with the same exact check
 * `building.pathOfTravel` gives the routes it finds. The measure-path-of-travel example measures two marked
 * routes along a corridor past a cabinet.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, defineScript, runScript, sliceModel, units, type MeasurePathOfTravelResult, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { measureIn } from "@permitzip/bim-units";
import example from "../examples/measure-path-of-travel";

installFirstPartyAddOns();

async function run(model: ModelState, script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:measure-path-of-travel-kit" }));
}
const empty = (): ModelState => ({ modelId: "measure-path-of-travel-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });
const report = <T>(output: ScriptOutput, label: string): T => {
  if (output.kind !== "edits") throw new Error(`Script failed: ${JSON.stringify(output)}`);
  const row = output.report?.find((r) => r.label === label);
  if (!row) throw new Error(`Missing report row '${label}'`);
  return row.value as T;
};
function runCmds(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  withUpgradePolicy(() => true, () => {
    for (const cmd of cmds) {
      const res = executeCommand(cur, cmd);
      if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${res.error.message}`);
      cur = { ...res.model, revision: (cur.revision + 1) as Revision };
    }
  });
  return cur;
}
const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });

describe("building.measurePathOfTravel", () => {
  it("blocks the corridor's centreline at the cabinet, clears the south side, and measures a found route at its own length", async () => {
    const out = await run(empty(), example);
    const centre = report<Pick<MeasurePathOfTravelResult, "status" | "message" | "blockedBy">>(out, "Centreline");
    expect(centre.status).toBe("blocked");
    expect(centre.message).toBe("Blocked: leg 1 comes too close to CAB-3.");
    expect(centre.blockedBy).toEqual([{ leg: 1, by: "CAB-3", distance: { kind: "length", value: 0.225 }, exact: true }]);
    const south = report<Pick<MeasurePathOfTravelResult, "status" | "withinLimit" | "through" | "narrowest">>(out, "South side");
    expect(south).toMatchObject({ status: "clear", withinLimit: true, through: ["D1"] });
    // Beside the cabinet: 1050 mm from the south wall's face to CAB-3.
    expect(measureIn(south.narrowest!.width, "mm")).toBeCloseTo(1050, 6);
    expect(south.narrowest!.between[0]).toBe("CAB-3");
    const again = report<{ found: { value: number }; measured: { value: number }; status: string }>(out, "Found, then measured");
    expect(again.status).toBe("clear");
    expect(again.measured).toEqual(again.found);
  }, 180_000);

  it("returns the exact marked positions and distances even next to a keep-out edge", async () => {
    const out = await run(empty(), defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
        const queue = { label: "Queue", outline: [at(500, 0), at(700, 0), at(700, 300), at(500, 300)] };
        ctx.report("marked", building.measurePathOfTravel(ctx, {
          level, points: [at(0, -0.04), at(1000.04, -0.04)], width: mm(600), keepOut: [queue], limit: mm(1000),
        }));
      },
    }));
    const marked = report<MeasurePathOfTravelResult>(out, "marked");
    expect(marked).toMatchObject({ status: "blocked", withinLimit: false });
    expect(marked.points).toEqual([at(0, -0.04), at(1000.04, -0.04)]);
    expect(marked.length).toEqual(mm(1000.04));
    expect(measureIn(marked.blockedBy[0]!.distance, "mm")).toBeCloseTo(0.04, 8);
  });

  it("names a keep-out zone it passes through, holds a route as not_checked while only a larger outline is in the way, and refuses bad input", async () => {
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
        const points = [at(0, 0), at(4000, 0)];
        const queue = { label: "Queue", outline: [at(1800, -300), at(2200, -300), at(2200, 300), at(1800, 300)] };
        ctx.report("zone", building.measurePathOfTravel(ctx, { level, points, width: mm(800), keepOut: [queue] }));
        const triangle = { label: "Triangle", outline: [at(500, -300), at(700, 0), at(500, 300)] };
        ctx.report("triangle", building.measurePathOfTravel(ctx, { level, points, width: mm(800), keepOut: [triangle] }));
        // An L-shaped zone is kept clear as its hull, which can be larger than the zone.
        const ell = { label: "Ell", outline: [at(1800, 500), at(2600, 500), at(2600, 1300), at(2200, 1300), at(2200, 900), at(1800, 900)] };
        ctx.report("hull", building.measurePathOfTravel(ctx, { level, points: [at(0, 1250), at(4000, 1250)], width: mm(800), keepOut: [ell] }));
        ctx.report("open", building.measurePathOfTravel(ctx, { level, points, width: mm(800), limit: mm(3000) }));
      },
    });
    const out = await run(empty(), script);
    expect(report<MeasurePathOfTravelResult>(out, "zone")).toMatchObject({ status: "blocked", blockedBy: [{ leg: 1, by: "Queue", distance: { value: 0 }, exact: true }] });
    expect(report<MeasurePathOfTravelResult>(out, "triangle")).toMatchObject({ status: "blocked", blockedBy: [{ by: "Triangle", exact: true }] });
    expect(report<MeasurePathOfTravelResult>(out, "hull")).toMatchObject({ status: "not_checked", approximate: ["Ell"], blockedBy: [{ by: "Ell", exact: false }] });
    const open = report<MeasurePathOfTravelResult>(out, "open");
    expect(open).toMatchObject({ status: "clear", withinLimit: false, minClearanceIsLowerBound: true, through: [], narrowest: null });
    expect(measureIn(open.length, "mm")).toBeCloseTo(4000, 6);

    const bad = (spec: Record<string, unknown>) => defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
        building.measurePathOfTravel(ctx, { level, points: [at(0, 0), at(1000, 0)], width: mm(600), ...spec } as never);
      },
    });
    await expect(run(empty(), bad({ points: [at(0, 0)] }))).rejects.toThrow("at least two plan points");
    await expect(run(empty(), bad({ keepOut: [{ label: "Missing area", outline: [at(500, -300), at(500, 0), at(500, 300)] }] }))).rejects.toThrow(/Missing area.*area/);
    await expect(run(empty(), bad({ from: [at(0, 0)] }))).rejects.toThrow("from");
    await expect(run(empty(), bad({ level: "Nowhere" }))).rejects.toThrow('No level "Nowhere"');

    // A model with walls and furniture on the level: a script that reads only levels is refused, never answered from a slice.
    const built = await run(empty(), example);
    if (built.kind !== "edits") throw new Error("example failed");
    const partial = defineScript({
      kind: "layout", reads: { levels: true }, parameters: {},
      run(ctx) { building.measurePathOfTravel(ctx, { level: "Corridor level", points: [at(0, 0), at(10, 10)], width: mm(600) }); },
    });
    await expect(run(runCmds(empty(), built.batches), partial)).rejects.toThrow(/reads: \{ all: true \}/);
  }, 180_000);

  it("accounts for open door leaves on measured routes, names them in narrowest and blockedBy, and reports unreadable swings in unread", async () => {
    const script = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
        building.wall(ctx, { level, from: at(0, 0), to: at(12000, 0), thickness: mm(150), height: mm(3000) });
        const north = building.wall(ctx, { level, from: at(0, 1800), to: at(12000, 1800), thickness: mm(150), height: mm(3000) });
        building.door(ctx, { wall: north, along: mm(4543), width: mm(914), height: mm(2134), mark: "D203", side: -1 });
        // Corridor centreline (y = 900) hits the tip of D203's open leaf (y = 901).
        const centre = [at(700, 900), at(11000, 900)];
        // South-side line (y = 488) passes cleanly past the open leaf with 826 mm clear width for a 760 mm body.
        const southLine = [at(700, 488), at(11000, 488)];
        ctx.report("closedCentre", building.measurePathOfTravel(ctx, { level, points: centre, width: mm(760) }));
        ctx.report("openCentre", building.measurePathOfTravel(ctx, { level, points: centre, width: mm(760), doorLeaves: "open" }));
        ctx.report("openSouth", building.measurePathOfTravel(ctx, { level, points: southLine, width: mm(760), doorLeaves: ["D203"] }));
        // Passing through D203 from the latch side succeeds cleanly without colliding with its own open leaf.
        const foundThrough = building.pathOfTravel(ctx, {
          level, from: [{ at: at(7000, 900) }], to: [{ at: at(4543, 2600) }],
          width: units.in(36), doorWidth: units.in(32), doorLeaves: "open",
        }).routes[0]!;
        ctx.report("measuredThrough", building.measurePathOfTravel(ctx, {
          level, points: foundThrough.points!, width: units.in(36), doorWidth: units.in(32), doorLeaves: "open",
        }));
      },
    });
    const out = await run(empty(), script);
    const closedCentre = report<MeasurePathOfTravelResult>(out, "closedCentre");
    const openCentre = report<MeasurePathOfTravelResult>(out, "openCentre");
    const openSouth = report<MeasurePathOfTravelResult>(out, "openSouth");
    const measuredThrough = report<MeasurePathOfTravelResult>(out, "measuredThrough");

    expect(closedCentre.status).toBe("clear");
    expect(measureIn(closedCentre.narrowest!.width, "mm")).toBeCloseTo(1650, 3);

    expect(openCentre.status).toBe("blocked");
    expect(openCentre.blockedBy).toEqual([expect.objectContaining({ leg: 1, by: "D203 (open leaf)", exact: true })]);
    expect(openCentre.message).toContain("D203 (open leaf)");

    expect(openSouth.status).toBe("clear");
    expect(measureIn(openSouth.narrowest!.width, "mm")).toBeCloseTo(826, 3);
    expect(openSouth.narrowest!.between).toContain("D203 (open leaf)");

    expect(measuredThrough).toMatchObject({ status: "clear", through: ["D203"] });

    // Unreadable swing marks measured route as not_checked and lists the door in unread.
    const unreadScript = defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
        const north = building.wall(ctx, { level, from: at(0, 1800), to: at(8000, 1800), thickness: mm(150), height: mm(3000) });
        const badDoor = building.door(ctx, { wall: north, along: mm(4000), width: mm(914), height: mm(2134), mark: "D-BAD" });
        ctx.edit({ type: "set_element_values", elementIds: [badDoor], values: { "architecture.door_operation": "NOTDEFINED" } });
        ctx.report("badId", badDoor);
        ctx.report("res", building.measurePathOfTravel(ctx, { level, points: [at(500, 900), at(7500, 900)], width: mm(700), doorLeaves: "open" }));
      },
    });
    const unreadOut = await run(empty(), unreadScript);
    const badId = report<string>(unreadOut, "badId");
    const unreadRes = report<MeasurePathOfTravelResult>(unreadOut, "res");
    expect(unreadRes.status).toBe("not_checked");
    expect(unreadRes.unread).toContain(badId);
  }, 180_000);
});
