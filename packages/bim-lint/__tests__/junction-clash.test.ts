/** @jest-environment node */
import { asElementId, START_INVERT_KEY, type PartTypeDefinition, type RunSegment } from "@permitzip/bim-kernel";
import { config, engineFor, Model } from "./fixtures";

const id = asElementId;
const base = { version: 0, authoredRev: {} };
const levelId = id("lvl-roof");
/** The junction drawn with a round chamber down to a 100 mm floor, which the clash check cuts out of its solid. */
function chambered(width: number, height: number): PartTypeDefinition["model"] {
  const corners = [[-width / 2, -800], [width / 2, -800], [width / 2, 800], [-width / 2, 800]] as const;
  const points = corners.map(([u, v], i) => ({ id: `p${i}`, u, v }));
  return {
    schema: 2, id: "chambered", planDisplay: "model", referencePlanes: [], symbols: [], types: [],
    sketches: [
      { id: "outside", name: "Outside", plane: "base", points, entities: [{ kind: "rectangle", id: "r", corners: ["p0", "p1", "p2", "p3"] }], constraints: points.map(({ id: point, u, v }) => ({ kind: "fix", point, u, v })) },
      { id: "chamber", name: "Chamber", plane: "base", points: [{ id: "c", u: 0, v: 0 }], entities: [{ kind: "circle", id: "rim", center: "c", radius: width * 0.4 }], constraints: [{ kind: "fix", point: "c", u: 0, v: 0 }] },
    ],
    profiles: [{ id: "outside", name: "Outside", sketch: "outside", outer: { edges: ["r"] } }, { id: "chamber", name: "Chamber", sketch: "chamber", outer: { edges: ["rim"] } }],
    features: [
      { kind: "extrude", id: "body", name: "Body", operation: "join", profile: "outside", start: 0, end: height },
      { kind: "extrude", id: "hole", name: "Chamber", operation: "cut", profile: "chamber", start: 100, end: height },
    ],
  };
}

function crossing(width: number, offsetMm: number, height: number, rotationDeg = 45, hollow = false) {
  const model = new Model();
  // Two 200 mm pipes running east and north. Their overlap extends 141 mm
  // along the diagonal, even though both start at the centre of the box.
  const pipe = (name: string, x: number, y: number): RunSegment => ({
    ...base, kind: "run_segment", id: id(name), domain: "pipe", levelId, systemId: id("sys"),
    start: { x: 0, y: 0, z: 400 }, end: { x, y, z: 410 }, flow: 0, branches: [],
    size: { shape: "pipe", nominalMm: 200, material: "pe" },
    links: { start: { elementId: id("box"), port: name } }, values: { [START_INVERT_KEY]: 300 },
  });
  model.put(
    { ...base, kind: "mep_system", systemKind: "condensate", domain: "pipe", id: id("sys"), name: "Drain" },
    { ...base, kind: "part_type", id: id("type"), definition: {
      familyName: "Junction", typeName: "Junction", category: "pipe_accessory", typeParams: [], typeValues: {}, instanceParams: [], connectors: [],
      geometry: hollow ? [] : [{ kind: "box", center: [0, 0, height / 2], size: [width, 1600, height] }],
      ...(hollow ? { model: chambered(width, height) } : {}),
      symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" },
    } },
    { ...base, kind: "part", id: id("box"), typeId: id("type"), levelId, position: { x: 0, y: 0 }, rotationDeg,
      offsetMm, mark: "J-1", values: {}, links: { a: { elementId: id("a"), port: "start" }, b: { elementId: id("b"), port: "start" } } },
    pipe("a", 3000, 0), pipe("b", 0, 3000),
  );
  return engineFor(model.head).check({ config: config() })
    .some(f => f.rule === "clash-self" && f.elementIds.includes("a") && f.elementIds.includes("b"));
}

it("keeps an overlap inside the actual junction clear on an elevated storey", () => {
  expect(crossing(800, 0, 900)).toBe(false);
});
it("reports pipes that still overlap beyond the narrow face of a rotated junction", () => {
  expect(crossing(220, 0, 900)).toBe(true);
});
it("reports overlaps above, below and partly through the junction lid", () => {
  expect(crossing(800, 0, 200)).toBe(true);
  expect(crossing(800, 600, 300)).toBe(true);
  expect(crossing(800, 0, 450)).toBe(true);
});
it("reads a junction with a chamber cut in it as the same whole body", () => {
  expect(crossing(800, 0, 900, 45, true)).toBe(false);
  expect(crossing(220, 0, 900, 45, true)).toBe(true);
  expect(crossing(800, 0, 450, 45, true)).toBe(true);
});
