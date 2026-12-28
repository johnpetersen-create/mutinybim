/** @jest-environment node */
// A made-up forklift: the front axle doesn't steer and is the origin, x is ahead, and the tail reaches 2,100 mm behind it.
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { checkVehicleMove, checkVehiclePair, linkedMoveBounds, type DeclaredObstacle, type DriveSegment, type SteeredVehicle, type VehicleMove } from "../src";

type Span = readonly [number, number];
const rec = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, ...data }) as unknown as BimElement;
const part = (id: string, primitive: object, x: number, y: number, rotationDeg = 0): BimElement[] => [
  rec(`${id}-type`, "part_type", { definition: { familyName: "Test", typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: [primitive],
    symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } }),
  rec(id, "part", { typeId: `${id}-type`, levelId: "floor", position: { x, y }, offsetMm: 0, rotationDeg, values: {}, mark: id }),
];
const box = (x: number, y: number, [z0, z1]: Span = [0, 3000]) => ({ kind: "box", center: [0, 0, (z0 + z1) / 2], size: [x, y, z1 - z0] });
const modelAt = (elevationMm: number, ...parts: BimElement[][]): ModelState => ({ modelId: "yard", revision: 1 as ModelState["revision"], connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries([rec("floor", "level", { name: "floor", elevationMm }), ...parts.flat()].map((e) => [e.id, e])) });
const model = (...parts: BimElement[][]) => modelAt(0, ...parts);

const truck: SteeredVehicle = { wheelbaseMm: 1650, maxSteerDeg: 75, pieces: [
  { id: "forks", x: [450, 1520], y: [-300, 300], z: [10, 50] },
  { id: "chassis", x: [-1900, 450], y: [-560, 560], z: [100, 960] },
  { id: "counterweight", x: [-2100, -1450], y: [-570, 570], z: [200, 1050] },
  { id: "mast", x: [230, 450], y: [-500, 500], z: [100, 2100] },
] };
const straight = (lengthMm: number): DriveSegment => ({ kind: "straight", lengthMm });
const arc = (side: "left" | "right", deg: number, radiusMm = 1800): DriveSegment => ({ kind: "arc", radiusMm, side, deg });
const drive = (m: ModelState, segments: DriveSegment[], more: Partial<VehicleMove> = {}) =>
  checkVehicleMove(m, { kind: "vehicle", vehicle: truck, levelId: "floor", start: { x: 0, y: 0, headingDeg: 0 }, segments, ...more }, []);
const declared = (...obstacles: DeclaredObstacle[]) => ({ obstacles });
const rad = Math.PI / 180;

it("reuses obstacle geometry only, never another drive's receipt, coverage or vehicle exception", () => {
  const yard = model(part("rack", box(500, 500), 4000, 0));
  const links = linkedMoveBounds([]);
  const near: VehicleMove = { kind: "vehicle", vehicle: truck, levelId: "floor", start: { x: 0, y: 0, headingDeg: 0 }, segments: [straight(4000)] };
  const far = { ...near, segments: [straight(-1000)] };
  const [hit, away] = checkVehiclePair(yard, [near, far], links);
  expect(hit).toEqual(checkVehicleMove(yard, near, links));
  expect(hit.state).toBe("blocked");
  const previous = { ...hit.basis };
  hit.coverage.splice(0);
  hit.basis.geometryKey = "changed by the caller";
  expect(away).toEqual(checkVehicleMove(yard, far, links));
  expect(away.basis.geometryKey).toBe(previous.geometryKey);
  expect(away.basis.moveKey).not.toBe(previous.moveKey);
  const wrong = { ...near, partId: "rack" };
  const [invalid, again] = checkVehiclePair(yard, [wrong, near], links);
  expect(invalid).toEqual(checkVehicleMove(yard, wrong, links));
  expect(invalid.halt?.reason).toBe("invalid-input");
  expect(again).toEqual(checkVehicleMove(yard, near, links));
  let called = false;
  const nested = { ...near, get partId() { called = true; return "rack"; } };
  expect(() => checkVehiclePair(yard, [far, nested], links)).toThrow(/two plain/);
  expect(called).toBe(false);
});

describe("a rear-steer truck turning left beside a rack on its right", () => {
  // The rack's face is at y = -1000. The tail's right corner turns about (0, 1800), so it swings out to y = 1800 - reach.
  const reach = Math.hypot(2100, 1800 + 570);
  it("hits it with the counterweight, where the corner's circle crosses the rack's face", () => {
    const answer = drive(model(part("rack", box(4000, 1000), 0, -1500)), [arc("left", 90)]);
    // From straight down, the corner starts atan(2100 / 2370) round and meets the face at acos(2800 / reach).
    const meets = 1800 * (Math.atan(2100 / 2370) - Math.acos(2800 / reach));
    expect(answer).toMatchObject({ state: "blocked", unresolved: [], halt: null, closest: null, contacts: [{ obstacleId: "rack", piece: "counterweight" }] });
    const { clearBeforeMm, touchesByMm } = answer.firstContact ?? { clearBeforeMm: NaN, touchesByMm: NaN };
    expect(clearBeforeMm).toBeLessThanOrEqual(meets);
    expect(touchesByMm).toBeGreaterThanOrEqual(meets - 1e-6);
    expect(touchesByMm - clearBeforeMm).toBeLessThan(0.01);
    expect(answer.clearBeforeMm).toBe(clearBeforeMm);
  });
  it("keeps the gap left by that circle when it starts 400 mm farther away", () => {
    const answer = drive(model(part("rack", box(4000, 1000), 0, -1500)), [arc("left", 90)], { start: { x: 0, y: 400, headingDeg: 0 } });
    expect(answer).toMatchObject({ state: "clear", contacts: [], closest: { obstacleId: "rack", piece: "counterweight" } });
    expect(answer.closest?.gapMm).toBeCloseTo(1000 + 400 + 1800 - reach, 6);
    expect(answer.clearBeforeMm).toBe(answer.lengthMm);
  });
  it("gives the same answer measured the other way round, with the steered axle ahead and every length negative", () => {
    const flip = ([lo, hi]: Span): Span => [-hi, -lo];
    const backwards = { ...truck, pieces: truck.pieces.map((p) => ({ ...p, x: flip(p.x), y: flip(p.y) })) };
    const rack = model(part("rack", box(4000, 1000), 0, -1500));
    const ahead = drive(rack, [straight(300), arc("left", 90)]);
    const behind = drive(rack, [straight(-300), arc("right", -90)], { vehicle: backwards, start: { x: 0, y: 0, headingDeg: 180 } });
    expect(behind.firstContact?.piece).toBe("counterweight");
    expect(behind.firstContact?.touchesByMm).toBeCloseTo(ahead.firstContact?.touchesByMm ?? NaN, 2);
  });
});

describe("straight runs, heights and turned things", () => {
  it.each<[string, Span, number | null, string]>([
    ["a wall: fork tips at 1520", [0, 3000], 1480, "forks"],
    ["a beam at 1.7 m: mast face at 450", [1700, 1900], 2550, "mast"],
    ["a beam 0.5 mm over the mast", [2100.5, 2300], null, ""],
    ["a beam that rests on the mast's height", [2100, 2300], 2550, "mast"],
    ["a kerb under everything", [0, 9.5], null, ""],
  ])("%s", (_what, z, meets, piece) => {
    const answer = drive(model(part("thing", box(200, 4000, z), 3100, 0)), [straight(6000)]);
    expect(answer.state).toBe(meets === null ? "clear" : "blocked");
    if (meets === null) return;
    expect(answer.firstContact).toMatchObject({ obstacleId: "thing", piece });
    expect(Math.abs((answer.firstContact?.touchesByMm ?? NaN) - meets)).toBeLessThan(0.01);
  });
  const beam = part("beam", box(200, 4000, [2101, 2300]), 3100, 0);
  it("states the gap under a beam, not the wider one to a rack beside the truck", () => {
    const { state, closest } = drive(model(beam, part("rack", box(6000, 500), 3000, 1500)), [straight(6000)]);
    expect({ state, closest }).toMatchObject({ state: "clear", closest: { obstacleId: "beam", piece: "mast" } });
    expect(closest?.gapMm).toBeLessThanOrEqual(1);
    expect(closest?.gapMm).toBeCloseTo(1, 6);
  });
  it("measures slantwise to something higher up and to the side, and leaves out the floor", () => {
    const slab = part("slab", box(20000, 20000, [-200, 0]), 0, 0), shelf = part("shelf", box(6000, 500, [2140, 2300]), 3000, 780);
    // The mast's side is at 500 and its top at 2100. The shelf starts at 530 and 2140.
    expect(drive(model(slab, shelf), [straight(3000)]).closest).toMatchObject({ obstacleId: "shelf", piece: "mast", gapMm: expect.closeTo(50, 6) });
    expect(drive(model(slab), [straight(3000)])).toMatchObject({ state: "clear", closest: null });
    expect(drive(model(part("kerb", box(200, 4000, [0, 9.5]), 3100, 0)), [straight(6000)]).closest).toMatchObject({ obstacleId: "kerb", piece: "forks", gapMm: expect.closeTo(0.5, 6) });
  });
  it("measures heights from the floor it drives on, for modelled and declared things alike", () => {
    for (const elevationMm of [3048.1, -1200]) {
      const upstairs = modelAt(elevationMm, beam), over = (z0: number) => declared({ id: "sign", kind: "box", x: [2000, 2100], y: [-900, 900], z: [z0, 2600] });
      expect(drive(upstairs, [straight(6000)], over(2100.5))).toMatchObject({ state: "clear", closest: { obstacleId: "sign", piece: "mast", gapMm: expect.closeTo(0.5, 6) } });
      expect(drive(upstairs, [straight(6000)], over(2099)).firstContact).toMatchObject({ obstacleId: "sign", piece: "mast" });
      expect(drive(modelAt(elevationMm, part("low", box(200, 4000, [2099, 2300]), 3100, 0)), [straight(6000)]).firstContact).toMatchObject({ obstacleId: "low", piece: "mast" });
    }
  });
  it("calls an exact touch a contact, whether the thing is modelled or declared", () => {
    const face = declared({ id: "face", kind: "box", x: [1520, 2520], y: [-500, 500], z: [0, 3000] });
    for (const answer of [drive(model(part("face", box(1000, 1000), 2020, 0)), [straight(-500)]), drive(model(), [straight(-500)], face)])
      expect(answer).toMatchObject({ state: "blocked", firstContact: { obstacleId: "face", piece: "forks", touchesByMm: 0 } });
  });
  it("reads a turn of 0 degrees as standing still", () => {
    const pin = declared({ id: "pin", kind: "post", at: [0, 3600], radiusMm: 50, z: [0, 3000] });
    for (const segments of [[straight(0)], [arc("left", 0)], [arc("left", 1e-15)], [straight(500), straight(-500), arc("left", 0)]]) {
      const answer = drive(model(), segments, pin);
      expect(answer).toMatchObject({ state: "clear", closest: { obstacleId: "pin" } });
      expect(answer.closest?.gapMm).toBeCloseTo(3600 - 50 - 560, 6);
    }
  });
  it("drives a very wide turn", () => {
    expect(drive(model(), [arc("left", 20, 1e8)])).toMatchObject({ state: "clear", halt: null });
    expect(drive(model(), [arc("left", 20, 1e10)]).halt?.detail).toContain("1,000 km");
  });
  it.each([0, 1e8])("tells a slab edge that leans 0.05 mm from a square one, %d mm from the origin", (far) => {
    // The chassis side, at 560, passes only the end that leans away. The box round the slab doesn't show that.
    const ledge = (lean: number) => {
      const outline = [[0, lean], [1000, 0], [1000, 500], [0, 500]].map(([x = 0, y = 0]) => ({ x: far + x, y: 559.99 + y }));
      return rec("ledge", "slab", { level: "floor", thickness: 500, outline, placement: { kind: "area", levelId: "floor", offsetMm: 900, vertical: "top", outline } });
    };
    const beside = (lean: number) => drive(model([ledge(lean)]), [straight(10)], { start: { x: far - 100, y: 0, headingDeg: 0 } });
    expect(beside(0)).toMatchObject({ state: "blocked", unresolved: [], coverage: [{ id: "ledge", grade: "exact" }] });
    expect(beside(0.05)).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["ledge"] });
  });
  it("reads a turned box as itself, and anything else as the box round it", () => {
    const diamond = (at: number) => drive(model(part("post", box(1000, 1000), 5000, at, 45)), [straight(8000)]);
    // The diamond's corner reaches 500 * sqrt(2) towards the truck, whose widest side is at 570.
    expect(diamond(570 + 500 * Math.SQRT2 + 0.01).state).toBe("clear");
    expect(diamond(570 + 500 * Math.SQRT2 - 0.01)).toMatchObject({ state: "blocked", firstContact: { piece: "counterweight" } });
    const round = drive(model(part("drum", { kind: "cylinder", center: [0, 0, 1500], radius: 300, height: 3000, axis: "z" }, 5000, 0)), [straight(6000)]);
    expect(round).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["drum"], firstContact: null });
    // The drum's near side is at 4700. A square round it, turned any way, can stop the truck early by at most its corner, never late.
    expect(round.clearBeforeMm).toBeLessThanOrEqual(4700 - 1520);
    expect(round.clearBeforeMm).toBeGreaterThan(4700 - 1520 - 310 * (Math.SQRT2 - 1));
  });
  it("finds a round post that passes through a thin bumper between the ends of a turn", () => {
    const bumper: SteeredVehicle = { wheelbaseMm: 2800, maxSteerDeg: 35, pieces: [{ id: "bumper", x: [2999, 3001], y: [-1000, 1000], z: [200, 400] }] };
    // After 2.0625 degrees the post's centre is at (3000, 0) in the vehicle's frame.
    const a = 2.0625 * rad;
    const pin = (radiusMm: number) => declared({ id: "pin", kind: "post", at: [3000 * Math.cos(a) + 5500 * Math.sin(a), 5500 + 3000 * Math.sin(a) - 5500 * Math.cos(a)], radiusMm, z: [0, 1000] });
    for (const radiusMm of [0, 1, 35]) {
      const answer = drive(model(), [arc("left", 4, 5500)], { vehicle: bumper, ...pin(radiusMm) });
      expect(answer).toMatchObject({ state: "blocked", firstContact: { obstacleId: "pin", piece: "bumper" } });
      expect(answer.firstContact?.touchesByMm).toBeLessThan(5500 * a);
    }
  });
  it("sees something already across the truck, with no corner of either inside the other", () => {
    expect(drive(model(part("bar", box(6000, 100), 0, 0, 20)), [straight(10)]).firstContact).toMatchObject({ obstacleId: "bar", clearBeforeMm: 0, touchesByMm: 0 });
  });
});

describe("what can't be proven never reads clear", () => {
  const open = [straight(1000)];
  it("stops at a turn tighter than the steering lock, and allows one right at it", () => {
    const tightest = 1650 / Math.tan(75 * rad);
    expect(drive(model(), [straight(1000), arc("left", 10, tightest)]).state).toBe("clear");
    expect(drive(model(), [straight(1000), arc("left", 10, tightest - 0.1), straight(1000)])).toMatchObject({ state: "not-proven", lengthMm: 1000, clearBeforeMm: 1000, halt: { reason: "steering-lock", segment: 1 } });
  });
  it.each<[string, Partial<VehicleMove>]>([
    ["no pieces", { vehicle: { ...truck, pieces: [] } }],
    ["a piece inside out", { vehicle: { ...truck, pieces: [{ id: "p", x: [10, -10], y: [-1, 1], z: [1, 2] }] } }],
    ["a lock past 90 degrees", { vehicle: { ...truck, maxSteerDeg: 91 } }],
    ["no wheelbase", { vehicle: { ...truck, wheelbaseMm: 0 } }],
    ["no segments", { segments: [] }],
    ["a length that isn't a number", { segments: [straight(NaN)] }],
    ["more than a full circle", { segments: [arc("left", 361)] }],
    ["a segment that is neither a straight nor an arc", { segments: [{ ...arc("left", 90, 100), kind: "turn" } as unknown as DriveSegment] }],
    ["an obstacle that is neither a box nor a post", declared({ id: "o", kind: "drum", at: [0, 9000], radiusMm: 1, z: [0, 1] } as unknown as DeclaredObstacle)],
    ["a level that isn't there", { levelId: "nowhere" }],
    ["a part that isn't there", { partId: "nothing" }],
    ["a start that isn't a place", { start: { x: Infinity, y: 0, headingDeg: 0 } }],
    ["two obstacles with one id", declared({ id: "o", kind: "post", at: [0, 9000], radiusMm: 1, z: [0, 1] }, { id: "o", kind: "post", at: [0, 8000], radiusMm: 1, z: [0, 1] })],
    ["an obstacle with no size", declared({ id: "o", kind: "post", at: [0, 0], radiusMm: NaN, z: [0, 1] })],
  ])("%s", (_what, more) => {
    expect(drive(model(), open, more)).toMatchObject({ state: "not-proven", clearBeforeMm: 0, halt: { reason: "invalid-input" } });
  });
  it("refuses a null turn instead of checking a stationary truck beside the rack", () => {
    const rack = model(part("rack", box(4000, 1000), 0, -1500));
    const turn = arc("left", 90);
    expect(drive(rack, [turn]).state).toBe("blocked");
    expect(drive(rack, [arc("left", 0)]).state).toBe("clear");
    // Untyped callers can send a missing angle as null.
    const untyped: object = { deg: null };
    expect(drive(rack, [{ ...turn, ...untyped }])).toMatchObject({
      state: "not-proven", clearBeforeMm: 0, halt: { reason: "invalid-input", segment: 0 },
    });
  });
  it("doesn't name a first hit when another piece may have met the same part sooner", () => {
    // One part: a low wedge that the forks may reach from 2,680, and a block over it that the chassis surely meets at 4,550.
    type Outline = readonly (readonly [number, number])[];
    const stand = (...solids: { at: Outline; z: Span }[]) => {
      const lines = solids.map(({ at }, k) => at.map((_, i) => ({ id: `s${k}e${i}`, kind: "line", a: `s${k}p${i}`, b: `s${k}p${(i + 1) % at.length}` })));
      const definition = { familyName: "Test", typeName: "stand", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: [], symbol: [], connectors: [], tagFields: [],
        source: { kind: "builtin", libraryVersion: "1" }, model: { schema: 2, id: "stand", planDisplay: "model", referencePlanes: [], symbols: [], types: [],
          sketches: solids.map(({ at }, k) => ({ id: `s${k}`, name: `s${k}`, plane: "base", constraints: at.map(([u, v], i) => ({ kind: "fix", point: `s${k}p${i}`, u, v })),
            points: at.map(([u, v], i) => ({ id: `s${k}p${i}`, u, v })), entities: lines[k] })),
          profiles: solids.map((_, k) => ({ id: `r${k}`, name: `r${k}`, sketch: `s${k}`, outer: { edges: lines[k]?.map((l) => l.id) } })),
          features: solids.map(({ z }, k) => ({ id: `f${k}`, name: `f${k}`, kind: "extrude", profile: `r${k}`, start: z[0], end: z[1], operation: "join" })) } };
      return drive(model([rec("stand-type", "part_type", { definition }), rec("stand", "part", { typeId: "stand-type", levelId: "floor", position: { x: 5000, y: 0 }, offsetMm: 0, rotationDeg: 0, values: {}, mark: "stand" })]), [straight(6000)]);
    };
    const wedge = (x: number) => ({ at: [[x, 0], [x + 600, -300], [x + 600, 300]] as Outline, z: [0, 60] as Span });
    const block = { at: [[0, -500], [1000, -500], [1000, 500], [0, 500]] as Outline, z: [300, 700] as Span };
    const alone = stand(block), both = stand(wedge(-800), block);
    expect(alone).toMatchObject({ state: "blocked", unresolvedEvidence: [], firstContact: { piece: "chassis" } });
    expect(alone.firstContact?.touchesByMm).toBeCloseTo(4550, 2);
    expect(both).toMatchObject({ state: "blocked", firstContact: null, contacts: [{ obstacleId: "stand", piece: "chassis", touchesByMm: alone.firstContact?.touchesByMm }],
      unresolved: ["stand"], unresolvedEvidence: [{ obstacleId: "stand", piece: "forks", reason: "checked-as-the-box-round-it", earliestPossibleMm: both.clearBeforeMm }] });
    expect(both.clearBeforeMm).toBeLessThanOrEqual(2680);
    // One that can only start after the sure hit changes nothing about which came first.
    expect(stand(wedge(3000), block).firstContact).toEqual(alone.firstContact);
  });
  it("an unknown list of linked models, or something it can't read", () => {
    const spec: VehicleMove = { kind: "vehicle", vehicle: truck, levelId: "floor", start: { x: 0, y: 0, headingDeg: 0 }, segments: open };
    expect(checkVehicleMove(model(), spec, linkedMoveBounds([]))).toMatchObject({ state: "not-proven", clearBeforeMm: 0, unresolved: ["$linked-inventory"], halt: null });
    expect(drive(model([rec("mystery", "part", { typeId: "missing", levelId: "floor", position: { x: 9e5, y: 0 }, rotationDeg: 0, values: {} })]), open)).toMatchObject({ state: "not-proven", unresolved: ["mystery"] });
  });
  it("leaves out only the part it stands for, and says so", () => {
    const m = model(part("truck", box(2000, 1000, [50, 1000]), 0, 0));
    expect(drive(m, open).firstContact).toMatchObject({ obstacleId: "truck", touchesByMm: 0 });
    const answer = drive(m, open, { partId: "truck" });
    expect(answer.state).toBe("clear");
    expect(answer.coverage).toContainEqual({ id: "truck", grade: "reference", reason: "the-vehicle-itself" });
  });
  it("won't leave out a part that stands somewhere else, or an obstacle named like a part", () => {
    const rack = model(part("rack", box(1000, 1000), 5000, 0));
    expect(drive(rack, [straight(8000)], { partId: "rack" })).toMatchObject({ state: "not-proven", clearBeforeMm: 0, halt: { reason: "invalid-input" } });
    expect(drive(rack, [straight(8000)], declared({ id: "rack", kind: "post", at: [0, 9000], radiusMm: 1, z: [0, 1] })).halt?.reason).toBe("invalid-input");
  });
  it("places a part whose body it can't read by its insertion point", () => {
    const unread = (x: number) => drive(model([rec("mystery", "part", { typeId: "missing", levelId: "floor", position: { x, y: 0 }, rotationDeg: 0, values: {} })]), open, { partId: "mystery" });
    expect(unread(0).state).toBe("clear");
    expect(unread(5000)).toMatchObject({ state: "not-proven", halt: { reason: "invalid-input" } });
  });
  it("goes stale when the floor it drives on moves", () => {
    expect(drive(modelAt(100), open).basis.moveKey).not.toBe(drive(model(), open).basis.moveKey);
  });
});

describe("random drives", () => {
  type Pt = readonly [number, number];
  const at = ([x, y, h]: readonly [number, number, number], [u, v]: Pt): Pt => [x + Math.cos(h) * u - Math.sin(h) * v, y + Math.sin(h) * u + Math.cos(h) * v];
  const ring = ([x0, x1]: Span, [y0, y1]: Span): Pt[] => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const edges = (p: readonly Pt[]) => p.map((a, i) => [a, p[(i + 1) % p.length] ?? a] as const);
  /** 0 when they overlap, else the least distance between two convex outlines. */
  const apart = (p: readonly Pt[], q: readonly Pt[]) => {
    const split = [...edges(p), ...edges(q)].some(([a, b]) => {
      const side = (r: readonly Pt[]) => r.map((c) => (b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]));
      return Math.min(...side(p)) > Math.max(...side(q)) || Math.min(...side(q)) > Math.max(...side(p));
    });
    const near = (r: readonly Pt[], s: readonly Pt[]) => r.flatMap((c) => edges(s).map(([a, b]) => {
      const dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / (dx * dx + dy * dy)));
      return Math.hypot(c[0] - a[0] - t * dx, c[1] - a[1] - t * dy);
    }));
    return split ? Math.min(...near(p, q), ...near(q, p)) : 0;
  };
  it("agree with stepping along the drive, never farther than the gap allows (600 drives, not a proof)", () => {
    let seed = 7;
    const rnd = (lo: number, hi: number) => lo + (hi - lo) * ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let hits = 0, misses = 0;
    for (let i = 0; i < 600; i++) {
      const x: Span = [rnd(-2500, 500), rnd(600, 2500)], y: Span = [rnd(-900, -100), rnd(100, 900)], heading = rnd(-180, 180);
      const radiusMm = rnd(900, 6000), side = rnd(0, 1) < 0.5 ? "left" : "right", deg = rnd(10, 200) * (rnd(0, 1) < 0.5 ? 1 : -1), wide = rnd(10, 1200), deep = rnd(10, 1200), rot = rnd(-180, 180);
      const [cx, cy] = [rnd(-5000, 5000), rnd(-5000, 5000)], thing = ring([-wide, wide], [-deep, deep]).map((c) => at([cx, cy, rot * rad], c));
      const answer = drive(model(part("thing", box(2 * wide, 2 * deep), cx, cy, rot)), [arc(side, deg, radiusMm)],
        { vehicle: { wheelbaseMm: 1000, maxSteerDeg: 80, pieces: [{ id: "body", x, y, z: [100, 900] }] }, start: { x: 0, y: 0, headingDeg: heading } });
      // No point of the vehicle moves farther than this for each millimetre driven.
      const speed = 1 + Math.hypot(Math.max(...x.map(Math.abs)), Math.max(...y.map(Math.abs))) / radiusMm;
      const outline = (mm: number) => {
        const turn = (side === "left" ? 1 : -1) * Math.sign(deg) * mm / radiusMm, r = side === "left" ? radiusMm : -radiusMm, h = heading * rad;
        return ring(x, y).map((c) => at([r * (Math.sin(h + turn) - Math.sin(h)), r * (Math.cos(h) - Math.cos(h + turn)), h + turn], c));
      };
      let mm = 0, meets: number | null = null, least = Infinity;
      for (;;) {
        const gap = apart(outline(mm), thing);
        least = Math.min(least, gap);
        if (gap < 1e-7) { meets = mm; break; }
        if (mm >= answer.lengthMm) break;
        mm = Math.min(answer.lengthMm, mm + gap / speed);
      }
      if (meets === null) {
        misses++;
        expect(answer.state).toBe("clear");
        expect(answer.closest?.gapMm).toBeLessThanOrEqual(least + 1e-6);
      } else {
        hits++;
        expect(answer.state).toBe("blocked");
        expect(answer.clearBeforeMm).toBeLessThanOrEqual(meets + 1e-3);
        expect(answer.firstContact?.touchesByMm).toBeGreaterThanOrEqual(meets - 1e-6);
        expect((answer.firstContact?.touchesByMm ?? NaN) - answer.clearBeforeMm).toBeLessThan(0.01);
      }
    }
    expect(Math.min(hits, misses)).toBeGreaterThan(100);
  });
});

it.each<[number, number, number, Span, number, number]>([
  [1e19, 90, 40, [0, 1200], 300, 0.1],
  [1e9, 966617827, 0.1, [-994.0349097511421, -122.05264518213018], 2, 0.01],
])("doesn't let an earlier small gap hide a contact after a shallow turn (radius %s)", (radiusMm, headingDeg, size, at, travelMm, gap) => {
  const half = size / 2;
  const vehicle: SteeredVehicle = { wheelbaseMm: 300, maxSteerDeg: 35, pieces: [{ id: "body", x: [-half, half], y: [-half, half], z: [1, 100] }] };
  const radius = size === 40 ? 1 : 0.001;
  const above: DeclaredObstacle = { id: "above", kind: "post", at: [0, 0], radiusMm: radius, z: [100 + gap, 101] };
  const hit: DeclaredObstacle = { id: "hit", kind: "post", at, radiusMm: radius, z: [0, 110] };
  const segments = [arc("left", 1000 / radiusMm * 180 / Math.PI, radiusMm), straight(travelMm)];
  for (const obstacles of [[above, hit], [hit, above], [hit]]) {
    const actual = drive(model(), segments, { vehicle, start: { x: 0, y: 0, headingDeg }, ...declared(...obstacles) });
    expect(actual.state).toBe("not-proven");
    expect(actual.unresolved).toContain("hit");
    expect(actual.halt).toBeNull();
  }
  if (radiusMm === 1e9) {
    expect(drive(model(), segments, { vehicle, start: { x: 0, y: 0, headingDeg: headingDeg % 360 }, ...declared(above, hit) })).toMatchObject({ state: "blocked", firstContact: { obstacleId: "hit" } });
  }
});

describe("room for rounding round a declared thing", () => {
  const body = (y: Span, z: Span): SteeredVehicle => ({ wheelbaseMm: 1000, maxSteerDeg: 80, pieces: [{ id: "body", x: [-500, 500], y, z }] });
  it("one size given in feet and in inches is still a touch, overhead and beside", () => {
    // What units.ft and units.in hand over: 6 ft is 1828.8000000000002 mm and 72 in is 1828.8 mm.
    const feet = (n: number) => (n * 0.3048) / 0.001, inches = (n: number) => (n * 0.0254) / 0.001;
    expect(feet(6)).toBeGreaterThan(inches(72));
    for (let ft = 1; ft <= 40; ft++) for (const [mine, its] of [[feet(ft), inches(12 * ft)], [inches(12 * ft), feet(ft)]] as const) {
      const beam = declared({ id: "beam", kind: "box", x: [2000, 2100], y: [-900, 900], z: [its, its + 300] });
      expect(drive(model(), [straight(4000)], { vehicle: body([-400, 400], [0, mine]), ...beam })).toMatchObject({ state: "blocked", firstContact: { obstacleId: "beam" } });
      const wall = declared({ id: "wall", kind: "box", x: [2000, 2100], y: [its, its + 300], z: [0, 3000] });
      expect(drive(model(), [straight(4000)], { vehicle: body([-400, mine], [0, 900]), ...wall })).toMatchObject({ state: "blocked", firstContact: { obstacleId: "wall" } });
    }
  });
  it("a height worked out from two elevations up a hill is still a touch", () => {
    // 897,475.9 less 896,038.7 comes to 1437.2000000000698.
    const floorMm = 896_038.7, under = 897_475.9 - floorMm;
    expect(under).toBeGreaterThan(1437.2);
    const beam = declared({ id: "beam", kind: "box", x: [2000, 2100], y: [-900, 900], z: [under, under + 300] });
    expect(drive(modelAt(floorMm), [straight(4000)], { vehicle: body([-400, 400], [0, 1437.2]), ...beam }).state).toBe("blocked");
  });
});
