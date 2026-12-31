/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, commandSchema, planCommit, DEFAULT_SETTINGS, builtinFormTemplate, evaluateFormSchedule, executeCommand, withUpgradePolicy, type Command, type Room, type Space, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { evaluateDaylightStudy, evaluateNormalPhotometrics } from "@permitzip/bim-pack-electrical";
import { building, defineScript, electrical, equipment, parts, runScript, sliceModel, units, type DaylightStudy, type ScriptContext, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import daylightExample from "../examples/daylight-study";

installFirstPartyAddOns();
const mm = units.mm;
const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const empty: ModelState = { modelId: "daylight-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

async function run(script: ScriptDefinition, model = empty): Promise<ScriptOutput> {
  const slice = sliceModel(model, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:daylight-kit" }));
}
function apply(model: ModelState, cmds: readonly Command[]): ModelState {
  return withUpgradePolicy(() => true, () => cmds.reduce<ModelState>((m, cmd) => {
    const r = executeCommand(m, cmd);
    if (!r.ok) throw new Error(r.error.message);
    return r.model;
  }, model));
}

/** An office with a south window, a store with none and a court with no roof; optionally a site, and a room on a second level. */
function rooms(site?: { tz?: number }): ScriptDefinition {
  return defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { id: "DL", name: "Daylight", elevation: units.m(200) });
      const walls = building.walls(ctx, { level, points: [at(0, 0), at(16000, 0), at(16000, 5000), at(0, 5000)], closed: true, thickness: mm(200), height: mm(3000) });
      building.wall(ctx, { level, from: at(6000, 0), to: at(6000, 5000), thickness: mm(150), height: mm(3000) });
      building.wall(ctx, { level, from: at(12000, 0), to: at(12000, 5000), thickness: mm(150), height: mm(3000) });
      building.window(ctx, { wall: walls.element(1), along: mm(3000), width: mm(2400), height: mm(1500), sill: mm(900), mark: "W1" });
      building.roof(ctx, { level, points: [at(0, 0), at(12000, 0), at(12000, 5000), at(0, 5000)], form: "flat", baseOffset: mm(3000) });
      building.spaceInWalls(ctx, { id: "office", level, inside: at(3000, 2500), number: "1", name: "Office" });
      building.spaceInWalls(ctx, { id: "store", level, inside: at(9000, 2500), number: "2", name: "Store" });
      building.spaceInWalls(ctx, { id: "court", level, inside: at(14000, 2500), number: "3", name: "Court" });
      const up = building.level(ctx, { id: "UP", name: "Upper", elevation: units.m(300) });
      building.walls(ctx, { level: up, points: [at(0, 0), at(4000, 0), at(4000, 4000), at(0, 4000)], closed: true, thickness: mm(200), height: mm(3000) });
      building.spaceInWalls(ctx, { id: "upper", level: up, inside: at(2000, 2000), number: "9", name: "Upper room" });
      if (site) building.setSiteLocation(ctx, { location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, ...(site.tz !== undefined ? { timeZoneOffsetHours: site.tz } : {}) } });
    },
  });
}
async function model(site?: { tz?: number }, settings = DEFAULT_SETTINGS): Promise<ModelState> {
  const out = await run(rooms(site), { ...empty, settings });
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return apply({ ...empty, settings }, out.batches);
}
const study = (check: (ctx: ScriptContext) => unknown): ScriptDefinition => defineScript({
  kind: "layout", reads: { all: true }, parameters: {},
  run(ctx) { ctx.report("study", check(ctx) as never); },
});
async function kit(m: ModelState, check: (ctx: ScriptContext) => unknown): Promise<DaylightStudy> {
  const out = await run(study(check), m);
  if (out.kind !== "edits") throw new Error(JSON.stringify(out));
  return out.report?.[0]?.value as DaylightStudy;
}

let site: ModelState;
let bare: ModelState;
beforeAll(async () => {
  site = await model({ tz: -5 });
  bare = await model();
}, 120_000);

describe("building.daylight", () => {
  it("runs its example: office, borrowed-light alcove and sloped-skylight studio studied, store and court not, and sun from site", async () => {
    const out = await run(daylightExample);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const [overcast, sunny] = out.report!.map((r) => r.value) as [{ state: string; sources: string[]; why: string }[], { used: string; sunAltitudeDeg: number }];
    expect(overcast.map((r) => r.state)).toEqual(["checked", "checked", "checked", "not_checked", "not_checked"]);
    expect(overcast.map((r) => r.sources)).toEqual([["exterior_wall"], ["borrowed_light"], ["roof_glazing"], [], []]);
    expect(sunny).toMatchObject({ used: "sunny", sunAltitudeDeg: 52.2 });
  });

  it("drops a stale wall boundary, keeps a drawn outline, and restores the grid on undo", () => {
    const office = bare.elements.office;
    if (office?.kind !== "space" || office.bounds.kind !== "bounded") throw new Error("Missing office");
    const north = Object.values(bare.elements).find((e) => e.kind === "wall" && e.start.y === 5000 && e.end.y === 5000)!;
    const study = (m: ModelState) => evaluateDaylightStudy(m, { rooms: ["office"] }).rooms[0]!;
    const before = study(bare);
    expect(before.state).toBe("checked");
    const actor = { id: "agent:test", name: "Test", kind: "agent" as const };
    const moved = withUpgradePolicy(() => true, () => planCommit(bare, [], {
      actor, idempotencyKey: "north-out", baseRevision: bare.revision,
      command: commandSchema.parse({ type: "move_wall", wallId: north.id, delta: { x: 0, y: 1000 }, disjoin: true }),
    }));
    if (!moved.ok) throw new Error(moved.error.message);
    expect(moved.model.elements.office).toMatchObject({ bounds: { kind: "bounded", open: expect.anything(), outline: office.bounds.outline } });
    expect(study(moved.model)).toMatchObject({
      state: "not_checked", reasons: [{ code: "no_outline", message: expect.stringContaining("no longer closed") }],
      points: [], areaMm2: null, workplaneElevationMm: null, minLux: null, meanLux: null, maxLux: null,
    });
    expect(evaluateNormalPhotometrics(moved.model, { spaceIds: ["office"] }).spaces).toHaveLength(0);
    const manual: Space = { ...office, bounds: { kind: "outline", outline: office.bounds.outline } };
    expect(study({ ...moved.model, elements: { ...moved.model.elements, office: manual } }).state).toBe("checked");
    const undo = withUpgradePolicy(() => true, () => planCommit(moved.model, [], {
      actor, idempotencyKey: "north-back", baseRevision: moved.model.revision,
      command: commandSchema.parse({ type: "undo", revision: moved.changeset.revision }),
    }, undefined, [moved.changeset]));
    if (!undo.ok) throw new Error(undo.error.message);
    expect(study(undo.model)).toEqual(before);
  });

  it("studies every room in a space even when only the last one has windows", async () => {
    const room = (key: string): Room => {
      const space = bare.elements[key];
      if (space?.kind !== "space" || space.bounds.kind !== "bounded") throw new Error("Missing room boundary");
      return {
        kind: "room", id: space.id, version: 1, authoredRev: {}, name: space.name, number: space.number,
        outline: space.bounds.outline, areaSqM: 30, partition: { level: "Daylight", zone: "", discipline: "architectural" },
      };
    };
    const office = room("office"), store = room("store"), court = room("court");
    const group = (roomIds: Room["id"][]): ModelState => {
      const suite: Space = {
        kind: "space", id: asElementId("suite"), version: 1, authoredRev: {}, name: "Suite", number: "S",
        origin: { kind: "drawn" }, bounds: { kind: "rooms", roomIds }, levelId: asElementId("DL"),
      };
      return { ...bare, elements: { ...bare.elements, suite, office, store, court } };
    };
    const options = { rooms: ["suite"] };
    const sample = (...ids: Room["id"][]) => evaluateDaylightStudy(group(ids), options).rooms[0]!;
    const lit = sample(office.id), dark = sample(store.id);
    expect(lit.state).toBe("checked");
    expect(dark.reasons[0]?.code).toBe("no_glazing");
    const both = sample(store.id, office.id);
    expect(both).toEqual(sample(office.id, store.id));
    expect(both).toMatchObject({ state: "checked", roomId: "suite", name: "Suite", glazedWallIds: lit.glazedWallIds });
    expect(both.areaMm2).toBeCloseTo(lit.areaMm2! + dark.areaMm2!, 0);
    expect(both.points.some(p => p.x > 6000)).toBe(true);
    expect(both.points.some(p => p.x < 6000)).toBe(true);
    expect(both.meanLux).toBeLessThan(lit.meanLux!);
    expect(sample(office.id, asElementId("missing"))).toMatchObject({ state: "not_checked", areaMm2: null });
    expect(sample(office.id, court.id).reasons[0]?.code).toBe("open_to_sky");
    const m = group([store.id, office.id]);
    expect(evaluateDaylightStudy(m, { level: "DL" }).rooms.filter(r => r.roomId === "suite")).toEqual([both]);
    const output = await run(study(ctx => {
      const [r] = building.daylight(ctx, options).rooms;
      return { id: r?.roomId, state: r?.state, sensors: r?.grid.points.length };
    }), m);
    if (output.kind !== "edits") throw new Error(JSON.stringify(output));
    expect(output.report?.[0]?.value).toEqual({ id: "suite", state: "checked", sensors: both.points.length });
  });

  it("names a room with no glazing and a room open to the sky, and studies the glazed one", () => {
    const s = evaluateDaylightStudy(bare, { level: "Daylight", threshold: { daylightFactor: 0.02 } });
    const by = Object.fromEntries(s.rooms.map((r) => [r.roomId, r]));
    expect(by.office).toMatchObject({ state: "checked", glazedWallIds: [expect.any(String)], roofLight: false });
    expect(by.office!.meanDaylightFactor).toBeGreaterThan(0.02);
    expect(by.office!.minDaylightFactor).toBeLessThan(by.office!.meanDaylightFactor!);
    expect(by.office!.shareAboveThreshold).toBeGreaterThan(0);
    expect(by.office!.shareAboveThreshold).toBeLessThan(1);
    expect(by.store).toMatchObject({ state: "not_checked", reasons: [{ code: "no_glazing" }], points: [], meanLux: null });
    expect(by.court).toMatchObject({ state: "not_checked", reasons: [{ code: "open_to_sky" }] });
    // The summary counts the same rooms the list holds.
    expect(s.summary).toEqual({ checked: 1, notChecked: 2 });
    expect(by.upper).toBeUndefined();
  });

  it("includes undrawn spaces on the selected level and resolves repeated numbers there first", async () => {
    const out = await run(defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        building.space(ctx, { id: "planned", number: "9", name: "Planned", level: "DL" });
      },
    }), bare);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const m = apply(bare, out.batches);
    const all = await kit(m, ctx => building.daylight(ctx, { level: "Daylight" }));
    expect(all.summary).toEqual({ checked: 1, notChecked: 3 });
    expect(all.rooms).toContainEqual(expect.objectContaining({ roomId: "planned", level: "Daylight", state: "not_checked" }));
    const requested = evaluateDaylightStudy(m, { level: "DL", rooms: ["9", "upper"] });
    expect(requested.rooms).toMatchObject([
      { roomId: "planned", reasons: [{ code: "no_outline" }] },
      { roomId: "upper", reasons: [{ code: "other_level" }] },
    ]);
    expect(evaluateDaylightStudy(m, { level: "Upper", rooms: ["9"] }).rooms[0]?.roomId).toBe("upper");
    expect(evaluateDaylightStudy(m, { rooms: ["9"] }).rooms[0]?.reasons[0]?.code).toBe("ambiguous");
  });

  it("keeps oblique daylight through a small overhead opening between workplane samples, unless blocked above", async () => {
    const out = await run(defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        const level = building.level(ctx, { id: "RL", name: "Room", elevation: mm(0) });
        const points = [at(0, 0), at(6000, 0), at(6000, 5000), at(0, 5000)];
        building.walls(ctx, { level, points, closed: true, thickness: mm(200), height: mm(3000) });
        building.space(ctx, { id: "lit", level, outline: points, number: "1", name: "Room" });
        building.floor(ctx, { level, points, thickness: mm(150), baseOffset: mm(3000),
          holes: [[at(2850, 2350), at(3150, 2350), at(3150, 2650), at(2850, 2650)]] });
      },
    }));
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    const m = apply(empty, out.batches);
    const room = evaluateDaylightStudy(m, {}).rooms[0];
    expect(room).toMatchObject({ state: "checked", roofLight: true, glazedWallIds: [] });
    expect(room?.maxLux).toBeGreaterThan(0);
    expect(room?.points.some(p => Math.abs(p.x - 3000) < 150 && Math.abs(p.y - 2500) < 150)).toBe(false);
    const cover = await run(defineScript({
      kind: "layout", reads: { all: true }, parameters: {},
      run(ctx) {
        building.roof(ctx, { level: "RL", points: [at(0, 0), at(6000, 0), at(6000, 5000), at(0, 5000)], form: "flat", baseOffset: mm(3500) });
      },
    }), m);
    if (cover.kind !== "edits") throw new Error(JSON.stringify(cover));
    expect(evaluateDaylightStudy(apply(m, cover.batches), {}).rooms[0]).toMatchObject({ state: "not_checked", roofLight: false, reasons: [{ code: "no_glazing" }] });
  });

  it("tells empty rooms from omitted ones", () => {
    expect(evaluateDaylightStudy(bare, { rooms: [] }).rooms).toEqual([]);
    expect(evaluateDaylightStudy(bare, { rooms: [] }).summary).toEqual({ checked: 0, notChecked: 0 });
    expect(evaluateDaylightStudy(bare, {}).rooms.map((r) => r.roomId).sort()).toEqual(["court", "office", "store", "upper"]);
  });

  it("names rooms it can't find, ones on another level and asks that aren't rooms", () => {
    const s = evaluateDaylightStudy(bare, { level: "DL", rooms: ["1", "office", "nope", "upper", "DL"] });
    expect(s.rooms.map((r) => [r.ask, r.state, r.reasons.map((x) => x.code)])).toEqual([
      ["1", "checked", []],
      ["nope", "not_checked", ["not_found"]],
      ["upper", "not_checked", ["other_level"]],
      ["DL", "not_checked", ["not_a_room"]],
    ]);
  });

  it("counts a point exactly at the threshold", () => {
    const office = evaluateDaylightStudy(bare, { rooms: ["office"] }).rooms[0]!;
    const atMin = evaluateDaylightStudy(bare, { rooms: ["office"], threshold: { daylightFactor: office.minDaylightFactor! } }).rooms[0]!;
    expect(atMin.shareAboveThreshold).toBe(1);
    const lux = Math.max(...office.points.map((p) => p.lux));
    const atMax = evaluateDaylightStudy(bare, { rooms: ["office"], threshold: { lux } }).rooms[0]!;
    expect(atMax.shareAboveThreshold).toBeGreaterThan(0);
    expect(evaluateDaylightStudy(bare, { rooms: ["office"], threshold: { lux: lux + 1 } }).rooms[0]!.shareAboveThreshold).toBe(0);
  });

  it("places the sun from the site and the date, and says when it can't", () => {
    const sunny = evaluateDaylightStudy(site, { rooms: ["office"], sky: { kind: "sunny", at: "2027-03-21T12:00" } });
    expect(sunny.sky).toMatchObject({ requested: "sunny", used: "sunny" });
    expect(sunny.sky.sun!.altitudeDeg).toBeCloseTo(52.2, 0);
    expect(sunny.notes).toEqual([]);
    expect(sunny.rooms[0]!.meanDaylightFactor).toBeNull();
    expect(sunny.rooms[0]!.meanLux).toBeGreaterThan(evaluateDaylightStudy(site, { rooms: ["office"] }).rooms[0]!.meanLux!);
    // June noon is higher than December noon.
    const june = evaluateDaylightStudy(site, { rooms: ["office"], sky: { kind: "sunny", at: "2027-06-21T12:00" } }).sky.sun!.altitudeDeg;
    const dec = evaluateDaylightStudy(site, { rooms: ["office"], sky: { kind: "sunny", at: "2027-12-21T12:00" } }).sky.sun!.altitudeDeg;
    expect(june).toBeGreaterThan(70);
    expect(dec).toBeLessThan(35);

    const night = evaluateDaylightStudy(site, { rooms: ["office"], sky: { kind: "sunny", at: "2027-03-21T23:00" } });
    expect(night.sky.used).toBe("overcast");
    expect(night.notes.map((n) => n.code)).toEqual(["sun_below_horizon"]);
    const noSite = evaluateDaylightStudy(bare, { rooms: ["office"], sky: { kind: "sunny", at: "2027-03-21T12:00" } });
    expect(noSite.sky).toMatchObject({ used: "overcast", sun: null });
    expect(noSite.notes.map((n) => n.code)).toEqual(["no_site_location"]);
    expect(noSite.rooms[0]!.meanDaylightFactor).toBe(evaluateDaylightStudy(bare, { rooms: ["office"] }).rooms[0]!.meanDaylightFactor);
  });

  it("assumes the time zone from the longitude when the site gives none, and says so", async () => {
    const noTz = await model({});
    const s = evaluateDaylightStudy(noTz, { rooms: ["office"], sky: { kind: "sunny", at: "2027-03-21T12:00" } });
    expect(s.notes.map((n) => n.code)).toEqual(["time_zone_assumed"]);
    expect(s.sky.sun!.altitudeDeg).toBeCloseTo(evaluateDaylightStudy(site, { rooms: ["office"], sky: { kind: "sunny", at: "2027-03-21T12:00" } }).sky.sun!.altitudeDeg, 6);
  });

  it.each([
    ["an unreal date", { sky: { kind: "sunny", at: "2027-02-30T12:00" } }, /date/i],
    ["a date without a time", { sky: { kind: "sunny", at: "2027-03-21" } }, /local date and time/],
    ["an unknown level", { level: "Roof" }, /level/i],
    ["a daylight factor threshold under a sunny sky", { sky: { kind: "sunny", at: "2027-03-21T12:00" }, threshold: { daylightFactor: 0.02 } }, /overcast/],
    ["a workplane above 10 ft", { workplaneMm: 3100 }, /workplane/i],
    ["a grid finer than 6 in.", { gridMm: 100 }, /grid/i],
  ])("refuses %s", (_, options, message) => {
    expect(() => evaluateDaylightStudy(site, options as never)).toThrow(message);
  });

  it("agrees with the electrical solver it runs on, which is unchanged", async () => {
    const s = evaluateDaylightStudy(bare, { rooms: ["office"] }).rooms[0]!;
    const e = evaluateNormalPhotometrics(bare, { spaceIds: ["office"], gridSpacingFt: 2, workplaneHeightIn: 30, daylight: { enabled: true, includeElectric: false, skyModel: "cie_overcast", outdoorHorizontalFc: 1000 } });
    const space = e.spaces.find((x) => x.spaceId === "office")!;
    expect(s.meanDaylightFactor! * 100).toBeCloseTo(space.daylightFactorPct!, 2);
    const out = await run(study((ctx) => electrical.runDaylightAnalysis<{ ok: boolean }>(ctx, { skyModel: "cie_overcast", outdoorHorizontalFc: 1000 }).ok), bare);
    if (out.kind !== "edits") throw new Error(JSON.stringify(out));
    expect(out.report?.[0]?.value).toBe(true);
  });

  it("gives measures, the same in a metric and an imperial model", async () => {
    const metric = await model(undefined, { ...DEFAULT_SETTINGS, unitSystem: "metric" });
    const ask = (ctx: ScriptContext) => building.daylight(ctx, { rooms: ["office"], workplane: units.in(30), grid: units.ft(2), threshold: { illuminance: units.of("illuminance", 50, "fc") } });
    const i = await kit(bare, ask);
    const m = await kit(metric, ask);
    expect(m).toEqual(i);
    const office = i.rooms[0]!;
    expect(office.meanIlluminance).toMatchObject({ kind: "illuminance" });
    expect(office.area).toMatchObject({ kind: "area" });
    expect(units.in_(office.grid.height, "in")).toBeCloseTo(30, 6);
    expect(units.in_(office.grid.points[0]!.at.x, "mm")).toEqual(expect.any(Number));
    expect(i.threshold).toEqual({ illuminance: units.of("illuminance", 50, "fc") });
    // The printed form follows the model's units.
    const form = (mm: ModelState) => evaluateFormSchedule(mm, { kind: "electrical.daylight_study", elementId: "DL", template: builtinFormTemplate("electrical.daylight_study") } as never).grid.rows.flat().join(" ");
    expect(form(bare)).toMatch(/ fc\b/);
    expect(form(bare)).toMatch(/ sf\b/);
    expect(form(metric)).toMatch(/ lx\b/);
    expect(form(metric)).toMatch(/ m²/);
  });

  it.each([
    ["an unknown option", { rooms: ["office"], sunHours: 3 }, /sunHours/],
    ["an empty threshold", { threshold: {} }, /exactly one/],
    ["both thresholds", { threshold: { daylightFactor: 0.02, illuminance: units.of("illuminance", 300, "lx") } }, /exactly one/],
    ["a workplane given as an illuminance", { workplane: units.of("illuminance", 300, "lx") }, /length/],
    ["a sky it doesn't know", { sky: "clear" }, /overcast/],
    ["a daylight factor given as a percent", { threshold: { daylightFactor: 2 } }, /fraction/],
  ])("refuses %s", async (_, spec, message) => {
    await expect(kit(bare, (ctx) => building.daylight(ctx, spec as never))).rejects.toThrow(message);
  });

  it("refuses to study part of a model", async () => {
    const part = defineScript({ kind: "layout", reads: { kinds: ["space"] }, parameters: {}, run(ctx) { building.daylight(ctx, {}); } });
    await expect(run(part, bare)).rejects.toThrow("reads: { all: true }");
    // Every record in one area is still not the whole model.
    const whole = study((ctx) => building.daylight(ctx, {}));
    const slice = sliceModel(bare, whole.manifest.reads, [], serverProtocol().features, {}, { areaOnly: true });
    await expect(withUpgradePolicy(() => true, () => runScript(whole, { slice, values: {}, scriptHash: "sha256:daylight-area" }))).rejects.toThrow("without a level or zone");
  });

  it("follows the model: a deleted window changes the study, and undo brings back the same", async () => {
    const window = Object.values(bare.elements).find((e) => e.kind === "opening")!;
    const before = evaluateDaylightStudy(bare, { rooms: ["office"] });
    const gone = apply(bare, [{ type: "delete_elements", ids: [window.id], policy: "cascade" }]);
    expect(evaluateDaylightStudy(gone, { rooms: ["office"] }).rooms[0]).toMatchObject({ state: "not_checked", reasons: [{ code: "no_glazing" }] });
    expect(evaluateDaylightStudy(bare, { rooms: ["office"] })).toEqual(before);
  });

  it("evaluates sloped roof skylights with true tilt and VLT, and refuses missing transmittance without guessing", async () => {
    const buildSlopedSkylightModel = async (opts: {
      slopeRise: number;
      slopeDirectionDeg?: number;
      vlt?: number;
      shgcOnly?: boolean;
      opaqueHatch?: boolean;
      site?: boolean;
    }): Promise<ModelState> => {
      const out = await run(defineScript({
        kind: "layout", reads: { all: true }, parameters: {},
        run(ctx) {
          const level = building.level(ctx, { id: "SL", name: "Sloped", elevation: mm(0) });
          const pts = [at(0, 0), at(6000, 0), at(6000, 5000), at(0, 5000)];
          // Walls enclose the full height up to the sloped roof's high edge so all daylight enters through the roof opening.
          const wallHeightMm = Math.ceil(3000 + Math.abs(opts.slopeRise) * 5000 + 250);
          building.walls(ctx, { level, points: pts, closed: true, thickness: mm(200), height: mm(wallHeightMm) });
          building.space(ctx, { id: "studio", level, outline: pts, number: "S1", name: "Studio" });
          const roof = building.roof(ctx, {
            level,
            points: pts,
            form: opts.slopeRise === 0 ? "flat" : "shed",
            ...(opts.slopeRise !== 0 ? { slopeRise: opts.slopeRise, slopeDirectionDeg: opts.slopeDirectionDeg ?? 90 } : {}),
            baseOffset: mm(3000),
            thickness: mm(200),
          });
          building.roofOpening(ctx, { roof, center: at(3000, 2500), width: mm(1600), depth: mm(1600) });
          const p = parts.part(opts.opaqueHatch ? "Insulated roof hatch" : "Curb-mounted skylight", { type: "1600 x 1600 mm", category: "generic" });
          p.box({ length: mm(1700), width: mm(1700), height: mm(300) });
          if (opts.vlt !== undefined) p.param("visible_transmittance", { label: "Visible light transmittance", value: opts.vlt });
          if (opts.shgcOnly) p.param("shgc", { label: "SHGC", value: 0.35 });
          if (opts.opaqueHatch) p.param("u_value", { label: "U-value", value: 1.1 });
          const typeId = "test.roof_unit@1";
          ctx.edit({ type: "save_part_types", label: "Define roof unit", types: [{ typeId, definition: p.build() }] });
          const midRise = opts.slopeRise * 2500;
          equipment.place(ctx, { level, type: typeId, at: at(3000, 2500), height: mm(3000 + midRise), mark: opts.opaqueHatch ? "RH-1" : "SK-1" });
          if (opts.site) building.setSiteLocation(ctx, { location: { latitudeDeg: 37.5407, longitudeDeg: -77.436, timeZoneOffsetHours: -5 } });
        },
      }));
      if (out.kind !== "edits") throw new Error(JSON.stringify(out));
      return apply(empty, out.batches);
    };

    const flat = evaluateDaylightStudy(await buildSlopedSkylightModel({ slopeRise: 0, vlt: 0.70 }), { rooms: ["studio"] }).rooms[0]!;
    const pitchedHighVlt = evaluateDaylightStudy(await buildSlopedSkylightModel({ slopeRise: 0.5, vlt: 0.70 }), { rooms: ["studio"] }).rooms[0]!;
    const pitchedLowVlt = evaluateDaylightStudy(await buildSlopedSkylightModel({ slopeRise: 0.5, vlt: 0.35 }), { rooms: ["studio"] }).rooms[0]!;
    const steepPitched = evaluateDaylightStudy(await buildSlopedSkylightModel({ slopeRise: 1.0, vlt: 0.70 }), { rooms: ["studio"] }).rooms[0]!;

    expect(pitchedHighVlt).toMatchObject({ state: "checked", roofLight: true, roofApertureCount: 1, borrowedApertureCount: 0, sources: ["roof_glazing"], glazedWallIds: [] });
    expect(pitchedHighVlt.meanDaylightFactor!).toBeGreaterThan(0.01);
    // Changing VLT from 0.70 to 0.35 lowers DF roughly proportionally.
    expect(pitchedLowVlt.meanDaylightFactor!).toBeGreaterThan(0);
    expect(pitchedLowVlt.meanDaylightFactor!).toBeLessThan(pitchedHighVlt.meanDaylightFactor! * 0.65);
    // Changing roof tilt (flat -> 6:12 -> 12:12) changes DF deterministically as aperture elevation & normal tilt change.
    expect(pitchedHighVlt.meanDaylightFactor!).not.toBe(flat.meanDaylightFactor!);
    expect(steepPitched.meanDaylightFactor!).not.toBe(pitchedHighVlt.meanDaylightFactor!);

    // Skylight stating SHGC without VLT or glazing material: MUST NOT guess — report missing_glazing_transmittance.
    const missingVlt = evaluateDaylightStudy(await buildSlopedSkylightModel({ slopeRise: 0.5, shgcOnly: true }), { rooms: ["studio"] }).rooms[0]!;
    expect(missingVlt).toMatchObject({
      state: "not_checked",
      reasons: [{ code: "missing_glazing_transmittance", message: expect.stringMatching(/visible light transmittance/i) }],
    });

    // Opaque roof hatch (U-value only, no SHGC or VLT): blocks daylight cleanly as no_glazing.
    const hatch = evaluateDaylightStudy(await buildSlopedSkylightModel({ slopeRise: 0.5, opaqueHatch: true }), { rooms: ["studio"] }).rooms[0]!;
    expect(hatch).toMatchObject({ state: "not_checked", roofLight: false, reasons: [{ code: "no_glazing" }] });
  });

  it("transfers borrowed daylight through open doorways and glazed doors, while keeping closed or unlit rooms not_checked", async () => {
    const buildBorrowedModel = async (mode: "cased_opening" | "open_door" | "glazed_door" | "closed_door" | "no_door" | "two_dark_rooms"): Promise<ModelState> => {
      const out = await run(defineScript({
        kind: "layout", reads: { all: true }, parameters: {},
        run(ctx) {
          const level = building.level(ctx, { id: "BL", name: "Borrowed", elevation: mm(0) });
          const walls = building.walls(ctx, { level, points: [at(0, 0), at(10000, 0), at(10000, 5000), at(0, 5000)], closed: true, thickness: mm(200), height: mm(3000) });
          const divider = building.wall(ctx, { level, from: at(5000, 0), to: at(5000, 5000), thickness: mm(150), height: mm(3000) });
          if (mode !== "two_dark_rooms") {
            building.window(ctx, { wall: walls.element(1), along: mm(2500), width: mm(2800), height: mm(1600), sill: mm(900), mark: "W1" });
          }
          if (mode === "cased_opening" || mode === "two_dark_rooms") {
            building.opening(ctx, { wall: divider, along: mm(2500), width: mm(1800), height: mm(2200), mark: "CO1" });
          } else if (mode === "open_door") {
            building.door(ctx, { wall: divider, along: mm(2500), width: mm(1200), height: mm(2200), mark: "D-OPEN", values: { "opening.open": true } });
          } else if (mode === "glazed_door") {
            building.door(ctx, { wall: divider, along: mm(2500), width: mm(1800), height: mm(2200), mark: "D-GLASS", glazedLeaf: true });
          } else if (mode === "closed_door") {
            building.door(ctx, { wall: divider, along: mm(2500), width: mm(1200), height: mm(2200), mark: "D-SOLID" });
          }
          building.roof(ctx, { level, points: [at(0, 0), at(10000, 0), at(10000, 5000), at(0, 5000)], form: "flat", baseOffset: mm(3000) });
          building.spaceInWalls(ctx, { id: "front", level, inside: at(2500, 2500), number: "1", name: "Front Office" });
          building.spaceInWalls(ctx, { id: "inner", level, inside: at(7500, 2500), number: "2", name: "Inner Alcove" });
        },
      }));
      if (out.kind !== "edits") throw new Error(JSON.stringify(out));
      return apply(empty, out.batches);
    };

    const mCased = await buildBorrowedModel("cased_opening");
    const casedStudy = evaluateDaylightStudy(mCased, {});
    const front = casedStudy.rooms.find((r) => r.roomId === "front")!;
    const inner = casedStudy.rooms.find((r) => r.roomId === "inner")!;
    expect(front).toMatchObject({ state: "checked", sources: ["exterior_wall"], borrowedApertureCount: 0 });
    expect(inner).toMatchObject({ state: "checked", glazedWallIds: [], roofLight: false, borrowedApertureCount: 1, sources: ["borrowed_light"] });
    expect(inner.meanDaylightFactor!).toBeGreaterThan(0);
    // Borrowed light is physically bounded strictly below the adjacent daylit room.
    expect(inner.meanDaylightFactor!).toBeLessThan(front.meanDaylightFactor!);

    // Asking for ONLY the inner room still discovers the adjacent daylit donor room.
    const innerOnly = evaluateDaylightStudy(mCased, { rooms: ["inner"] }).rooms[0]!;
    expect(innerOnly.state).toBe("checked");
    expect(innerOnly.meanDaylightFactor).toBeCloseTo(inner.meanDaylightFactor!, 4);

    // Door explicitly marked open also transfers borrowed daylight.
    const openDoor = evaluateDaylightStudy(await buildBorrowedModel("open_door"), { rooms: ["inner"] }).rooms[0]!;
    expect(openDoor).toMatchObject({ state: "checked", borrowedApertureCount: 1, sources: ["borrowed_light"] });
    expect(openDoor.meanDaylightFactor!).toBeGreaterThan(0);

    // Glazed interior door transfers borrowed daylight, attenuated by glazing VLT relative to an equal-size open cased doorway.
    const glazedDoor = evaluateDaylightStudy(await buildBorrowedModel("glazed_door"), { rooms: ["inner"] }).rooms[0]!;
    expect(glazedDoor).toMatchObject({ state: "checked", borrowedApertureCount: 1, sources: ["borrowed_light"] });
    expect(glazedDoor.meanDaylightFactor!).toBeGreaterThan(0);
    expect(glazedDoor.meanDaylightFactor!).toBeLessThan(inner.meanDaylightFactor!);

    // Closed solid opaque door: NO borrowed daylight -> not_checked (no_glazing).
    const closedDoor = evaluateDaylightStudy(await buildBorrowedModel("closed_door"), { rooms: ["inner"] }).rooms[0]!;
    expect(closedDoor).toMatchObject({ state: "not_checked", borrowedApertureCount: 0, reasons: [{ code: "no_glazing" }] });

    // No doorway at all: not_checked (no_glazing).
    const noDoor = evaluateDaylightStudy(await buildBorrowedModel("no_door"), { rooms: ["inner"] }).rooms[0]!;
    expect(noDoor).toMatchObject({ state: "not_checked", borrowedApertureCount: 0, reasons: [{ code: "no_glazing" }] });

    // Two windowless interior rooms connected by an open doorway: NEITHER is daylit -> BOTH not_checked (no_glazing).
    const twoDark = evaluateDaylightStudy(await buildBorrowedModel("two_dark_rooms"), {});
    expect(twoDark.rooms.every((r) => r.state === "not_checked" && r.reasons[0]?.code === "no_glazing" && r.borrowedApertureCount === 0)).toBe(true);
  });
});
