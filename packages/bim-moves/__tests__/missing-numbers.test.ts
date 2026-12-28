/** @jest-environment node */
// A request can come from code that isn't type-checked, and JSON turns NaN into null. A missing number is never read as 0. Distances worked by hand.
import { DEFAULT_SETTINGS, partSourceSchema, type BimElement, type ModelState, type ResolvedSlider } from "@permitzip/bim-kernel";
import { checkResolvedSliderTravel, checkStraightMove, checkTurnMove, type StraightMove, type TurnMove } from "../src";

const rec = (id: string, kind: string, data: object) => ({ id, kind, version: 1, authoredRev: {}, partition: { level: "floor" }, ...data }) as unknown as BimElement;
const boxPart = (id: string, size: readonly number[], x: number, y: number) => [
  rec(`${id}-type`, "part_type", { definition: { familyName: "T", typeName: id, category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: [{ kind: "box", center: [0, 0, 500], size }],
    symbol: [], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } }),
  rec(id, "part", { typeId: `${id}-type`, levelId: "floor", position: { x, y }, offsetMm: 0, rotationDeg: 0, values: {}, mark: id })];
const model = (...list: BimElement[]): ModelState => ({ modelId: "m", revision: 1 as ModelState["revision"], connections: [], settings: DEFAULT_SETTINGS,
  elements: Object.fromEntries([rec("floor", "level", { name: "floor", elevationMm: 0 }), ...list].map(e => [e.id, e])) });

// The crate's front is at 50 and the wall's face at 650, so it meets the wall after 600 mm.
const yard = model(...boxPart("crate", [100, 100, 1000], 0, 0), ...boxPart("wall", [100, 1000, 1000], 700, 0));
const slide = (more: object) => checkStraightMove(yard, { partId: "crate", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 2000, ...more } as unknown as StraightMove, []);
const turn = (more: object) => checkTurnMove(yard, { partId: "crate", kind: "turn", localAxis: [0, 0, 1], localPivotMm: [0, -700, 0], fromDeg: 0, toDeg: -90, ...more } as unknown as TurnMove, []);

it("asks for both ends of a slide and a turn", () => {
  expect(slide({}).firstContactMm).toBe(600);
  expect(turn({}).state).toBe("blocked");
  for (const missing of [null, undefined, NaN, "", []]) {
    expect([missing, slide({ toMm: missing }).state, turn({ toDeg: missing }).state]).toEqual([missing, "not-proven", "not-proven"]);
    expect([missing, slide({ fromMm: missing, toMm: 100 }).state, turn({ fromDeg: missing, toDeg: 5 }).state]).toEqual([missing, "not-proven", "not-proven"]);
  }
  // As text, "1000" sorts before "300", so the slide would be checked away from the wall.
  expect(slide({ fromMm: "300", toMm: "1000" }).state).toBe("not-proven");
});

it("asks for all three numbers of a direction", () => {
  // Along the diagonal the post is in the way. Along x alone nothing is.
  const m = model(...boxPart("crate", [100, 100, 1000], 0, 0), ...boxPart("post", [100, 100, 1000], 700, 700));
  const along = (localAxis: unknown) => checkStraightMove(m, { partId: "crate", kind: "slide", localAxis, fromMm: 0, toMm: 2000 } as StraightMove, []).state;
  expect([along([1, 1, 0]), along([1, 0, 0])]).toEqual(["blocked", "clear"]);
  for (const axis of [[1, null, 0], [1, "", 0], [1, 1], [1, 1, 0, 0], [1, NaN, 0], null, undefined])
    expect([axis, along(axis), turn({ localAxis: axis }).state]).toEqual([axis, "not-proven", "not-proven"]);
});

it("asks for every number of a saved slider", () => {
  const pose = { childOriginMm: [0, 0, 0], yawDeg: 0, travelMm: 0 };
  const go = (from: object, to: object = {}, more: object = {}) => checkResolvedSliderTravel(yard, { relation: { child: { partId: "crate" } }, childAxis: [1, 0, 0],
    childLevelElevationMm: 0, from: { ...pose, ...from }, to: { ...pose, travelMm: 2000, ...to }, ...more } as unknown as ResolvedSlider, []);
  expect(go({}).firstContactMm).toBe(600);
  for (const missing of [null, undefined, NaN, ""]) {
    const answers = [go({}, { travelMm: missing }), go({ travelMm: missing }, { travelMm: 100 }), go({ childOriginMm: [missing, 0, 0] }, { travelMm: 100 }),
      go({ yawDeg: missing }, { travelMm: 100 }), go({}, { travelMm: 100 }, { childLevelElevationMm: missing })];
    for (const a of answers) {
      expect([missing, a.state]).toEqual([missing, "not-proven"]);
      expect(a.unresolvedEvidence).toEqual([{ obstacleId: "crate", reason: "invalid-or-unresolved-move", earliestPossibleMm: 0, possibleSpanMm: null }]);
    }
  }
});

describe("a saved model with a null where a number was", () => {
  const change = (m: ModelState, id: string, more: object): ModelState => ({ ...m, elements: { ...m.elements, [id]: { ...m.elements[id], ...more } as BimElement } });
  const go = (m: ModelState, spec: object = {}) => checkStraightMove(m, { partId: "crate", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 2000, ...spec }, []);
  const reasons = (m: ModelState) => { const a = go(m); return [a.state, ...a.unresolvedEvidence.map(e => `${e.obstacleId}: ${e.reason}`)]; };
  const missing = (id: string) => ["not-proven", `${id}: stored-number-missing`];
  // Each thing stands across the slide at x = 1000. Read as 0, the missing number puts it somewhere else.
  const crate = boxPart("crate", [100, 100, 1000], 0, 5000);
  const wall = rec("wall", "wall", { start: { x: 1000, y: 4000 }, end: { x: 1000, y: 6000 }, height: 2500, thickness: 100, wallType: "simple" });
  const column = rec("column", "column", { material: "concrete", position: { x: 1000, y: 5000 }, size: { x: 200, y: 200 }, height: 3000, placement: { kind: "point", levelId: "floor", position: { x: 1000, y: 5000 }, offsetMm: 0, rotationDeg: 0 } });

  it("isn't read as 0 for a wall, a column or a part", () => {
    const m = model(...crate, wall), n = model(...crate, column), o = model(...crate, ...boxPart("post", [100, 100, 1000], 1000, 5000));
    for (const at of [m, n, o]) expect(go(at).state).toBe("blocked");
    expect(reasons(change(m, "wall", { end: { x: 1000, y: null }, start: { x: 1000, y: 3000 } }))).toEqual(missing("wall"));
    expect(reasons(change(n, "column", { position: { x: 1000, y: null } }))).toEqual(missing("column"));
    expect(reasons(change(o, "post", { position: { x: 1000, y: null } }))).toEqual(missing("post"));
    expect(reasons(change(o, "post", { offsetMm: null }))).toEqual(missing("post"));
  });

  it("isn't read as 0 for the part that moves", () => {
    const m = model(...crate, ...boxPart("post", [100, 100, 1000], 1000, 5000));
    expect(go(change(m, "crate", { position: { x: 0, y: null } })).state).toBe("not-proven");
    expect(checkTurnMove(change(m, "crate", { position: { x: 0, y: null } }), { partId: "crate", kind: "turn", localAxis: [0, 0, 1], fromDeg: 0, toDeg: 5 }, []).state).toBe("not-proven");
  });

  it("isn't read as 0 for a size or a place its type gives", () => {
    const post = boxPart("post", [100, 100, 1000], 1000, 0), type = post[0] as unknown as { definition: object };
    const having = (along: number | null) => model(...crate, ...post.slice(1), { ...type, definition: { ...type.definition, typeValues: { along },
      typeParams: [{ name: "along", label: "Along", kind: "length", default: 0 }], geometry: [{ kind: "box", center: [0, { param: "along" }, 500], size: [100, 100, 1000] }] } } as unknown as BimElement);
    expect(go(having(5000)).state).toBe("blocked");
    expect(reasons(having(null))).toEqual(missing("post"));
  });

  it("isn't read as 0 for a level's height, nor for a beam's height above it", () => {
    const upper = rec("upper", "level", { name: "upper", elevationMm: 3000 });
    const m = model(...crate, upper, ...boxPart("post", [100, 100, 1000], 1000, 5000));
    const post = change(m, "post", { levelId: "upper", offsetMm: -3000 });
    const ends = { start: { x: 1000, y: 4000 }, end: { x: 1000, y: 6000 } };
    const beam = model(...crate, upper, rec("beam", "beam", { partition: { level: "upper" }, widthMm: 200, depthMm: 400, ...ends,
      placement: { kind: "line", levelId: "upper", ...ends, startOffsetMm: -2500, endOffsetMm: -2500, lateral: "center", vertical: "top" } }));
    for (const at of [post, beam]) {
      expect(go(at).state).toBe("blocked");
      for (const elevationMm of [null, undefined, NaN]) {
        const a = go(change(at, "upper", { elevationMm }));
        expect([elevationMm, a.state]).toEqual([elevationMm, "not-proven"]);
        expect(a.unresolvedEvidence).toContainEqual({ obstacleId: "upper", reason: "level-height-missing", earliestPossibleMm: 0, possibleSpanMm: null });
      }
    }
    for (const startOffsetMm of [null, undefined])
      expect(reasons(change(beam, "beam", { placement: { ...(beam.elements.beam as unknown as { placement: object }).placement, startOffsetMm, endOffsetMm: startOffsetMm } }))).toEqual(missing("beam"));
  });

  it("isn't read as 0 for a hole in a wall, though nothing stands in the hole", () => {
    // The wall runs from y = 0 to 6000. The hole is at 4000 to 5000, away from the crate. Read as 0, it opens right in the crate's way.
    const long = change(model(...boxPart("crate", [100, 100, 1000], 0, 500), wall), "wall", { start: { x: 1000, y: 0 }, end: { x: 1000, y: 6000 } });
    const hole = rec("hole", "opening", { hostId: "wall", openingType: "opening", offset: 4000, width: 1000, height: 2100, position: { x: 1000, y: 4000 }, values: { "opening.sill_mm": 0 } });
    const m = { ...long, elements: { ...long.elements, hole } };
    expect(go(m).state).toBe("not-proven");
    expect(go(change(m, "hole", { offset: 500 })).state).toBe("clear");
    const a = go(change(change(m, "hole", { offset: null }), "crate", { position: { x: 0, y: 200 } }));
    expect([a.state, ...a.unresolved]).toEqual(["not-proven", "hole"]);
  });

  it("isn't read as 0 for a typical's copy", () => {
    const post = boxPart("post", [100, 100, 1000], 1000, 0).map(e => ({ ...e, groupId: "bay" }));
    const having = (y: number | null) => model(...crate, ...post, rec("bay", "organization", { entry: { type: "group", name: "Bay",
      typical: { label: "Bay", mark: "001", basePoint: { x: 0, y: 0 }, copies: [{ id: "c", mark: "002", offset: { x: 0, y }, rotationDeg: 0 }] } } }));
    expect(go(having(5000)).state).toBe("blocked");
    const a = go(having(null));
    expect([a.state, ...a.unresolvedEvidence.map(e => e.reason)]).toEqual(["not-proven", "typical-copy-number-missing"]);
  });

  it("retains a solid with an IFC type but no occurrence class, while refusing a blank coordinate", () => {
    const source = partSourceSchema.parse({
      kind: "ifc", entity: "IfcBuildingElementProxy", typeName: "Post", boundingBoxGeometry: true,
      exportClass: { type: "USERDEFINED", occurrence: null },
    });
    const at = (y: number, center: number | null = 0) => {
      const post = boxPart("post", [100, 100, 1000], 1000, y);
      const type = post[0];
      if (type?.kind !== "part_type") throw new Error("Missing post type");
      return model(...crate, ...post.slice(1), { ...type, definition: { ...type.definition, source,
        geometry: [{ kind: "box", center: [0, center, 500], size: [100, 100, 1000] }] } } as unknown as BimElement);
    };
    expect(go(at(0)).state).toBe("clear");
    expect(go(at(5000)).state).toBe("blocked");
    expect(reasons(at(0, null))).toEqual(["not-proven", "post: unresolved-primitives"]);
  });

  it("leaves what an imported file kept blank alone", () => {
    const blank = { provenance: { ifcSets: [{ name: "Set", properties: [{ name: "Note", value: { kind: "single", value: null } }] }] } };
    expect(go(change(model(...crate, wall), "wall", blank)).state).toBe("blocked");
    expect(go(change(model(...crate, wall), "wall", { ...blank, start: { x: 1000, y: 9000 }, end: { x: 1000, y: 7000 } })).state).toBe("clear");
  });
});
