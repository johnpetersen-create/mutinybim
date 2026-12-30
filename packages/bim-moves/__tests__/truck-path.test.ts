/** @jest-environment node */
// A truck path is a line someone drew to study a drive. Nothing stands there, so nothing can hit it.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { checkStraightMove, checkTurnMove, checkVehicleMove } from "@permitzip/bim-moves";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();
const across = [{ xMm: 1000, yMm: -400, elevationMm: 500 }, { xMm: 1000, yMm: 400, elevationMm: 500 }];
/** A 400 mm box on Level 1, and one civil line drawn across its way. */
function site(role: string | null, extra: object = {}): ModelState {
  const m = twoLevels("truck-path");
  m.ok({ type: "place_part", partId: "box", typeId: "box-type", levelId: "L1", position: { x: 0, y: 0 }, offsetMm: 500, partType: {
    familyName: "Test", typeName: "Box", category: "generic", typeParams: [], typeValues: {}, instanceParams: [], geometry: [{ kind: "box", center: [0, 0, 0], size: [400, 400, 400] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }], connectors: [], tagFields: [], source: { kind: "builtin", libraryVersion: "1" } } });
  if (role) m.ok({ type: "civil.create_feature_line", id: "line", role, name: "Fire truck", levelId: "L1", vertices: across, ...extra });
  return m.head;
}
const slide = (m: ModelState) => checkStraightMove(m, { partId: "box", kind: "slide", localAxis: [1, 0, 0], fromMm: 0, toMm: 2000 }, []);
const answers = (m: ModelState) => [
  slide(m),
  checkTurnMove(m, { partId: "box", kind: "turn", localAxis: [0, 0, 1], localPivotMm: [0, 0, 0], fromDeg: 0, toDeg: 90 }, []),
  checkVehicleMove(m, { kind: "vehicle", partId: "box", levelId: "L1", start: { x: 0, y: 0, headingDeg: 0 }, segments: [{ kind: "straight", lengthMm: 2000 }], obstacles: [],
    vehicle: { wheelbaseMm: 600, maxSteerDeg: 35, pieces: [{ id: "body", x: [-200, 200], y: [-200, 200], z: [300, 700] }] } }, []),
].map(a => a.state);
const edited = (m: ModelState, change: object): ModelState => ({ ...m, elements: { ...m.elements, line: { ...m.elements.line, ...change } as BimElement } });

it("a truck path across the way leaves a slide, a turn and a drive clear", () => {
  expect(answers(site(null))).toEqual(["clear", "clear", "clear"]);
  expect(answers(site("swept_path"))).toEqual(["clear", "clear", "clear"]);
});

it("lists the path it left out, with the reason", () => {
  expect(slide(site("swept_path")).coverage).toContainEqual({ id: "line", grade: "reference", reason: "truck-path-is-a-drawn-study-line" });
});

it.each([
  ["closed into a loop", { closed: true, vertices: [...across, { xMm: 1500, yMm: 0 }] }],
  ["asking for terrain checks", { sweptPathTerrain: { surfaceId: "ground" } }],
  ["with every setting it can have", { closed: false, site: "North yard", priority: 2, crossSlopePct: 1.5, parentFeatureLineId: "curb", targetSurfaceId: "ground", stageId: "stage-1", groupId: "g", phaseCreated: "phase-new",
    vertices: across.map((v) => ({ ...v, gradePctFromPrev: 1, offsetMm: 0, label: "EP" })) }],
  ["saved before lines could close", { closed: undefined }],
  ["with heights taken from a surface", { vertices: across.map(({ xMm, yMm }) => ({ xMm, yMm, relativeToSurfaceId: "ground" })) }],
] as const)("so does one %s", (_name, extra) => expect(slide(edited(site("swept_path"), extra)).state).toBe("clear"));

it.each(["silt_fence", "super_silt_fence", "diversion_dike", "site_fence", "curb_top", "building_pad"])("the same line drawn as a %s stays in the way", (role) => {
  expect(answers(site(role))).toEqual(["not-proven", "not-proven", "not-proven"]);
});

it.each<[string, object]>([
  ["a role this app doesn't know", { role: "truck_barrier" }],
  ["another class, which may have a body", { classId: "someone.barrier" }],
  ["a field a newer app added, which may be its size", { widthMm: 300 }],
  ["an unknown stored field set to null", { bodyRef: null }],
  ["sizes where partition labels belong", { partition: { level: "Level 1", zone: "Z1", discipline: "civil", widthMm: 300, heightMm: 400 } }],
  ["an array instead of partition labels", { partition: [300, 400] }],
  ["a size on one of its points", { vertices: across.map((v, i) => (i ? v : { ...v, widthMm: 300, heightMm: 400 })) }],
  ["a shape where its site name goes", { site: { geometry: [{ kind: "box", size: [400, 400, 400] }] } }],
  ["a shape where closed goes", { closed: { heightMm: 400 } }],
  ["a shape where its stage goes", { stageId: { heightMm: 400 } }],
  ["a shape where its cross slope goes", { crossSlopePct: { heightMm: 400 } }],
  ["a shape where its group goes", { groupId: { heightMm: 400 } }],
  ["a shape inside its partition", { partition: { level: "Level 1", zone: "Z1", discipline: "civil", body: { heightMm: 400 } } }],
  ["points it can't read", { vertices: [{ xMm: null, yMm: 0 }, { xMm: 1000, yMm: 0 }] }],
])("a stored line with %s stays in the way", (_name, change) => expect(answers(edited(site("swept_path"), change))).toEqual(["not-proven", "not-proven", "not-proven"]));
