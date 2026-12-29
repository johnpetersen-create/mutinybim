/** @jest-environment node */
import { runInNewContext } from "node:vm";
import { DEFAULT_SETTINGS, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { checkStraightMove, checkTurnMove, isMoveAnswerCurrent, linkedMoveBounds, type TurnMove, type TurnMoveAnswer } from "@permitzip/bim-moves";
import { checks, defineScript, runScript, searchReference, sliceModel, units, type MoveCheckSpec } from "../src";

installFirstPartyAddOns();
const deg = (v: number) => units.of("angle", v, "deg");
const turn: TurnMove = { kind: "turn", partId: "leaf", localAxis: [0, 0, 1], fromDeg: 0, toDeg: 90 };
const box = (center: number[], size: number[]) => ({ kind: "box", center, size });
const leaf = box([500, 0, 0], [1000, 40, 2100]);
const bed = box([-40, 1720, 0], [800, 2000, 550]);
const rail = (y: number) => box([0, y+25, 0], [2400, 50, 100]);
const row = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, ...data } as BimElement);

function scene(obstacles: Record<string, unknown[]>, moving: unknown[] = [leaf], placement = {}): ModelState {
  const elements = [row("floor", "level", { name: "Floor", elevationMm: 3000 })];
  for (const [id, geometry] of Object.entries({ leaf: moving, ...obstacles })) {
    const typeId = id + "-type";
    elements.push(row(typeId, "part_type", { definition: {
      familyName: "Hinge", typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [],
      geometry, symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" },
    } }), row(id, "part", { typeId, levelId: "floor", position: { x: 100, y: 200 }, offsetMm: 1050,
      rotationDeg: 0, values: {}, mark: id, ...placement }));
  }
  return { modelId: "hinge", revision: 1 as ModelState["revision"], connections: [], settings: DEFAULT_SETTINGS,
    elements: Object.fromEntries(elements.map(e => [e.id, e])) };
}

function present<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("the answer leaves this out");
  return value;
}

function brackets(a: TurnMoveAnswer, expected: number) {
  expect(a.state).toBe("blocked");
  const { loDeg, hiDeg, widthDeg } = present(a.firstContactDeg);
  expect(loDeg).toBeLessThanOrEqual(expected);
  expect(hiDeg).toBeGreaterThanOrEqual(expected);
  expect(widthDeg).toBeCloseTo(hiDeg-loDeg, 10);
  expect(widthDeg).toBeLessThanOrEqual(0.001);
  expect(a.contacts[0]?.overlapMm).toBeGreaterThan(0);
  expect(a.prefix.includesLimit).toBe(false);
}

// The bed's near corner touches the long side when 720 cos θ − 360 sin θ = 20.
const bedAngle = (Math.atan2(720, 360) - Math.asin(20/Math.hypot(360, 720))) * 180/Math.PI;
it.each([{}, { rotationDeg: 37 }, { rotationDeg: 41, mount: "on_side" }, { mount: "turned_over" }])(
  "a mounted leaf reaches the bed near 62 degrees through the typed public kit %j", async placement => {
    const model = scene({ bed: [bed] }, [box([0, 0, 0], [1000, 40, 2100])], placement);
    // Re-centre the leaf, shifting the bed in the same local frame.
    const centered = scene({ bed: [box([-540, 1720, 0], bed.size)] }, [box([0, 0, 0], [1000, 40, 2100])], placement);
    const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
      ctx.report("turn", await checks.move(ctx, { kind: "turn", partId: "leaf", localAxis: [0, 0, 2],
        localPivot: [units.m(-0.5), units.mm(0), units.mm(0)], from: deg(0), to: deg(90) }));
    } });
    const out = await runScript(script, { slice: sliceModel(centered, { all: true }, [], [], {}, { moveLinkInventoryComplete: true }),
      values: {}, scriptHash: "sha256:turn" });
    const a = out.report?.[0]?.value as unknown as TurnMoveAnswer;
    brackets(a, bedAngle);
    expect(a.contacts[0]).toMatchObject({ partId: "leaf", obstacleId: "bed" });
    expect(a.basis).toMatchObject({ contact: "closed", toleranceMm: 0 });
    expect(isMoveAnswerCurrent(a, checkTurnMove(model, turn, []))).toBe(false);
  });

it("solves a 30 degree stop and bounds an interior minimum, including its measured pose", () => {
  // Leading corner height = 1000 sin θ + 20 cos θ.
  brackets(checkTurnMove(scene({ stop: [rail(500 + 10*Math.sqrt(3))] }), turn, []), 30);
  const clear = checkTurnMove(scene({ stop: [rail(1025)] }), turn, []);
  expect(clear.state).toBe("clear");
  expect(clear.prefix).toEqual({ travelDeg: 90, includesLimit: true, limits: [] });
  const gap = present(clear.minimumClearance), upperMm = present(gap.upperMm), actual = 1025-Math.hypot(1000,20);
  expect(gap.obstacleId).toBe("stop");
  expect(gap.lowerMm).toBeLessThanOrEqual(actual);
  expect(upperMm).toBeGreaterThanOrEqual(actual);
  expect(upperMm-gap.lowerMm).toBeLessThanOrEqual(0.01);
  const rad = present(gap.atDeg)*Math.PI/180;
  expect(gap.upperMm).toBeCloseTo(1025-1000*Math.sin(rad)-20*Math.cos(rad), 6);
});

it("checks one synthetic bay leaf against an overhead operator from both ends", () => {
  // Inspired by Station 9, City of Winnipeg tender 543-2022B (CC BY 4.0).
  // Invented dimensions, one leaf only. No closure or site detail.
  const m = scene({ operator: [box([550, 550, 1000], [380, 360, 200])] });
  const forward = checkTurnMove(m, turn, []);
  const reverse = checkTurnMove(m, { ...turn, fromDeg: 90, toDeg: 0 }, []);
  brackets(forward, (Math.atan2(370,740)-Math.asin(20/Math.hypot(370,740)))*180/Math.PI);
  brackets(reverse, (Math.atan2(730,360)+Math.asin(20/Math.hypot(730,360)))*180/Math.PI);
  expect(forward.contacts[0]?.atDeg).toBeCloseTo(25.18, 2);
  expect(reverse.contacts[0]?.atDeg).toBeCloseTo(65.16, 2);
  // From 70 degrees on the swing itself is free, but the leaf hangs at 0 and meets the operator on its way there.
  expect(checkTurnMove(m, { ...turn, fromDeg: 70 }, [])).toMatchObject({ state: "not-proven", contacts: [], unresolvedEvidence: [{ obstacleId: "operator", reason: "way-to-the-start-not-clear" }] });
  expect(checkTurnMove(m, { ...turn, toDeg: 20 }, []).state).toBe("clear");
});

it("a door leaf stops at a duct or a column at the angle worked by hand, and clears the slab it stands above", () => {
  const partition = { level: "Floor" };
  const plan = [[-2000, -2000], [3000, -2000], [3000, 3000], [-2000, 3000]].map(([x, y]) => ({ x, y }));
  const slab = row("slab", "slab", { partition, outline: plan, thickness: 200 });
  // The hinge stands at 100, 200. The duct crosses the leaf's upper part, its near face 500 mm from the hinge.
  const duct = row("duct", "run_segment", { levelId: "floor", links: {}, branches: [], domain: "duct", size: { shape: "rect", width: 200, height: 150 },
    start: { x: -1000, y: 800, z: 1950 }, end: { x: 2000, y: 800, z: 1950 } });
  // Its near face is 450 mm from the hinge, 750 to 1050 mm along: where the leaf's end comes round.
  const column = row("column", "column", { partition, position: { x: 1000, y: 800 }, size: { x: 300, y: 300 }, height: 3000, material: "concrete" });
  const bare = scene({}, [leaf], { offsetMm: 1060 });
  const swing = (...extra: BimElement[]) =>
    checkTurnMove({ ...bare, elements: { ...bare.elements, ...Object.fromEntries([slab, ...extra].map(e => [e.id, e])) } }, turn, []);
  const clear = swing();
  expect(clear).toMatchObject({ state: "clear", unresolved: [], minimumClearance: { obstacleId: "slab" } });
  expect(clear.minimumClearance?.lowerMm).toBeCloseTo(10, 2);
  // The leaf's leading corner stands 1000 sin t + 20 cos t out from the hinge.
  const outAt = (mm: number) => (Math.asin(mm/Math.hypot(1000, 20)) - Math.atan2(20, 1000)) * 180/Math.PI;
  const atDuct = swing(duct);
  brackets(atDuct, outAt(500));
  expect(atDuct.contacts.map(c => c.obstacleId)).toEqual(["duct"]);
  const atColumn = swing(column);
  brackets(atColumn, outAt(450));
  expect(atColumn.contacts.map(c => c.obstacleId)).toEqual(["column"]);
});

it("clears a slab whose long sides are barely out of parallel, turning or sliding", () => {
  // The near edge runs `gap` outside the circle the leaf's corner draws. The far edge is square, so the two differ by under 4.5e-5 radians.
  const len = 1400, tip = Math.hypot(len, 20), wrong: string[] = [];
  for (const gap of [0.1, 0.3, 1]) for (const [back, front] of [[9000, 19_000], [20_000, 10_000], [5000, 35_000]] as const)
    for (const skew of [3e-5, -3e-5, 4.2e-5]) for (const quarter of [0, 1, 2, 3]) {
      const edge = (x: number) => (tip + gap) * Math.hypot(1, skew) + skew * x;
      const outline = [[-back, edge(-back)], [front, edge(front)], [front, 5400], [-back, 5400]].map(([x = 0, y = 0]) => {
        const [c, s] = present([[1, 0], [0, 1], [-1, 0], [0, -1]][quarter]);
        return { x: 100 + x * present(c) - y * present(s), y: 200 + x * present(s) + y * present(c) };
      });
      const bare = scene({}, [box([len / 2, 0, 0], [len, 40, 2100])], { offsetMm: 900, rotationDeg: quarter * 90 });
      const m = { ...bare, elements: { ...bare.elements, slab: row("slab", "slab", { partition: { level: "Floor" }, outline, thickness: 200 }) } };
      const swing = checkTurnMove(m, { ...turn, fromDeg: 12, toDeg: 138 }, []);
      if (swing.state !== "clear" || Math.abs((swing.minimumClearance?.lowerMm ?? 0) - gap) > 0.011)
        wrong.push(`${gap} mm, ${back}, ${skew}, quarter ${quarter}: ${swing.state} ${JSON.stringify(swing.minimumClearance)}`);
    }
  expect(wrong).toEqual([]);
  const outline = [[9066.038626, -5383.949558], [-19209.838615, -5383.949558], [-19209.838615, -1383.454486], [9066.038626, -1384.330402]]
    .map(([x, y]) => ({ x, y }));
  const m = scene({}, [box([0, 0, 0], [1000, 40, 2100])], { offsetMm: 900, position: { x: 8000, y: -1363.9 } });
  const beside = { ...m, elements: { ...m.elements, slab: row("slab", "slab", { partition: { level: "Floor" }, outline, thickness: 200 }) } };
  // The leaf's lower face stands 0.38 mm above the slab's edge.
  expect(checkStraightMove(beside, { partId: "leaf", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 1 }, [])).toMatchObject({ state: "clear", contacts: [] });
});

it("still reports the measured gap to an exact body when an enclosing shape is nearer", () => {
  const near = { id: "outer", bound: { min: { x: 1150, y: 100, z: 4000 }, max: { x: 1200, y: 300, z: 4100 } } };
  const { minimumClearance } = checkTurnMove(scene({ stop: [rail(1100)] }), turn, [near]);
  expect(minimumClearance).toMatchObject({ obstacleId: "stop", upperMm: expect.closeTo(1100-Math.hypot(1000, 20), 2) });
  expect(minimumClearance?.lowerMm).toBeLessThan(50);
});

it("never skips the first of two disjoint hits, including on a repeated revolution", () => {
  const blade = box([0, 0, 0], [2000, 40, 100]);
  const model = scene({ stop: [box([550, 550, 0], [380, 360, 100])] }, [blade]);
  const a = checkTurnMove(model, { ...turn, toDeg: 810 }, []);
  expect(a.firstContactDeg?.hiDeg).toBeCloseTo(25.18, 2);
});

it("touches at the first or last pose, and never clears a tangency between samples", () => {
  const atStart = scene({ stop: [box([1050, 0, 0], [100, 100, 100])] });
  expect(checkTurnMove(atStart, turn, []).firstContactDeg).toEqual({ loDeg: 0, hiDeg: 0, widthDeg: 0 });
  const end = checkTurnMove(scene({ stop: [box([-70, 500, 0], [100, 100, 100])] }), turn, []);
  expect(end.firstContactDeg?.hiDeg).toBe(90);
  expect(end.contacts[0]?.overlapMm).toBe(0);
  const grazing = checkTurnMove(scene({ stop: [rail(Math.hypot(1000,20))] }), turn, []);
  expect(grazing.state).toBe("not-proven");
  expect(grazing.unresolvedEvidence[0]?.reason).toMatch(/grazing|budget/);
  const tangent = checkTurnMove(scene({ stop: [rail(500 + 10*Math.sqrt(3))] }), { ...turn, fromDeg: 30, toDeg: 30 }, []);
  expect(tangent.state).not.toBe("clear");
});

it("keeps a narrow global bracket and deterministic ordering for simultaneous contacts", () => {
  const first = scene({ z: [bed], a: [bed] });
  const second = scene({ a: [bed], z: [bed] });
  const result = checkTurnMove(first, turn, []);
  brackets(result, bedAngle);
  expect(result.contacts.map(c => c.obstacleId)).toEqual(["a", "z"]);
  expect(checkTurnMove(second, turn, [])).toEqual(result);
});

it("keeps earlier uncertainty, outer shapes and compound pieces separate", () => {
  const m = scene({ bed: [bed], later: [rail(990)] }, [box([0,0,0], [5,5,5]), leaf]);
  const a = checkTurnMove(m, turn, linkedMoveBounds([]));
  expect(a.state).toBe("blocked");
  expect(a.contacts.map(c => c.obstacleId)).toEqual(["bed", "later"]);
  expect(a.firstContactDeg).toBeNull();
  expect(a.unresolved).toEqual(["$linked-inventory"]);
  expect(a.prefix.travelDeg).toBe(0);
  const near = { id: "outer", bound: { min: { x: 400, y: 500, z: 4000 }, max: { x: 450, y: 550, z: 4100 } } };
  const uncertain = checkTurnMove(scene({}), turn, [near]);
  expect(uncertain).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["outer"] });
  expect(uncertain.prefix.travelDeg).toBeGreaterThan(0);
  const round = { kind: "cylinder", center: [500, 0, 0], radius: 60, height: 500, axis: "z" };
  expect(checkTurnMove(scene({}, [round]), turn, [near])).toMatchObject({ state: "not-proven", contacts: [] });
  const concave = { kind: "extrusion", z: -50, height: 100,
    profile: [[0,-20], [1000,-20], [1000,20], [50,20], [50,60], [0,60]] };
  const hull = checkTurnMove(scene({ bed: [bed] }, [concave]), turn, []);
  expect(hull).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["bed"] });
  expect(hull.unresolvedEvidence[0]?.reason).toBe("moving-body-is-outer");
  const far = { id: "outer", bound: { min: { x: 1e4, y: 500, z: 4000 }, max: { x: 2e4, y: 550, z: 4100 } } };
  expect(checkTurnMove(scene({}), turn, [far])).toMatchObject({ state: "clear", minimumClearance: { upperMm: null, atDeg: null } });
});

it("refuses invalid frames even in empty space and expires an answer when its pivot moves", () => {
  const m = scene({});
  for (const spec of [{ ...turn, localAxis: [0,0,0] as const }, { ...turn, toDeg: NaN }, { ...turn, partId: "missing" }])
    expect(checkTurnMove(m, spec, []).state).toBe("not-proven");
  const a = checkTurnMove(m, turn, []);
  expect(isMoveAnswerCurrent(a, checkTurnMove(m, { ...turn, localPivotMm: [30,0,0] }, []))).toBe(false);
  expect(checkTurnMove(m, { ...turn, toDeg: 0 }, []).prefix).toMatchObject({ travelDeg: 0, includesLimit: true });
  expect(searchReference("door swing").slice(0, 10).map(h => h.name)).toContain("checks.move");
});

it("refuses a pivot it can't read instead of turning about the insertion point", async () => {
  // Hinged at its end the leaf meets the post near 84 degrees. About its middle it would read clear.
  const m = scene({ post: [box([-450, 900, 0], [50, 50, 2100])] }, [box([0, 0, 0], [1000, 40, 2100])]);
  const { mm } = units, hinge = [mm(-500), mm(0), mm(0)] as const;
  const malformed: object[] = [{ localPivot: [-500, 0, 0] }, { localPivot: hinge.slice(0, 2) }, { localPivot: [...hinge, mm(0)] }, { localPivot: null }, { localPivot: undefined },
    { localPivot: [deg(1), mm(0), mm(0)] },
    { localPivot: [{ kind: "length", value: null }, mm(0), mm(0)] }, { localPivot: [{ kind: "length", value: "" }, mm(0), mm(0)] }, { localPivot: { x: hinge[0], y: hinge[1], z: hinge[2] } }, { localPivotMm: [-500, 0, 0] }, { pivot: hinge }];
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
    const spec = { kind: "turn", partId: "leaf", localAxis: [0, 0, 1], from: deg(0), to: deg(90) } as const;
    const hinged = await checks.move(ctx, { ...spec, localPivot: hinge });
    const middle = await checks.move(ctx, spec);
    for (const extra of malformed) await expect(checks.move(ctx, { ...spec, ...extra })).rejects.toThrow(/localPivot/);
    const badAngles: object[] = [null, "", true, [0]].map(value => ({ to: { kind: "angle", value } }));
    for (const extra of badAngles) await expect(checks.move(ctx, { ...spec, localPivot: hinge, ...extra })).rejects.toThrow(/angles/);
    expect((await checks.move(ctx, { ...spec, localPivot: hinge, to: deg(0) })).state).toBe("clear");
    ctx.report("states", [hinged.state, middle.state]);
  } });
  const out = await runScript(script, { slice: sliceModel(m, { all: true }, [], [], {}, { moveLinkInventoryComplete: true }), values: {}, scriptHash: "sha256:pivot" });
  expect(out.report?.[0]?.value).toEqual(["blocked", "clear"]);
});

it("does not coerce malformed axes and raw angles to a clear turn", () => {
  const m = scene({ stop: [rail(600)] });
  const bad: object[] = [{ fromDeg: null, toDeg: null }, { fromDeg: "0", toDeg: "20" },
    { localAxis: ["0", "0", "1"], toDeg: 20 }, { localAxis: [false, false, true], toDeg: 20 }];
  for (const extra of bad) expect(checkTurnMove(m, { ...turn, ...extra }, [])).toMatchObject({
    state: "not-proven", prefix: { travelDeg: 0, includesLimit: false },
  });
  expect(checkTurnMove(m, { ...turn, toDeg: 20, localAxis: [0, 0, 2] }, []).state).toBe("clear");
  expect(checkTurnMove(m, turn, []).state).toBe("blocked");
});

it("takes a move whose kind is only known when the script runs", async () => {
  const { mm } = units;
  const specs: MoveCheckSpec[] = [{ kind: "slide", partId: "leaf", localAxis: [1, 0, 0], from: mm(0), to: mm(100) },
    { kind: "turn", partId: "leaf", localAxis: [0, 0, 1], from: deg(0), to: deg(90) }];
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
    const answers: { state: string }[] = [];
    for (const spec of specs) answers.push(await checks.move(ctx, spec));
    ctx.report("states", answers.map(a => a.state));
  } });
  const out = await runScript(script, { slice: sliceModel(scene({}), { all: true }, [], [], {}, { moveLinkInventoryComplete: true }), values: {}, scriptHash: "sha256:either" });
  expect(out.report?.[0]?.value).toEqual(["clear", "clear"]);
});

it("distinguishes lengths from angles at the kit boundary", async () => {
  const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
    await expect(checks.move(ctx, { kind: "turn", partId: "leaf", localAxis: [0,0,1],
      from: units.mm(0), to: deg(90) })).rejects.toThrow();
    ctx.report("checked", true);
  } });
  const result = await runScript(script, { slice: sliceModel(scene({}), { all: true }), values: {}, scriptHash: "sha256:turn-units" });
  expect(result.report?.[0]?.value).toBe(true);
});

describe("a turn on a named floor", () => {
  const floor = box([0, 0, -1100], [6000, 6000, 100]);
  const onFloor = { ...turn, restsOn: ["deck"] };
  const room = scene({ deck: [floor] });
  it("excuses only named supports for an upright turn, including its approach", () => {
    const plain = checkTurnMove(room, turn, []);
    expect(plain.state).toBe("blocked");
    for (const z of [1, -2]) {
      const answer = checkTurnMove(room, { ...onFloor, fromDeg: 10, localAxis: [0, 0, z] }, []);
      expect(answer.state).toBe("clear");
      expect(answer.coverage.find(c => c.id === "deck")?.reason).toMatch(/; stood-on-and-excused$/);
      expect(answer.basis.moveKey).not.toBe(plain.basis.moveKey);
    }
    const sunk = scene({ deck: [box([0, 0, -1099], floor.size)] });
    expect(checkTurnMove(sunk, onFloor, []).state).toBe("blocked");
    for (const localAxis of [[1, 0, 0], [0, 0.0001, 1]] as const) {
      expect(checkTurnMove(room, { ...onFloor, localAxis }, []).state).toBe("blocked");
    }
    expect(checkTurnMove(scene({ deck: [floor, rail(720)] }), onFloor, []).state).toBe("blocked");
  });

  it("excuses rails at two heights, each below only what rolls over it, and still finds a post", () => {
    // A stand turning about its insertion point: one foot down at 0 about 2 m out, the other at 350 about 5 m out.
    const feet = [box([2000, 0, 500], [200, 200, 1000]), box([5000, 0, 675], [200, 200, 650])], deck = box([3500, 0, 1050], [3400, 400, 100]);
    const low = box([1700, 700, -50], [1400, 2600, 100]), high = (top: number, x = 4000, y = 2600) => box([x, y, top - 50], [2000, 1500, 100]);
    const spin = (outer: unknown, more: Record<string, unknown[]> = {}, restsOn = ["low", "high"], localAxis: TurnMove["localAxis"] = [0, 0, 1]) =>
      checkTurnMove(scene({ low: [low], high: [outer], ...more }, [...feet, deck]), { ...turn, toDeg: 60, restsOn, localAxis }, []);
    const said = (a: TurnMoveAnswer) => a.coverage.find(c => c.id === "high")?.reason;
    for (const z of [1, -1]) expect(spin(high(350), {}, undefined, [0, 0, z])).toMatchObject({ state: "clear", unresolved: [] });
    expect(said(spin(high(350)))).toMatch(/; stood-on-and-excused$/);
    // A rail a hair too high, one that reaches in under the lower foot, or a tilted axis is never excused.
    for (const answer of [spin(high(350.01)), spin(high(350, 1500, 2400)), spin(high(350), {}, undefined, [0, 0.0001, 1])]) {
      expect(answer.state).not.toBe("clear");
      expect(said(answer)).toMatch(/; named-as-stood-on-but-not-excused$/);
    }
    expect(spin(high(350), {}, ["low"]).state).not.toBe("clear");
    // Moving the assembly 100 km across the site must not excuse a 15 nm penetration.
    for (const x of [100, 99_990_000]) {
      const model = scene({ low: [low], high: [high(350.000015)] }, [...feet, deck], { position: { x, y: 200 } });
      expect(checkTurnMove(model, { ...turn, toDeg: 60, restsOn: ["low", "high"] }, [])).toMatchObject({
        state: "blocked", contacts: [{ obstacleId: "high" }],
      });
    }
    const post = spin(high(350), { post: [box([0, 5000, 700], [100, 100, 500])] });
    expect(post.state).toBe("clear");
    const met = spin(high(350), { post: [box([2500, 4330, 700], [100, 100, 500])] });
    expect(met).toMatchObject({ state: "blocked", contacts: [{ obstacleId: "post" }] });
  });

  const slide = { partId: "leaf", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 100 } as const;
  it("never certifies one path under the receipt for another", () => {
    const vertical = { ...slide, localAxis: [0, 0, 1] as const, restsOn: ["deck"] };
    const stopped = checkStraightMove(room, vertical, []);
    const axis = jest.fn<readonly [number, number, number], []>(() => slide.localAxis).mockReturnValueOnce(vertical.localAxis);
    const changingSlide = checkStraightMove(room, { ...vertical, get localAxis() { return axis(); } }, []);
    const furnished = scene({ deck: [floor], bed: [bed] });
    const blocked = checkTurnMove(furnished, onFloor, []);
    const angle = jest.fn(() => 10).mockReturnValueOnce(90);
    const changingTurn = checkTurnMove(furnished, { ...onFloor, get toDeg() { return angle(); } }, []);
    for (const [known, changing] of [[stopped, changingSlide], [blocked, changingTurn]] as const) {
      expect(known.state).toBe("blocked");
      expect(changing.state).toBe("not-proven");
      expect(isMoveAnswerCurrent(known, changing)).toBe(false);
    }
    expect(axis).not.toHaveBeenCalled();
    expect(angle).not.toHaveBeenCalled();
  });

  it("preserves ordinary, frozen, null-prototype and cross-realm move receipts", () => {
    const equivalent = <T extends object>(request: T) => {
      const bare = { ...request };
      Object.setPrototypeOf(bare, null);
      const foreign: unknown = runInNewContext("({})");
      if (typeof foreign !== "object" || foreign === null) throw new Error("expected a VM record");
      return [Object.freeze({ ...request }), bare, Object.assign(foreign, request)];
    };
    const supported = { ...slide, restsOn: ["deck"] };
    for (const entry of equivalent(onFloor)) expect(checkTurnMove(room, entry, [])).toEqual(checkTurnMove(room, onFloor, []));
    for (const entry of equivalent(supported)) expect(checkStraightMove(room, entry, [])).toEqual(checkStraightMove(room, supported, []));
  });

  it("refuses unreadable prototypes without invoking inherited getters or losing a bad pivot", () => {
    const read = jest.fn(() => Object);
    const hidden = Object.defineProperty({}, "constructor", { get: read });
    Object.setPrototypeOf(hidden, null);
    const inherited = { ...onFloor };
    Object.setPrototypeOf(inherited, hidden);
    const trap = new Proxy(onFloor, { getPrototypeOf() { throw new Error("unreadable"); } });
    for (const entry of [inherited, trap]) {
      expect(checkTurnMove(room, entry, [])).toMatchObject({ state: "not-proven", prefix: { travelDeg: 0 } });
    }
    const pivot = Object.freeze({ ...turn, restsOn: undefined, localPivotMm: undefined });
    expect(checkTurnMove(room, pivot, [])).toMatchObject({ state: "not-proven", unresolvedEvidence: [{ reason: "invalid-turn-pivot" }] });
    expect(read).not.toHaveBeenCalled();
  });

  it("treats explicit undefined support lists as omitted", () => {
    expect(checkStraightMove(room, Object.assign({}, slide, { restsOn: undefined }), [])).toEqual(checkStraightMove(room, slide, []));
    expect(checkTurnMove(room, Object.assign({}, turn, { restsOn: undefined }), [])).toEqual(checkTurnMove(room, turn, []));
  });

  it.each(["missing", "floor", "leaf", "deck-type", "record"])("withholds both clear answers when %s is not an obstacle", id => {
    const restsOn = ["deck", id];
    const model = { ...room, elements: { ...room.elements, record: row("record", "mechanical.control_point", {}) } };
    const spun = checkTurnMove(model, { ...turn, restsOn }, []);
    const slid = checkStraightMove(model, { ...slide, restsOn }, []);
    for (const answer of [spun, slid]) {
      expect(answer.state).toBe("not-proven");
      expect(answer.unresolved).toEqual([id]);
      expect(answer.unresolvedEvidence).toMatchObject([{ obstacleId: id, reason: "unresolved-resting-support" }]);
    }
    expect(spun.prefix.travelDeg).toBe(0);
    expect(slid.prefix.distanceMm).toBe(0);
  });

  it("keeps real contacts even with a missing support beside the valid one", () => {
    const restsOn = ["deck", "absent"];
    const hit = scene({ deck: [floor], stop: [leaf] });
    for (const a of [checkTurnMove(hit, { ...turn, restsOn }, []), checkStraightMove(hit, { ...slide, restsOn }, [])]) {
      expect(a.state).toBe("blocked");
      expect(a.contacts[0]?.obstacleId).toBe("stop");
      expect(a.unresolved).toEqual(["absent"]);
    }
  });

  it("refuses malformed support lists instead of interpreting a string as individual ids", () => {
    for (const restsOn of ["deck", ["deck", " "], ["deck", 1], null]) {
      expect(checkTurnMove(room, { ...turn, restsOn: restsOn as string[] }, [])).toMatchObject({
        state: "not-proven", prefix: { travelDeg: 0 }, unresolvedEvidence: [{ reason: "invalid-rests-on" }],
      });
    }
  });

  it("never reuses a blocked move key for a support hidden from its receipt", () => {
    const read = jest.fn(() => "deck");
    const changed = Object.defineProperty(["missing"], "0", { enumerable: true, get: read });
    const verify = <T extends { restsOn?: readonly string[] }>(ask: T, check: (spec: T) => Pick<TurnMoveAnswer, "state" | "basis" | "unresolved">) => {
      const plain = check(ask);
      expect(plain.state).toBe("blocked");
      for (const spec of [
        Object.assign(Object.create({ restsOn: ["deck"] }) as object, ask),
        Object.defineProperty({ ...ask }, "restsOn", { value: ["deck"] }),
        Object.defineProperty({ ...ask }, "restsOn", { enumerable: true, get: read }),
        { ...ask, restsOn: changed },
      ]) {
        const answer = check(spec);
        expect(answer.state).toBe("not-proven");
        expect(isMoveAnswerCurrent(plain, answer)).toBe(false);
      }
    };
    verify<TurnMove>(turn, spec => checkTurnMove(room, spec, []));
    verify<Parameters<typeof checkStraightMove>[1]>(slide, spec => checkStraightMove(room, spec, []));
    expect(read).not.toHaveBeenCalled();
  });

  it("refuses scripted support getters before they can change the move", async () => {
    const read = jest.fn(() => ["deck"]);
    const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
      await expect(checks.move(ctx, { kind: "turn", partId: "leaf", localAxis: [0, 0, 1],
        from: deg(0), to: deg(90), get restsOn() { return read(); } })).rejects.toThrow(/restsOn/);
      await expect(checks.move(ctx, { kind: "slide", partId: "leaf", localAxis: [1, 0, 0],
        from: units.mm(0), to: units.mm(100), get restsOn() { return read(); } })).rejects.toThrow(/restsOn/);
      ctx.report("checked", true);
    } });
    const out = await runScript(script, { slice: sliceModel(room, { all: true }), values: {}, scriptHash: "sha256:support-fields" });
    expect(out.report?.[0]?.value).toBe(true);
    expect(read).not.toHaveBeenCalled();
  });

  it("does not drop a malformed support list on a scripted slide", async () => {
    const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
      ctx.report("slide", await checks.move(ctx, { kind: "slide", partId: "leaf", localAxis: [1, 0, 0],
        from: units.mm(0), to: units.mm(100), restsOn: null as unknown as string[] }));
    } });
    const out = await runScript(script, { slice: sliceModel(scene({}), { all: true }, [], [], {}, { moveLinkInventoryComplete: true }),
      values: {}, scriptHash: "sha256:slide-invalid-supports" });
    expect(out.report?.[0]?.value).toMatchObject({ state: "not-proven", unresolvedEvidence: [{ reason: "invalid-rests-on" }] });
  });

  it("keeps an obstacle in the swing through checks.move", async () => {
    const script = defineScript({ kind: "layout", parameters: {}, reads: { all: true }, async run(ctx) {
      ctx.report("turn", await checks.move(ctx, { kind: "turn", partId: "leaf", localAxis: [0, 0, 1],
        from: deg(0), to: deg(90), restsOn: ["deck"] }));
    } });
    const out = await runScript(script, { slice: sliceModel(scene({ deck: [floor], bed: [bed] }), { all: true }, [], [], {}, { moveLinkInventoryComplete: true }),
      values: {}, scriptHash: "sha256:turn-floor" });
    const answer = out.report?.[0]?.value as unknown as TurnMoveAnswer;
    brackets(answer, bedAngle);
    expect(answer.contacts[0]?.obstacleId).toBe("bed");
  });
});
