/** @jest-environment node */
import { asElementId, START_INVERT_KEY, type RunSegment } from "@permitzip/bim-kernel";
import { config, engineFor, Model } from "./fixtures";

const id = asElementId;
const base = { version: 0, authoredRev: {} };
const levelId = id("lvl-roof");
function crossing(width: number, offsetMm: number, height: number, rotationDeg = 45) {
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
      geometry: [{ kind: "box", center: [0, 0, height / 2], size: [width, 1600, height] }],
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
