/** @jest-environment node */
// A small truck drawn by hand: a body, a wheel each side, and a plate that lifts on a mast that tilts. Forward is its y.
import { applyMat4, inFrame, mountPoint, partBaseMm, partToWorld, resolveDim, resolvePartModel, DEFAULT_SETTINGS, partDefinition, type BimElement, type ModelState, type PartModel3, type PartTypeDefinition, type Vec3 } from "@permitzip/bim-kernel";
import { checkStraightMove, type MoveAnswer } from "../src";
import { moveParkedModeledPart } from "../src/move-parked-part";

type Data = Record<string, unknown>;
type Pair = readonly [number, number];
type Feature = PartModel3["features"][number];
const rec = (id: string, kind: string, data: Data) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;

function block(id: string, [x0, x1]: Pair, [y0, y1]: Pair, [start, end]: Pair) {
  const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] as const;
  return {
    sketch: { id, name: id, plane: "base", points: corners.map(([u, v], i) => ({ id: `${id}_${i}`, u, v })),
      entities: [{ kind: "rectangle", id: `${id}_e`, corners: [`${id}_0`, `${id}_1`, `${id}_2`, `${id}_3`] }], constraints: corners.map(([u, v], i) => ({ kind: "fix", point: `${id}_${i}`, u, v })) },
    profile: { id: `${id}_p`, name: id, sketch: id, outer: { edges: [`${id}_e`] } },
    feature: { kind: "extrude", id, name: id, operation: "join", profile: `${id}_p`, start, end },
  } satisfies { sketch: PartModel3["sketches"][number]; profile: PartModel3["profiles"][number]; feature: Feature };
}
function wheel(id: string, x: number, y = 0) {
  return {
    sketch: { id, name: id, plane: "center_lr", points: [{ id: `${id}_c`, u: y, v: 300 }], entities: [{ kind: "circle", id: `${id}_e`, center: `${id}_c`, radius: 300 }], constraints: [{ kind: "fix", point: `${id}_c`, u: y, v: 300 }] },
    profile: { id: `${id}_p`, name: id, sketch: id, outer: { edges: [`${id}_e`] } },
    feature: { kind: "extrude", id, name: id, operation: "join", profile: `${id}_p`, start: x - 50, end: x + 50 },
  } satisfies ReturnType<typeof block> | { sketch: PartModel3["sketches"][number]; profile: PartModel3["profiles"][number]; feature: Feature };
}
/** Body x ±400, y ±1000, z 700 to 1000. Wheels at x ±500, radius 300. Mast y 1000 to 1100, z 700 to 2700. Plate y 1100 to 2000, z 50 to 100. */
function truck(change: (model: PartModel3) => PartModel3 = m => m): PartTypeDefinition {
  const all = [block("body", [-400, 400], [-1000, 1000], [700, 1000]), wheel("left", -500), wheel("right", 500),
    block("mast", [-300, 300], [1000, 1100], [700, 2700]), block("plate", [-200, 200], [1100, 2000], [50, 100])];
  const length = { kind: "length", unit: "mm" } as const;
  return partDefinition("Test", {
    typeName: "Truck", category: "generic", typeParams: [], typeValues: {}, connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "test" },
    instanceParams: [{ name: "lift", label: "Lift", ...length, min: 0, max: 1500, default: 0 }, { name: "tilt", label: "Tilt", kind: "angle", min: -10, max: 10, default: 0 }],
    model: change({
      schema: 3, id: "truck", referencePlanes: [], symbols: [], planDisplay: "model", types: [], closures: [],
      sketches: all.map(p => p.sketch), profiles: all.map(p => p.profile), features: all.map(p => p.feature),
      bodies: [{ id: "tower", name: "Tower", features: ["mast"] }, { id: "forks", name: "Forks", features: ["plate"] }],
      joints: [
        { kind: "revolute", id: "tilt", name: "Tilt", parent: "ground", child: "tower", axis: { at: { x: 0, y: 1000, z: 700 }, along: "x" }, value: { param: "tilt" } },
        { kind: "prismatic", id: "lift", name: "Lift", parent: "ground", child: "forks", axis: { at: { x: 0, y: 1100, z: 0 }, along: "z" }, value: { param: "lift" }, limits: { min: 0, max: 1500 } },
      ],
    }),
  });
}
/** Drive 8 m, forward unless told, towards one box, given by its extents in the truck's own frame. */
function drive([x0, x1]: Pair, [y0, y1]: Pair, [z0, z1]: Pair, { values = {}, deg = 0, more = {}, def = truck(), axis = [0, 1, 0], partId = "truck" }:
  { partId?: "truck" | "box"; values?: Data; deg?: number; more?: Data; def?: PartTypeDefinition; axis?: [number, number, number] } = {}): MoveAnswer {
  const turn = deg * Math.PI / 180, x = (x0 + x1) / 2, y = (y0 + y1) / 2;
  const box = { familyName: "Test", typeName: "Box", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" },
    geometry: [{ kind: "box", center: [0, 0, (z1 - z0) / 2], size: [x1 - x0, y1 - y0, z1 - z0] }] };
  const list = [rec("floor", "level", { name: "floor", elevationMm: 0 }), rec("truck-type", "part_type", { definition: def }), rec("box-type", "part_type", { definition: box }),
    rec("truck", "part", { typeId: "truck-type", levelId: "floor", position: { x: 3000, y: -2000 }, offsetMm: 0, rotationDeg: deg, values, mark: "T", ...more }),
    rec("box", "part", { typeId: "box-type", levelId: "floor", position: { x: 3000 + x * Math.cos(turn) - y * Math.sin(turn), y: -2000 + x * Math.sin(turn) + y * Math.cos(turn) }, offsetMm: z0, rotationDeg: deg, values: {}, mark: "B" })];
  const model: ModelState = { modelId: "truck", revision: 1 as ModelState["revision"], elements: Object.fromEntries(list.map(e => [e.id, e])), connections: [], settings: DEFAULT_SETTINGS };
  return checkStraightMove(model, { partId, kind: "slide", localAxis: axis, fromMm: 0, toMm: 8000 }, []);
}
const WIDE = [-2000, 2000] as const, FAR = [6000, 6100] as const;

it.each([0, 90, 37])("names the obstacle and the distance for whichever body meets it first, turned %i degrees", deg => {
  // The plate's tip is at 2000, the mast's face at 1100 and the body's front at 1000.
  for (const [z, first] of [[[60, 90], 4000], [[1500, 1560], 4900], [[2750, 2800], null]] as const) {
    const answer = drive(WIDE, FAR, z, { deg });
    if (first === null) expect(answer).toMatchObject({ state: "clear", contacts: [], unresolved: [], clearBeforeMm: 8000 });
    else {
      expect(answer).toMatchObject({ state: "blocked", prefix: { limits: [{ kind: "witness", obstacleId: "box" }] } });
      expect(answer.firstContactMm).toBeCloseTo(first, 7);
    }
  }
  expect(drive(WIDE, FAR, [60, 90], { deg }).coverage[0]).toEqual({ id: "truck", grade: "outer", reason: "bodies-held-at-saved-joints" });
});

it("holds every joint where it is saved", () => {
  // Lifted 1450, the plate is at 1500 to 1550 and reaches a high rail 900 mm sooner than the mast.
  expect(drive(WIDE, FAR, [1510, 1540], { values: { lift: 1450 } }).firstContactMm).toBeCloseTo(4000, 7);
  // Tilted 10 degrees forward about (1000, 700), the mast's top front corner, 100 out and 2000 up, moves to:
  const t = 10 * Math.PI / 180, reach = 1000 + 100 * Math.cos(t) + 2000 * Math.sin(t), top = 700 - 100 * Math.sin(t) + 2000 * Math.cos(t);
  expect(drive(WIDE, FAR, [top - 20, top + 20], { values: { tilt: -10 } }).firstContactMm).toBeCloseTo(6000 - reach, 7);
  // Past a joint's limit there is no saved pose to check.
  expect(drive(WIDE, FAR, [60, 90], { values: { lift: 9000 } })).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["truck"] });
});

it("reads a gap of a hundredth of a millimetre as clear and the same overlap as contact", () => {
  // Beside the body, clear of the wheels' height; and under the raised plate.
  expect(drive([400.01, 460], FAR, [700, 900]).state).toBe("clear");
  expect(drive([399.99, 460], FAR, [700, 900]).firstContactMm).toBeCloseTo(5000, 7);
  expect(drive([-100, 100], FAR, [100.01, 600]).state).toBe("clear");
  expect(drive([-100, 100], FAR, [99.99, 600]).firstContactMm).toBeCloseTo(4000, 7);
});

it("lets a round wheel rule contact out but never witness it", () => {
  const wheelOnly = [460, 540] as const;
  // The wheel is widest at its axle, 300 mm up, and its front there is at y 300.
  const hit = drive(wheelOnly, FAR, [290, 310]);
  expect(hit).toMatchObject({ state: "not-proven", contacts: [], firstContactMm: null, unresolved: ["box"], unresolvedEvidence: [{ reason: "moving-body-is-outer" }] });
  expect(hit.clearBeforeMm).toBeLessThanOrEqual(5700);
  expect(hit.clearBeforeMm).toBeGreaterThan(5699);
  // Its top is at 600. The bound stands less than 1 mm proud of it.
  expect(drive(wheelOnly, FAR, [599.99, 650]).state).toBe("not-proven");
  expect(drive(wheelOnly, FAR, [601, 650]).state).toBe("clear");
});

it("keeps a wheel's doubt when it comes before another body's contact", () => {
  // Sideways, a wheel reaches x 550 and the body x 400.
  const answer = drive([2000, 2100], [-100, 100], [290, 720], { axis: [1, 0, 0] });
  expect(answer).toMatchObject({ state: "blocked", firstContactMm: null, unresolved: ["box"], prefix: { limits: [{ kind: "uncertainty", obstacleId: "box" }] } });
  expect(answer.contacts[0]?.enterMm).toBeCloseTo(1600, 7);
  expect(answer.clearBeforeMm).toBeCloseTo(1450, 7);
  // A low rail leaves the plate at 5000, then may meet the wheels, which reach 214.2 mm ahead of the axle at its top. The first contact stands.
  const later = drive(WIDE, FAR, [60, 90]);
  expect(later.firstContactMm).toBeCloseTo(4000, 7);
  expect(later.contacts[0]?.exitMm).toBeCloseTo(5000, 7);
  expect(later.unresolvedEvidence[0]?.earliestPossibleMm).toBeLessThanOrEqual(6000 - Math.sqrt(300 ** 2 - 210 ** 2));
  expect(later.unresolvedEvidence[0]?.earliestPossibleMm).toBeGreaterThan(5784);
});

it("gives one row for each stretch in which an obstacle might be met, and none for a stretch already in contact", () => {
  // A second pair of wheels 700 back. A rail lower than the body and wide of the plate meets the front pair, then the rear.
  const rear = [wheel("rear_left", -500, -700), wheel("rear_right", 500, -700)];
  const four = truck(m => ({ ...m, sketches: [...m.sketches, ...rear.map(w => w.sketch)], profiles: [...m.profiles, ...rear.map(w => w.profile)], features: [...m.features, ...rear.map(w => w.feature)] }));
  const spans = drive([460, 540], FAR, [10, 40], { def: four }).unresolvedEvidence;
  // At the rail's top a wheel reaches this far either way from its axle. Its outer bound reaches a little further.
  const reach = Math.sqrt(300 ** 2 - 260 ** 2);
  expect(spans.map(s => s.obstacleId)).toEqual(["box", "box"]);
  for (const [i, axle] of [0, -700].entries()) {
    const [from, to] = spans[i]?.possibleSpanMm ?? [0, 0];
    expect(from).toBeLessThanOrEqual(6000 - axle - reach);
    expect(from).toBeGreaterThan(6000 - axle - reach - 2);
    expect(to).toBeGreaterThanOrEqual(6100 - axle + reach);
    expect(to).toBeLessThan(6100 - axle + reach + 2);
  }
  // Sideways into a tall box, the wheel's inner half passes through what the body already touches.
  const inside = truck(m => ({ ...m, features: m.features.map(f => f.id === "left" || f.id === "right" ? { ...f, start: -50, end: 50 } as Feature : f) }));
  expect(drive([2000, 2100], [-100, 100], [290, 720], { axis: [1, 0, 0], def: inside })).toMatchObject({ state: "blocked", unresolved: [], unresolvedEvidence: [] });
});

it("rounding between a wheel's face and a side flush with it never hides the first contact", () => {
  // The body's side and a wheel's outer face are both at x 550. The wheel ends with the body, or, as one long roller, 150 later.
  const flush = (left: number, start: number) => truck(m => ({ ...m, sketches: m.sketches.map(s => s.id === "body" ? block("body", [left, 550], [-1000, 1000], [700, 1000]).sketch : s),
    features: m.features.map(f => f.id === "right" ? { ...f, start } as Feature : f) }));
  for (let deg = 0; deg < 360; deg += 7) {
    const roller = drive([2000, 2100], [-900, 900], [100, 900], { axis: [1, 0, 0], deg, def: flush(-400, -550) });
    expect(roller).toMatchObject({ state: "blocked", unresolved: ["box"] });
    expect(roller.prefix.limits).toContainEqual({ kind: "witness", obstacleId: "box" });
    expect(roller.firstContactMm).toBeCloseTo(1450, 7);
    const answer = drive([2000, 2100], [-900, 900], [100, 900], { axis: [1, 0, 0], deg, def: flush(-550, 450) });
    expect(answer).toMatchObject({ state: "blocked", unresolved: [], prefix: { limits: [{ kind: "witness", obstacleId: "box" }] } });
    expect(answer.firstContactMm).toBeCloseTo(1450, 7);
  }
});

it("fills in a ring, such as a steering wheel, and never proves contact with it", () => {
  const ring = (hole: number, at = 0) => truck(m => ({ ...m, sketches: [...m.sketches, { ...wheel("bore", 0).sketch, points: [{ id: "bore_c", u: at, v: 300 }], constraints: [], entities: [{ kind: "circle", id: "bore_e", center: "bore_c", radius: hole }] }],
    profiles: m.profiles.map(p => p.id === "right_p" ? { ...p, sketch: "right", holes: [{ edges: ["bore_e"] }] } : p) }));
  const def = (hole: number, at = 0) => {
    const { model, ...rest } = ring(hole, at);
    if (!model || !("schema" in model) || model.schema !== 3) throw new Error("no model");
    // A hole's circle has to be in its profile's own sketch.
    const [bore] = model.sketches.filter(s => s.id === "bore");
    return { ...rest, model: { ...model, sketches: model.sketches.filter(s => s.id !== "bore").map(s => s.id === "right" && bore ? { ...s, points: [...s.points, ...bore.points], entities: [...s.entities, ...bore.entities] } : s) } };
  };
  // Through the bore, and at the rim.
  for (const z of [[290, 310], [20, 40]] as const) expect(drive([460, 540], FAR, z, { def: def(200) })).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["box"] });
  expect(drive([460, 540], FAR, [601, 650], { def: def(200) }).state).toBe("clear");
  // A "hole" that reaches past the rim could be drawn as solid there.
  expect(drive([5000, 5100], FAR, [0, 100], { def: def(200, 150) })).toMatchObject({ state: "not-proven", unresolved: ["truck"] });
});

it("reads a plate drawn with four lines, keeping its nearly parallel sides, and refuses a notched one", () => {
  const drawn = (corners: readonly Pair[]) => truck(m => ({ ...m,
    sketches: m.sketches.map(s => s.id === "plate" ? { ...s, points: corners.map(([u, v], i) => ({ id: `plate_${i}`, u, v })), constraints: [],
      entities: corners.map((_, i) => ({ kind: "line" as const, id: `plate_l${i}`, a: `plate_${i}`, b: `plate_${(i + 1) % 4}` })) } : s),
    profiles: m.profiles.map(p => p.id === "plate_p" ? { ...p, outer: { edges: corners.map((_, i) => `plate_l${i}`) } } : p) }));
  const point = drawn([[-200, 1100], [200, 1100], [50, 2000], [-50, 2000]]);
  expect(drive(WIDE, FAR, [60, 90], { def: point }).firstContactMm).toBeCloseTo(4000, 7);
  // At x 125 the sloping side is at y 1550.
  expect(drive([125, 300], FAR, [60, 90], { def: point }).firstContactMm).toBeCloseTo(4450, 7);
  // Going up past its tip: the left side leans in 0.03 mm over 900, so at y 1990 it ends at x -199.9703.
  const lean = drawn([[-200, 1100], [200, 1100], [200, 2000], [-199.97, 2000]]);
  expect(drive([-300, -199.98], [1990, 2100], [6000, 6100], { def: lean, axis: [0, 0, 1] }).state).toBe("clear");
  expect(drive([-300, -199.96], [1990, 2100], [6000, 6100], { def: lean, axis: [0, 0, 1] }).firstContactMm).toBeCloseTo(5900, 7);
  expect(drive([5000, 5100], FAR, [0, 100], { def: drawn([[-200, 1100], [200, 1100], [0, 1200], [-50, 2000]]) })).toMatchObject({ state: "not-proven", unresolved: ["truck"] });
});

it("carries a body on the body it rides on", () => {
  // The plate rides the mast: tilted 10 degrees back about (1000, 700), its tip's lower corner, 1000 out and 650 down, moves to:
  const riding = truck(m => ({ ...m, joints: m.joints.map(j => j.id === "lift" ? { ...j, parent: "tower" } : j) }));
  const t = 10 * Math.PI / 180, reach = 1000 + 1000 * Math.cos(t) + 650 * Math.sin(t), height = 700 + 1000 * Math.sin(t) - 650 * Math.cos(t);
  expect(drive(WIDE, FAR, [height - 1, height + 1], { values: { tilt: 10 }, def: riding }).firstContactMm).toBeCloseTo(6000 - reach, 7);
});

it("turned over or standing on a raised level, it is checked where it is drawn", () => {
  // (x, y, z) becomes (x, -y, -z), its axes with it: the body's end is still at 1000, now 700 to 1000 below, and leads.
  const over = { more: { mount: "turned_over", offsetMm: 5000 }, axis: [0, -1, 0] as [number, number, number] };
  expect(drive(WIDE, FAR, [4100, 4200], over).firstContactMm).toBeCloseTo(5000, 7);
  expect(drive(WIDE, FAR, [4310, 4350], over).state).toBe("clear");
  expect(drive(WIDE, FAR, [3060, 3090], { more: { offsetMm: 3000 } }).firstContactMm).toBeCloseTo(4000, 7);
});

it("stays not proven when any one feature can't be read, even far from the obstacle", () => {
  const edit = (id: string, more: Data) => (m: PartModel3) => ({ ...m, features: m.features.map(f => (f.id === id ? { ...f, ...more } : f) as Feature) });
  const holed = (m: PartModel3) => ({ ...m, sketches: [...m.sketches, block("gap", [-100, 100], [1200, 1300], [0, 1]).sketch],
    profiles: m.profiles.map(p => p.id === "plate_p" ? { ...p, holes: [{ edges: ["gap_e"] }] } : p) });
  const cases = [edit("plate", { operation: "cut" }), edit("mast", { visibility: ["fine"] }), edit("left", { kind: "revolve", axis: "left_e", startAngle: 0, endAngle: 360 }), holed];
  for (const change of cases) {
    expect(drive([5000, 5100], FAR, [0, 100], { def: truck(change) })).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["truck"], clearBeforeMm: 0 });
  }
  expect(drive([5000, 5100], FAR, [0, 100], { more: { curbMm: 100 } })).toMatchObject({ state: "not-proven", unresolved: ["truck"] });
});

it("a parked truck still only limits what drives at it: never a witness, with circles or a plate drawn with lines", () => {
  const unwheeled = truck(m => ({ ...m, features: m.features.filter(f => f.id !== "left" && f.id !== "right") }));
  const at = { partId: "box", axis: [0, -1, 0] as [number, number, number] } as const;
  const answer = drive(WIDE, FAR, [60, 90], { ...at, def: unwheeled });
  expect(answer).toMatchObject({ state: "not-proven", contacts: [], unresolvedEvidence: [{ obstacleId: "truck", reason: "saved-modeled-rectangular-extrusion-envelope" }] });
  expect(answer.clearBeforeMm).toBeLessThan(4000);
  expect(answer.clearBeforeMm).toBeCloseTo(4000, 0);
  // The same plate drawn with four lines can be read when it moves and bounded when parked.
  const corners = [0, 1, 2, 3], lined = { ...unwheeled, model: unwheeled.model && "schema" in unwheeled.model && unwheeled.model.schema === 3 ? { ...unwheeled.model,
    sketches: unwheeled.model.sketches.map(s => s.id === "plate" ? { ...s, entities: corners.map(i => ({ kind: "line" as const, id: `plate_l${i}`, a: `plate_${i}`, b: `plate_${(i + 1) % 4}` })) } : s),
    profiles: unwheeled.model.profiles.map(p => p.id === "plate_p" ? { ...p, outer: { edges: corners.map(i => `plate_l${i}`) } } : p) } : undefined };
  expect(drive(WIDE, FAR, [60, 90], { def: lined }).firstContactMm).toBeCloseTo(4000, 7);
  for (const def of [truck(), lined]) {
    const near = drive(WIDE, FAR, [60, 90], { ...at, def });
    expect(near).toMatchObject({ state: "not-proven", contacts: [], unresolved: ["truck"],
      unresolvedEvidence: expect.arrayContaining([expect.objectContaining({ obstacleId: "truck", reason: "saved-modeled-convex-extrusion-envelope" })]) });
    expect(near.clearBeforeMm).toBeGreaterThan(3999);
    expect(near.clearBeforeMm).toBeLessThanOrEqual(4000);
    const far = drive([5000, 5100], FAR, [60, 90], { ...at, def });
    expect(far).toMatchObject({ state: "clear", contacts: [], unresolved: [], clearBeforeMm: 8000 });
    expect(far.coverage).toContainEqual({ id: "truck", grade: "outer", reason: "saved-modeled-convex-extrusion-envelope" });
  }
  // The parked pose is part of the geometry receipt even on the same revision.
  expect(drive(WIDE, FAR, [60, 90], at).basis.geometryKey).not.toBe(drive(WIDE, FAR, [60, 90], { ...at, values: { lift: 1450 } }).basis.geometryKey);
});

it("still refuses every mixed unsupported parked feature, even far away", () => {
  const at = { partId: "box", axis: [0, -1, 0] as [number, number, number] } as const;
  const malformed = (m: PartModel3): PartModel3 => ({ ...m, sketches: m.sketches.map(s => s.id === "plate" ? {
    ...s, points: [[-200,1100],[200,2000],[200,1100],[-200,2000]].map(([u,v],i)=>({id:`plate_${i}`,u:u!,v:v!})), constraints: [],
    entities: [0,1,2,3].map(i=>({kind:"line" as const,id:`plate_l${i}`,a:`plate_${i}`,b:`plate_${(i+1)%4}`})),
  } : s), profiles: m.profiles.map(p=>p.id==="plate_p"?{...p,outer:{edges:[0,1,2,3].map(i=>`plate_l${i}`)}}:p) });
  const cut = (m: PartModel3): PartModel3 => ({...m,features:m.features.map(f=>f.id==="plate"&&f.kind==="extrude"?{...f,operation:"cut" as const}:f)});
  const hidden = (m: PartModel3): PartModel3 => ({...m,features:m.features.map(f=>f.id==="plate"?{...f,visibility:["fine" as const]}:f)});
  const emptyCircle = (m: PartModel3): PartModel3 => ({...m,sketches:m.sketches.map(s=>s.id==="left"?{...s,entities:s.entities.map(e=>e.kind==="circle"?{...e,radius:0}:e)}:s)});
  for(const change of [malformed,cut,hidden,emptyCircle]) {
    expect(drive([5000,5100],FAR,[60,90],{...at,def:truck(change)})).toMatchObject({state:"not-proven",contacts:[],clearBeforeMm:0,unresolved:["truck"]});
  }
  expect(drive([5000,5100],FAR,[60,90],{...at,values:{lift:9000}})).toMatchObject({state:"not-proven",contacts:[],clearBeforeMm:0,unresolved:["truck"]});
});

it("contains analytic circle surfaces between sampled vertices in the saved tilted body, including mount and large placement", () => {
  const def=truck(m=>({...m,bodies:[...m.bodies,{id:"roller",name:"Roller",features:["left"]}],joints:[...m.joints,
    {kind:"revolute",id:"roller-turn",name:"Roller tilt",parent:"ground",child:"roller",axis:{at:{x:-500,y:0,z:300},along:"y"},value:{param:"tilt"}}]}));
  for(const [deg,mount,px] of [[37,undefined,3000],[123,"on_side",1e6],[19,"turned_over",-1e8]] as const) {
    const list=[rec("floor","level",{name:"floor",elevationMm:0}),rec("type","part_type",{definition:def}),rec("parked","part",{typeId:"type",levelId:"floor",position:{x:px,y:-2000},offsetMm:1200,rotationDeg:deg,values:{tilt:7.3},mark:"Parked",...(mount?{mount}:{})})];
    const model:ModelState={modelId:"circle-envelope",revision:1 as ModelState["revision"],elements:Object.fromEntries(list.map(e=>[e.id,e])),connections:[],settings:DEFAULT_SETTINGS};
    const part=model.elements["parked"];
    if(part?.kind!=="part" || !def.model) throw new Error("missing parked test body");
    const envelope=moveParkedModeledPart(model,part,def);
    const pose=resolvePartModel(def.model,d=>resolveDim(def,part.values,d),{detail:"fine"});
    const body=pose.bodies?.find(b=>b.id==="roller"), op=body?.program.steps[0]?.op;
    const piece=envelope?.pieces[pose.featureBounds.findIndex(b=>b.id==="left")];
    if(!body || op?.kind!=="extrude" || !piece || !envelope) throw new Error("circle envelope missing");
    expect(envelope.reason).toBe("saved-modeled-convex-extrusion-envelope");
    expect(envelope.pieces).toHaveLength(pose.featureBounds.length);
    const dot=(a:{x:number;y:number;z:number},b:{x:number;y:number;z:number})=>a.x*b.x+a.y*b.y+a.z*b.z;
    const spans=piece.normals.map(n=>({n,min:Math.min(...piece.points.map(p=>dot(n,p))),max:Math.max(...piece.points.map(p=>dot(n,p)))}));
    // Circle source is radius 300, UV centre (0,300); test 1024 angles
    // including between the resolver's tessellated vertices at both ends.
    for(const w of [op.start,op.end]) for(let i=0;i<1024;i++) {
      const t=(i+0.37)*2*Math.PI/1024;
      const local:Vec3=applyMat4(body.transform,inFrame(op.frame,300*Math.cos(t),300+300*Math.sin(t),w));
      const [x,y,z]=mountPoint(part.mount,local),world=partToWorld(part,{x,y}),q={...world,z:partBaseMm(model,part)+z};
      for(const {n,min,max} of spans) { const v=dot(n,q); expect(v).toBeGreaterThanOrEqual(min-1e-6); expect(v).toBeLessThanOrEqual(max+1e-6); }
    }
  }
});

it("bounds a far parked mechanism without suppressing a confirmed screen strike or any unresolvable obstacle", () => {
  const box=(typeName:string,size:[number,number,number])=>partDefinition("Test",{typeName,category:"generic",typeParams:[],typeValues:{},instanceParams:[],connectors:[],symbol:[],tagFields:["mark"],source:{kind:"builtin",libraryVersion:"test"},geometry:[{kind:"box",center:[0,0,size[2]/2],size}]});
  const list=[rec("floor","level",{name:"floor",elevationMm:0}),rec("truck-type","part_type",{definition:truck()}),
    rec("mover-type","part_type",{definition:box("Cassette",[200,200,200])}),rec("screen-type","part_type",{definition:box("Screen",[100,1000,600])}),
    ...[["mover","mover-type",0,0],["screen","screen-type",1500,0],["truck","truck-type",10000,10000],["unread","missing-type",20000,20000]].map(([id,typeId,x,y])=>rec(String(id),"part",{
      typeId,levelId:"floor",position:{x,y},offsetMm:0,rotationDeg:0,values:{},mark:id}))];
  const model:ModelState={modelId:"parked-and-screen",revision:1 as ModelState["revision"],elements:Object.fromEntries(list.map(e=>[e.id,e])),connections:[],settings:DEFAULT_SETTINGS};
  const answer=checkStraightMove(model,{partId:"mover",kind:"slide",localAxis:[1,0,0],fromMm:0,toMm:3000},[]);
  expect(answer).toMatchObject({state:"blocked",contacts:[{obstacleId:"screen",enterMm:1350,exitMm:1650}],firstContactMm:null,unresolved:["unread"],clearBeforeMm:0});
  expect(answer.coverage).toContainEqual({id:"truck",grade:"outer",reason:"saved-modeled-convex-extrusion-envelope"});
  expect(answer.coverage).toContainEqual({id:"unread",grade:"unknown",reason:"part-placement-or-type-missing"});
});
