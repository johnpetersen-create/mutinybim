/** @jest-environment node */
// Showcase sheet G-453's digger: its rams stay on their pins, its weight hangs plumb, and Moves stops it where the sheet says.
import { SHOWCASE_DIGGER } from "@permitzip/bim-first-party/seed";
import { applyMat4, asElementId, DEFAULT_SETTINGS, executeCommand, partTypeIssues, resolveDim, resolvePartModel, withUpgradePolicy, type ModelState, type PartModel3, type PartTypeDefinition, type Vec3 } from "@permitzip/bim-kernel";
import { openDrive } from "@permitzip/bim-moves";
import { armOf } from "@permitzip/bim-pack-structural";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { diggerType, showcaseDiggerSheet } from "../../bim-first-party/src/seed/showcase-digger";
import { DIGGER_ARM } from "../../bim-pack-structural/__tests__/fixtures/digger-arm";
import { moveHeldPieces } from "../../bim-moves/src/move-held-part";
import example from "../examples/drivable-digger";
import { runScript, sliceModel } from "../src";
import { madeBy, modelOf, must } from "./support/record-part";

type Pose = Readonly<Record<"boom" | "stick" | "bucket" | "slew", number>>;
const pose = (boom: number, stick: number, bucket: number, slew = 0): Pose => ({ boom, stick, bucket, slew });
const START = pose(45, -110, -60), HELD_CLOSE = pose(45, -135, -90);
const definition = diggerType();
/** Every control at both its ends with the others where they start, then the corners of the arm's whole range. */
const ends = definition.instanceParams.flatMap(({ name, min, max }) => [min, max].map((at) => ({ ...START, [name]: must(at, name) })));
const corners = [-10, 20, 55].flatMap((boom) => [-135, -90, -40].flatMap((stick) => [-95, -60, -20].map((bucket) => pose(boom, stick, bucket, 70))));

const EMPTY: ModelState = { modelId: "digger", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
/** The digger and its barrier on their slab, as the Showcase places them. */
function yard(barrierBackMm = 0): ModelState {
  let model = EMPTY;
  for (const command of [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 } as const, ...showcaseDiggerSheet().filter(({ type }) => type === "place_part" || type === "create_element")]) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const barrier = model.elements[asElementId(SHOWCASE_DIGGER.barrier)];
  if (barrier?.kind !== "part") throw new Error("no barrier");
  return { ...model, elements: { ...model.elements, [barrier.id]: { ...barrier, position: { ...barrier.position, y: barrier.position.y - barrierBackMm } } } };
}
const posed = (type: PartTypeDefinition, values: Pose) => {
  const resolved = resolvePartModel(modelOf(type), (d) => resolveDim(type, values, d), { detail: "fine" });
  const move = new Map(resolved.bodies?.map(({ id, transform }) => [id, transform]));
  return { issues: resolved.issues, at: (body: string, [x, y, z]: Vec3) => applyMat4(must(move.get(body), body), [x, y, z]) };
};
function pieces(values: Pose) {
  const model = yard(), part = model.elements[asElementId(SHOWCASE_DIGGER.partId)];
  if (part?.kind !== "part") throw new Error("no digger");
  return moveHeldPieces(model, { ...part, values: { ...values }, position: { x: 0, y: 0 } }, definition);
}

it("tells the structural add-on about its arm in the numbers that add-on's own test uses", () => {
  expect(armOf(definition)).toMatchObject(DIGGER_ARM);
  // As people get it from the Showcase, checked and stored with the rest of its type.
  const placed = Object.values(yard().elements).find((element) => element.kind === "part_type" && element.definition.typeName === definition.typeName);
  expect(placed?.kind === "part_type" && armOf(placed.definition)).toEqual(armOf(definition));
});

it("is a part with nothing wrong, and Moves reads every piece of it at both ends of every control", () => {
  expect(partTypeIssues(definition)).toEqual([]);
  for (const values of ends) expect(pieces(values)).toHaveLength(modelOf(definition).features.length);
});

it.each([["the Showcase's", () => definition], ["the example's", async () => must((await madeBy(example, ["example.digger"]))[0], "digger")]] as const)("keeps %s three rods on their pins over the whole range", async (_, of) => {
  const type = await of();
  const { closures } = modelOf(type);
  expect(closures).toHaveLength(3);
  for (const values of [START, ...ends, ...corners]) {
    const { issues, at } = posed(type, values);
    expect(issues).toEqual([]);
    for (const c of closures) {
      if (c.kind !== "coincident") throw new Error("each ram ends in a pin");
      const [rod, eye] = [c.a, c.b].map(({ body, at: p }) => at(body, [Number(p.x), Number(p.y), Number(p.z)]));
      for (const axis of [0, 1, 2]) expect(rod?.[axis]).toBeCloseTo(must(eye, "eye")[axis] ?? NaN, 6);
    }
  }
  // Moved 1 mm along the stick, an eye is off its rod, and the model says so.
  const model = modelOf(type);
  const off: PartModel3 = { ...model, closures: model.closures.map((c) => (c.kind === "coincident" && c.b.body === "bucket" ? { ...c, b: { ...c.b, at: { ...c.b.at, y: Number(c.b.at.y) + 1 } } } : c)) };
  expect(posed({ ...type, model: off }, START).issues).toHaveLength(1);
}, 120_000);

it("hangs the weight plumb, its front face where the arm's own trigonometry says", () => {
  const front = (values: Pose) => {
    const weight = must(pieces(values), "pieces").filter(({ name }) => name === "Test weight").flatMap(({ solid }) => solid.points);
    return { y: Math.max(...weight.map((p) => p.y)), level: Math.min(...weight.map((p) => p.z)), corners: weight.filter((p) => Math.abs(p.z - Math.min(...weight.map((q) => q.z))) < 1e-6).length };
  };
  // Boom 6,000 at 45 degrees from a foot 500 ahead, stick straight down, bucket turned right back: the hook is 550 behind the stick's end. Half the weight is 500.
  expect(front(HELD_CLOSE).y).toBeCloseTo(500 + 6000 * Math.SQRT1_2 - 550 + 500, 3);
  // Its hook is 1,700 + 6,000 sin 45 - 3,000 - 600 up, and its underside 2,010 below that.
  expect(front(HELD_CLOSE).level).toBeCloseTo(1700 + 6000 * Math.SQRT1_2 - 3000 - 600 - 2010, 3);
  // Four corners equally low, whatever the arm does.
  for (const values of [...ends, ...corners]) expect(front(values).corners).toBe(4);
});

describe("driven at BARRIER-1", () => {
  const drive = (values: Pose, lengthMm: number, back = 0) => {
    const model = yard(back), stop = openDrive(model, SHOWCASE_DIGGER.partId)?.step({ xMm: 0, yMm: 0, headingDeg: 0 }, { xMm: lengthMm, yMm: 0, headingDeg: 0 }, { ...values }, 0, Object.keys(model.elements));
    return stop ? { ...stop, afterMm: stop.share * lengthMm } : null;
  };

  it.each(SHOWCASE_DIGGER.drives)("the test weight meets it first $name, after what the sheet says", ({ pose: { boom, stick, bucket }, stopsMm }) => {
    const met = drive(pose(boom, stick, bucket), 9000);
    expect(met).toMatchObject({ obstacleId: SHOWCASE_DIGGER.barrier, piece: "Test weight" });
    expect(met?.afterMm).toBeCloseTo(stopsMm, 1);
    expect(drive(pose(boom, stick, bucket), stopsMm - 1)).toBeNull();
  });

  it("follows the arm and the barrier", () => {
    // By hand, held close: 11,000 - 4,692.64. The barrier 3,000 nearer: 8,000 - 4,692.64, which is 0.8268 of 4,000.
    expect(drive(HELD_CLOSE, 9000)?.afterMm).toBeCloseTo(6307.359, 1);
    expect(drive(HELD_CLOSE, 4000, 3000)).toMatchObject({ piece: "Test weight" });
    expect(drive(HELD_CLOSE, 4000, 3000)?.share).toBeCloseTo(0.8268, 4);
    // Slewed right round, the house's deck leads: 2,600 behind the slew centre, its underside 50 below the barrier's top.
    expect(drive({ ...HELD_CLOSE, slew: 180 }, 9000)?.piece).toBe("House");
    expect(drive({ ...HELD_CLOSE, slew: 180 }, 9000)?.afterMm).toBeCloseTo(11_000 - 2600, 1);
  });
});

it("the example drives its own digger at a wall 11,000 ahead and gets as far", async () => {
  const out = await runScript(example, { slice: sliceModel(EMPTY, { all: true }, [], SERVER_FEATURES, {}, {}), scriptHash: "sha256:digger", values: {} });
  const [report] = (out.report ?? []).map((r) => r.value) as unknown as Record<string, unknown>[];
  expect(report).toMatchObject({ state: "blocked", meets: "the barrier" });
  expect(report?.afterMm).toBeCloseTo(must(SHOWCASE_DIGGER.drives[0], "drive").stopsMm, 1);
}, 120_000);
