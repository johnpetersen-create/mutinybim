/** @jest-environment node */
// A cabinet 1000 wide, 600 deep and 1500 high, with a cover on its front (its y minus) that swings on its left edge, and a tray inside that slides out the same way.
import { DEFAULT_SETTINGS, partDefinition, type BimElement, type ModelState, type PartInteraction, type PartModel3, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { checkUseMove, openUses, type UseMove } from "../src";

type Pair = readonly [number, number];
type Data = Record<string, unknown>;
const rec = (id: string, kind: string, data: Data) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "roof" }, ...data }) as unknown as BimElement;

function block(id: string, [x0, x1]: Pair, [y0, y1]: Pair, [start, end]: Pair) {
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const;
  return {
    sketch: { id, name: id, plane: "base", points: corners.map(([u, v], i) => ({ id: `${id}_${i}`, u, v })),
      entities: [{ kind: "rectangle", id: `${id}_e`, corners: [`${id}_0`, `${id}_1`, `${id}_2`, `${id}_3`] }], constraints: corners.map(([u, v], i) => ({ kind: "fix", point: `${id}_${i}`, u, v })) },
    profile: { id: `${id}_p`, name: id, sketch: id, outer: { edges: [`${id}_e`] } },
    feature: { kind: "extrude", id, name: id, operation: "join", profile: `${id}_p`, start, end },
  } satisfies { sketch: PartModel3["sketches"][number]; profile: PartModel3["profiles"][number]; feature: PartModel3["features"][number] };
}
const use = (id: string, name: string, body: string, param: string, to: number, more: Partial<PartInteraction> = {}): PartInteraction =>
  ({ id, name, trigger: "use", body, states: [{ name: "Shut", action: "Shut", values: { [param]: 0 } }, { name: "Open", action: "Open", values: { [param]: to } }], ...more });
const USES = [use("cover", "The cover", "cover", "swing", 90), use("tray", "The tray", "tray", "pull", 700)];

function cabinet({ uses = USES, tray = {} }: { uses?: readonly PartInteraction[]; tray?: object } = {}): PartTypeDefinition {
  const all = [block("case", [-500, 500], [-280, 300], [0, 1500]), block("cover", [-500, 500], [-300, -280], [100, 1500]), block("tray", [-400, 400], [-280, 250], [600, 700])];
  return partDefinition("Test", {
    typeName: "Cabinet", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    instanceParams: [{ name: "swing", label: "Swing", kind: "angle", min: 0, max: 180, default: 0 }, { name: "pull", label: "Pull", kind: "length", unit: "mm", min: 0, max: 900, default: 0 }],
    interactions: [...uses],
    model: {
      schema: 3, id: "cabinet", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
      sketches: all.map((p) => p.sketch), profiles: all.map((p) => p.profile), features: all.map((p) => p.feature),
      bodies: [{ id: "cover", name: "Cover", features: ["cover"] }, { id: "tray", name: "Tray", features: ["tray"] }],
      joints: [
        { kind: "revolute", id: "hinge", name: "Hinge", parent: "ground", child: "cover", axis: { at: { x: -500, y: -300, z: 0 }, along: "z" }, value: { formula: "-swing" } },
        { kind: "prismatic", id: "track", name: "Track", parent: "ground", child: "tray", axis: { at: { x: 0, y: 0, z: 0 }, along: "y" }, value: { formula: "-pull" }, ...tray },
      ],
    },
  });
}

interface Around { deg?: number; def?: PartTypeDefinition; units?: "imperial" | "metric"; at?: Data }
/** Boxes by extents in the cabinet's own frame, on a roof 3 m up. The cabinet stands far from the origin, turned. */
function scene(boxes: Readonly<Record<string, readonly [Pair, Pair, Pair]>> = {}, { deg = 0, def = cabinet(), units = "imperial", at = {} }: Around = {}): ModelState {
  const t = deg * Math.PI / 180, x = 41_000, y = -7_000;
  const list = [rec("roof", "level", { name: "Roof", elevationMm: 3000 }), rec("cabinet-type", "part_type", { definition: def }),
    rec("cabinet", "part", { typeId: "cabinet-type", levelId: "roof", position: { x, y }, offsetMm: 0, rotationDeg: deg, values: {}, mark: "C-1", ...at }),
    ...Object.entries(boxes).flatMap(([id, [xs, ys, zs]]) => {
      const u = (xs[0] + xs[1]) / 2, v = (ys[0] + ys[1]) / 2;
      const geometry = [{ kind: "box", center: [0, 0, (zs[1] - zs[0]) / 2], size: [xs[1] - xs[0], ys[1] - ys[0], zs[1] - zs[0]] }];
      return [
        rec(`${id}-type`, "part_type", { definition: { familyName: "Test", typeName: "Box", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" }, geometry } }),
        rec(id, "part", { typeId: `${id}-type`, levelId: "roof", position: { x: x + u * Math.cos(t) - v * Math.sin(t), y: y + u * Math.sin(t) + v * Math.cos(t) }, offsetMm: zs[0], rotationDeg: deg, values: {}, mark: id }),
      ];
    })];
  return { modelId: "roof", revision: 7 as ModelState["revision"], elements: Object.fromEntries(list.map((e) => [e.id, e])), connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem: units } };
}
const ask = (model: ModelState, move: Partial<UseMove> = {}) => checkUseMove(model, { kind: "use", partId: "cabinet", use: "cover", ...move }, []);
const WIDE = [-3000, 3000] as const, TALL = [0, 2500] as const;

it.each([0, 90, 217])("measures the room a hinged cover needs and the room there is, turned %i degrees", (deg) => {
  // Its far edge is 1000 from the hinge, and its front face starts at the hinge line.
  const open = ask(scene({ SCREEN: [WIDE, [-1500, -1400], TALL] }, { deg }));
  expect(open).toMatchObject({ state: "clear", use: "cover", inTheWay: [], notChecked: [], hasMm: null, opens: { share: 1, unit: "deg" }, basis: { modelId: "roof", revision: 7 } });
  expect(open.opens?.of).toBeCloseTo(90, 9);
  expect(open.needsMm).toBeCloseTo(1000, 6);
  expect(open.says).toBe("The cover needs 40 in. to open. There is room.");

  const stuck = ask(scene({ SCREEN: [WIDE, [-756, -656], TALL] }, { deg }));
  expect(stuck).toMatchObject({ state: "blocked", inTheWay: [{ obstacleId: "SCREEN", sure: true }] });
  expect(stuck.hasMm).toBeCloseTo(356, 6);
  // The far edge has come 356 out where the sine of the turn says so.
  expect((stuck.opens?.share ?? 0) * 90).toBeCloseTo(Math.asin(0.356) * 180 / Math.PI, 2);
  expect(stuck.says).toBe("The cover needs 40 in. to open. There is 14 in. to SCREEN.");
});

it("says how far it goes when what it meets stands off to the side", () => {
  // Beside the hinge: only a cover more than 90 degrees round gets there.
  const wide = cabinet({ uses: [use("cover", "The cover", "cover", "swing", 170)] });
  const answer = ask(scene({ PIPE: [[-900, -800], [-700, -600], TALL] }, { def: wide }));
  expect(answer).toMatchObject({ state: "blocked", hasMm: null, inTheWay: [{ obstacleId: "PIPE", hasMm: null }] });
  expect(answer.says).toMatch(/^The cover goes 1[0-3]\d of 170 degrees, then meets PIPE\.$/);
});

it("slides a tray out and measures along its track", () => {
  const at = (y: number) => scene({ SCREEN: [WIDE, [-280 - y - 50, -280 - y], TALL] });
  expect(ask(at(701), { use: "tray" })).toMatchObject({ state: "clear", needsMm: 700, opens: { share: 1, of: 700, unit: "mm" } });
  const stuck = ask(at(500), { use: "tray" });
  expect(stuck.hasMm).toBeCloseTo(500, 6);
  expect(stuck.says).toBe("The tray needs 28 in. to open. There is 19 in. to SCREEN.");
  // Above the tray nothing is in its way, though the cover would meet it.
  const beam = scene({ BEAM: [WIDE, [-500, -400], [900, 1100]] });
  expect(ask(beam, { use: "tray" }).state).toBe("clear");
  expect(ask(beam).state).toBe("blocked");
});

it.each([599, 600, 601])("600 mm use travel with %i mm measured room keeps contact and unknown distinct", gap => {
  const def = cabinet({ uses: [use("tray", "The sliding panel", "tray", "pull", 600)] });
  const m = scene({ SCREEN: [WIDE, [-280 - gap - 50, -280 - gap], TALL] }, { def });
  const question = { kind: "use", partId: "cabinet", use: "tray" } as const;
  const complete = checkUseMove(m, question, []);
  expect(complete.state).toBe(gap === 599 ? "blocked" : "clear");
  expect(complete.needsMm).toBe(600);
  if (gap === 599) {
    expect(complete.hasMm).toBeCloseTo(599, 6);
    expect(complete.inTheWay).toMatchObject([{ obstacleId: "SCREEN", sure: true }]);
  } else {
    // 600 mm is flush (0 mm intrusion) and 601 mm has 1 mm separation: neither is blocked by an intrusion check.
    expect(complete.hasMm).toBeNull();
    expect(complete.inTheWay).toEqual([]);
  }
  expect(complete.notChecked).toEqual([]);

  const incomplete = checkUseMove(m, question, [{ id: "unloaded-link" }]);
  expect(incomplete.state).toBe(gap === 599 ? "blocked" : "not-proven");
  expect(incomplete.needsMm).toBe(600);
  if (gap === 599) {
    expect(incomplete.hasMm).toBeCloseTo(599, 6);
    expect(incomplete.inTheWay).toMatchObject([{ obstacleId: "SCREEN", sure: true }]);
  } else {
    expect(incomplete.hasMm).toBeNull();
    expect(incomplete.inTheWay).toEqual([]);
  }
  expect(incomplete.notChecked).toContainEqual(expect.objectContaining({ id: "unloaded-link" }));
});

it("never calls it clear on the drawn corners of a round piece", () => {
  // A round table top 2 m across that slides 700 out, drawn with 48 corners. A rail square to the middle of one of its flats is 2 mm inside the round and just clear of the flat.
  const def = cabinet(), model = def.model as PartModel3, t = Math.PI / 48;
  const sketch = { id: "tray", name: "tray", plane: "base", points: [{ id: "c", u: 0, v: 700 }], entities: [{ kind: "circle", id: "tray_e", center: "c", radius: 1000 }], constraints: [{ kind: "fix", point: "c", u: 0, v: 700 }] };
  const round = { ...def, model: { ...model, sketches: model.sketches.map((s) => (s.id === "tray" ? sketch : s)) } } as unknown as PartTypeDefinition;
  const rail = (inside: number) => {
    const from = scene({ RAIL: [[-1500, 1500], [-50, 50], [500, 800]] }, { def: round }), away = 1000 - inside + 50;
    const turned = { ...from.elements.RAIL, rotationDeg: 180 / 48, position: { x: 41_000 + away * Math.sin(t), y: -7_000 - away * Math.cos(t) } } as unknown as BimElement;
    return ask({ ...from, elements: { ...from.elements, RAIL: turned } }, { use: "tray" });
  };
  expect(rail(2)).toMatchObject({ state: "not-proven", inTheWay: [{ obstacleId: "RAIL", sure: false }] });
  expect(rail(-20)).toMatchObject({ state: "clear" });
});

it("isn't stopped by what it only touches, and never guesses about what it starts inside", () => {
  const model = scene({ PAD: [WIDE, [-3000, 3000], [-200, 0]], NEIGHBOUR: [[-900, -500], [-300, 300], TALL] });
  expect(ask(model)).toMatchObject({ state: "clear", inTheWay: [], notChecked: [] });
  const buried = ask(scene({ POST: [[0, 100], [-295, -285], TALL] }));
  expect(buried).toMatchObject({ state: "not-proven", inTheWay: [], notChecked: [{ id: "POST" }] });
  expect(buried.says).toBe("Not checked: The cover needs 40 in. to open. POST: the piece starts inside it.");
});

it("goes from the state it is in, and to the one asked for", () => {
  const uses = [use("cover", "The cover", "cover", "swing", 90, { states: [{ name: "Shut", action: "Shut", values: { swing: 0 } }, { name: "Ajar", values: { swing: 15 } }, { name: "Open", values: { swing: 90 } }] })];
  const model = scene({ SCREEN: [WIDE, [-756, -656], TALL] }, { def: cabinet({ uses }) });
  expect(ask(model).state).toBe("blocked");
  expect(ask(model, { to: "Ajar" })).toMatchObject({ state: "clear", says: "The cover needs 10.25 in. to reach “Ajar”. There is room." });
  expect(ask(model, { from: "Ajar" }).opens?.of).toBeCloseTo(75, 9);
  expect(ask(scene({}, { def: cabinet({ uses }), at: { values: { swing: 90 } } })).says).toMatch(/ to shut\. There is room\.$/);
});

it("asks for the clear space of a part that has no moving pieces", () => {
  const still = (face: string) => partDefinition("Test", {
    typeName: "Box", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    geometry: [{ kind: "box", center: [0, 0, 750], size: [1000, 600, 1500] }],
    clearances: [{ id: "service", name: "Service space", purpose: "service_access", face, depth: 914.4 }],
  } as unknown as Parameters<typeof partDefinition>[1]);
  const walls = { E: [[800, 900], [-3000, 3000], TALL], W: [[-900, -800], [-3000, 3000], TALL], N: [WIDE, [600, 700], TALL], S: [WIDE, [-700, -600], TALL], UP: [WIDE, [-300, 300], [1800, 1900]] } as const;
  for (const deg of [0, 143]) for (const [face, id] of [["front", "E"], ["back", "W"], ["left", "N"], ["right", "S"], ["top", "UP"]] as const) {
    const answer = ask(scene({ [id]: walls[id] }, { deg, def: still(face) }), { clearance: "service" });
    expect(answer).toMatchObject({ state: "blocked", use: "service", inTheWay: [{ obstacleId: id, sure: true }] });
    expect(answer.needsMm).toBeCloseTo(914.4, 6);
    expect(answer.hasMm).toBeCloseTo(300, 6);
    expect(answer.says).toBe(`Service space needs 36 in. clear. There is 11.75 in. to ${id}.`);
  }
  expect(ask(scene({}, { def: still("front") }), { clearance: "service" }).state).toBe("clear");
  expect(ask(scene({}, { def: still("front") }), { clearance: "top" }).says).toBe('Not checked: C-1: it has no clear space "top", only service.');
});

it("says why it couldn't be checked, and never calls that clear or blocked", () => {
  const why = (def: PartTypeDefinition, move: Partial<UseMove> = {}) => {
    const answer = ask(scene({}, { def }), move), [doubt] = answer.notChecked;
    expect(answer).toMatchObject({ state: "not-proven", needsMm: null, hasMm: null, opens: null, inTheWay: [] });
    expect(answer.says).toBe(`Not checked: C-1: ${doubt?.reason}.`);
    return doubt?.reason;
  };
  expect(why(cabinet({ uses: [use("cover", "Cover", "cover", "swing", 90, { mover: "acme.leaf" })] }))).toBe("acme.leaf moves it, and only that add-on knows how");
  expect(why(cabinet(), { use: "lid" })).toBe('it has no use "lid", only cover or tray');
  expect(why(cabinet(), { use: undefined })).toBe("name one of its uses: cover or tray");
  expect(why(cabinet(), { to: "Gone" })).toBe('it has no state "Gone", only Shut or Open');
  // The tray hangs on the cover, and one use moves both.
  const both = use("cover", "Cover", "cover", "swing", 90, { states: [{ name: "Shut", values: { swing: 0, pull: 0 } }, { name: "Open", values: { swing: 90, pull: 300 } }] });
  expect(why(cabinet({ uses: [both], tray: { parent: "cover" } }))).toBe("one of its pieces moves on another that also moves");
  // Out, and back again.
  const back = cabinet({ uses: [use("tray", "Tray", "tray", "swing", 90)], tray: { value: { formula: "swing * (90 - swing) / 10" } } });
  expect(why(back, { use: "tray" })).toBe("a piece goes forward and back on the way");
});

it("names the use it is about and what it tried to reach, measured or not", () => {
  const states = [{ name: "Shut", values: { swing: 0 } }, { name: "Ajar", values: { swing: 15 } }, { name: "Open", values: { swing: 90 } }];
  const only = (more: Partial<PartInteraction> = {}, at: Data = {}) => scene({}, { def: cabinet({ uses: [use("cover", "The cover", "cover", "swing", 90, { states, ...more })] }), at });
  const about = (model: ModelState, move: Partial<UseMove> = {}) => { const { use: named, to, state } = ask(model, { use: undefined, ...move }); return [named, to, state]; };
  expect(about(only())).toEqual(["cover", "Open", "clear"]);
  expect(about(only(), { to: "Ajar" })).toEqual(["cover", "Ajar", "clear"]);
  expect(about(only({}, { values: { swing: 90 } }))).toEqual(["cover", "Shut", "clear"]);
  // What only an add-on can move is named the same way.
  const theirs = { mover: "acme.leaf" };
  expect(about(only(theirs))).toEqual(["cover", "Open", "not-proven"]);
  expect(about(only(theirs), { use: "cover", to: "Ajar" })).toEqual(["cover", "Ajar", "not-proven"]);
  expect(about(only(theirs, { values: { swing: 90 } }))).toEqual(["cover", "Shut", "not-proven"]);
  // A dial goes to its farther end.
  expect(about(only({ states: undefined, level: { param: "swing", min: 0, max: 90, step: 5, start: 0 } }))).toEqual(["cover", 90, "clear"]);
  // One of two: nothing says which.
  expect(about(scene())).toEqual(["", undefined, "not-proven"]);
});

it("takes a bare outline for a doubt, not a wall", () => {
  const link = [{ id: "link-1", bound: { min: { x: 40_000, y: -8_000, z: 3000 }, max: { x: 42_000, y: -7_600, z: 6000 } } }];
  const answer = checkUseMove(scene(), { kind: "use", partId: "cabinet", use: "cover" }, link);
  expect(answer).toMatchObject({ state: "not-proven", hasMm: null, inTheWay: [{ obstacleId: "link-1", sure: false }] });
  expect(answer.says).toBe("Not checked: The cover needs 40 in. to open. link-1 may be in the way, but only its outline is known.");
});

it("asks about something nobody can read only where it is near", () => {
  // On a curb nobody has bounded, so only what is drawn says where it is.
  const curbed = (x: number, y: number) => { const model = scene({ BOX: [[x, x + 100], [y, y + 100], TALL] }), box = model.elements.BOX; return { ...model, elements: { ...model.elements, BOX: { ...box, curbMm: 50 } as unknown as BimElement } }; };
  expect(ask(curbed(5000, -900))).toMatchObject({ state: "clear", notChecked: [] });
  expect(ask(curbed(0, -900))).toMatchObject({ state: "not-proven", inTheWay: [{ obstacleId: "BOX", sure: false }], hasMm: null });
});

it("meets another part's own pieces, where its joints hold them", () => {
  const model = scene(), { cabinet: one } = model.elements;
  // A second one, turned to face the first, 1500 between their fronts, with its cover open across the gap or shut.
  const facing = (swing: number) => ask({ ...model, elements: { ...model.elements, other: { ...one, id: "other", mark: "C-2", rotationDeg: 180, position: { x: 40_200, y: -9_100 }, values: { swing } } as unknown as BimElement } });
  expect(facing(0)).toMatchObject({ state: "clear", needsMm: expect.closeTo(1000, 6) });
  expect(facing(90)).toMatchObject({ state: "blocked", inTheWay: [{ obstacleId: "other", sure: true }] });
});

/** Something put on the cabinet, its two blocks drawn in the cabinet's own frame. */
function hardware(rides: readonly Data[] | null, extra: Data = {}, blocks: Readonly<Record<string, readonly [Pair, Pair, Pair]>> = { grip: [[300, 340], [-340, -300], [700, 900]], plate: [[-400, -300], [-700, -600], [700, 900]] }): BimElement[] {
  const all = Object.entries(blocks).map(([id, [xs, ys, zs]]) => block(id, xs, ys, zs));
  const definition = partDefinition("Test", {
    typeName: "Hardware", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    ...(rides ? { behaviors: [{ kind: "rides", bodies: rides }] } : {}),
    model: { schema: 3, id: "hardware", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [], joints: [], sketches: all.map((p) => p.sketch), profiles: all.map((p) => p.profile), features: all.map((p) => p.feature),
      bodies: Object.keys(blocks).map((id) => ({ id, name: id, features: [id] })) },
  } as unknown as Parameters<typeof partDefinition>[1]);
  return [rec("hw-type", "part_type", { definition }), rec("HW", "part", { typeId: "hw-type", levelId: "roof", position: { x: 41_000, y: -7_000 }, offsetMm: 0, rotationDeg: 0, values: { "use.rides_on": "cabinet", ...extra }, mark: "HW" })];
}
const withHardware = (parts: readonly BimElement[], model = scene()): ModelState => ({ ...model, elements: { ...model.elements, ...Object.fromEntries(parts.map((e) => [e.id, e])) } });

describe("with something put on it", () => {
  it("checks a projecting grip against a screen beyond the drawer itself", () => {
    const parts = hardware([{ piece: "tray" }], {}, { grip: [[-50, 50], [-380, -280], [620, 680]] });
    const room = scene({ SCREEN: [WIDE, [-1070, -1040], TALL] });
    expect(ask(room, { use: "tray" }).state).toBe("clear");
    const hit = ask(withHardware(parts, room), { use: "tray" });
    expect(hit).toMatchObject({ state: "blocked", inTheWay: [{ obstacleId: "SCREEN", sure: true }] });
    expect(hit.hasMm).toBeCloseTo(660, 6);
    // At the other end of the same motion the grip already crosses the screen.
    const back = ask(withHardware(parts, room), { use: "tray", from: "Open", to: "Shut" });
    expect(back).toMatchObject({ state: "not-proven", notChecked: [{ id: "SCREEN", reason: "the piece starts inside it" }] });
  });

  it("is stopped by the body that stays, not by the one that goes along", () => {
    const stop = ask(withHardware(hardware([{ body: "plate", stays: true }, { piece: "cover" }])));
    expect(stop).toMatchObject({ state: "blocked", inTheWay: [{ obstacleId: "HW", sure: true }] });
    expect(stop.hasMm).toBeCloseTo(300, 6);
    // Both go along: nothing is left to meet.
    expect(ask(withHardware(hardware([{ piece: "cover" }])))).toMatchObject({ state: "clear", inTheWay: [], notChecked: [] });
    // Nothing goes along.
    expect(ask(withHardware(hardware([{ stays: true }]))).state).toBe("blocked");
  });

  it("is stopped by what rides on another piece, which this use leaves where it is", () => {
    const parts = hardware([{ body: "plate", piece: "tray" }, { body: "grip", piece: "cover" }]);
    expect(ask(withHardware(parts))).toMatchObject({ state: "blocked", inTheWay: [{ obstacleId: "HW", sure: true }] });
    // The tray takes the plate along, and the grip is above its way.
    expect(ask(withHardware(parts), { use: "tray" }).inTheWay).toEqual([]);
  });

  it("goes with the piece it is nearest where nothing says otherwise", () => {
    const nearest = (blocks: Parameters<typeof hardware>[2]) => ask(withHardware(hardware(null, {}, blocks), scene({}, { def: cabinet({ uses: [use("cover", "The cover", "cover", "swing", 175)] }) })));
    // On the front of the cover.
    expect(nearest({ grip: [[300, 340], [-340, -300], [700, 900]] })).toMatchObject({ state: "clear", notChecked: [] });
    // On the side of the case, and long enough to stand in the way of a cover that swings right round.
    expect(nearest({ hook: [[-700, -540], [-600, 200], [700, 900]] })).toMatchObject({ state: "blocked", inTheWay: [{ obstacleId: "HW", sure: true }] });
  });

  it("can't tell when its pieces do different things and its shape can't be read", () => {
    const parts = hardware([{ body: "plate", stays: true }, { piece: "cover" }]).map((e) => (e.kind !== "part_type" || !e.definition.model ? e
      : ({ ...e, definition: { ...e.definition, model: { ...e.definition.model, features: e.definition.model.features.map((f) => ({ ...f, visibility: ["fine"] })) } } }) as unknown as BimElement));
    expect(ask(withHardware(parts)).state).not.toBe("clear");
  });

  it("can't tell when it moves another way at the same time", () => {
    const both = use("cover", "The cover", "cover", "swing", 90, { states: [{ name: "Shut", values: { swing: 0, pull: 0 } }, { name: "Open", values: { swing: 90, pull: 300 } }] });
    const answer = ask(withHardware(hardware([{ body: "plate", piece: "tray" }, { body: "grip", piece: "cover" }]), scene({}, { def: cabinet({ uses: [both] }) })));
    expect(answer).toMatchObject({ state: "not-proven", inTheWay: [], notChecked: [{ id: "HW", reason: "it moves at the same time" }] });
  });
});

it("knows whether someone can stand there and reach, and whether it opens onto them", () => {
  const model = scene({ SCREEN: [WIDE, [-1600, -1500], TALL] });
  const person = (x: number, y: number) => ask(model, { person: { at: { x: 41_000 + x, y: -7_000 + y } } }).person;
  // Beside the hinge, clear of the cover.
  expect(person(-900, -700)).toMatchObject({ reaches: true, standsIn: [], meetsAt: null });
  const front = person(0, -900);
  expect(front).toMatchObject({ reaches: true, standsIn: [] });
  // Its far edge comes round to them about 26 degrees on.
  expect((front?.meetsAt ?? 0) * 90).toBeCloseTo(26, 0);
  expect(person(0, -1400)?.standsIn).toEqual(["SCREEN"]);
  expect(person(0, 6000)).toMatchObject({ reaches: false });
  // Their being there doesn't change whether the building lets it open.
  expect(ask(model, { person: { at: { x: 41_000, y: -7_900 } } }).state).toBe("clear");
});

it("prints millimetres in a metric model", () => {
  expect(ask(scene({ SCREEN: [WIDE, [-756.4, -656.4], TALL] }, { units: "metric" })).says).toBe("The cover needs 1 000 mm to open. There is 356 mm to SCREEN.");
});

it("reads the model once for any number of uses", () => {
  const model = scene({ SCREEN: [WIDE, [-756, -656], TALL], FAR: [[20_000, 20_100], [0, 100], TALL] });
  let reads = 0;
  const elements = new Proxy(model.elements, { ownKeys(t) { reads++; return Reflect.ownKeys(t); } });
  const uses = openUses({ ...model, elements }, []);
  const first = uses.check({ partId: "cabinet", use: "cover" }), after = reads;
  expect(after).toBeGreaterThan(0);
  expect(uses.check({ partId: "cabinet", use: "tray" }).state).toBe("blocked");
  expect(uses.check({ partId: "cabinet", use: "cover" })).toEqual(first);
  expect(reads).toBe(after);
});

it.each([3000, 2e10, 1e12])("a cover %d mm up isn't proven to have room over furniture whose height nobody stated", (offsetMm) => {
  const m = scene({}, { at: { offsetMm } });
  const chair = (y: number) => ({ ...m, elements: { ...m.elements, CHAIR: rec("CHAIR", "component", { partition: { level: "Roof" }, category: "furniture", levelId: "roof", position: { x: 41_000, y: -7_000 + y }, rotationDeg: 0, size: { x: 600, y: 600 } }) } });
  expect([ask(m).state, ask(chair(-900)).state, ask(chair(-900)).says]).toEqual(["clear", "not-proven", expect.not.stringContaining("level")]);
});
