/**
 * @jest-environment jsdom
 *
 * What a walker's assistant is told of "here": where they stand and what they look at, in the model's own
 * millimetres. The whole viewer runs, so these are the numbers a person asking for a change would send.
 */
import { DEFAULT_SETTINGS, planCommit, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { ModelViewer3D } from "../src/viewer";
import { headlessViewer } from "./headless-viewer";

jest.mock("three", () => jest.requireActual("./headless-viewer").headlessThree(jest.requireActual("three")));
jest.mock("@thatopen/fragments", () => jest.requireActual("./headless-viewer").headlessFragments());

type Plan = readonly [x: number, y: number];
type Command = { readonly type: string } & Readonly<Record<string, unknown>>;
const point = ([x, y]: Plan) => ({ x, y });
const wall = (elementId: string, start: Plan, end: Plan): Command =>
  ({ type: "create_element", elementId, levelId: "L2", kind: "wall", placement: { kind: "line", start: point(start), end: point(end) }, size: { thicknessMm: 200, heightMm: 2700 } });
/** One storey up and well away from the model's zero, with a wall to the north and one to the east. */
const [X, Y, Z] = [40_000, 60_000, 3500];
const BUILDING: readonly Command[] = [
  { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
  { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: Z },
  { type: "create_element", elementId: "floor", levelId: "L2", kind: "slab", size: { thicknessMm: 150 }, placement: { kind: "area", outline: ([[X - 9000, Y - 9000], [X + 9000, Y - 9000], [X + 9000, Y + 9000], [X - 9000, Y + 9000]] as const).map(point) } },
  wall("north", [X - 5000, Y + 4000], [X + 5000, Y + 4000]),
  wall("east", [X + 3000, Y - 5000], [X + 3000, Y + 3000]),
];

function build(commands: readonly Command[]): ModelState {
  let model: ModelState = { modelId: "place", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const [n, command] of commands.entries()) {
    const request = { idempotencyKey: `step-${n}`, baseRevision: model.revision, actor: { id: "agent:test", name: "Test", kind: "agent" }, command } as unknown as Parameters<typeof planCommit>[2];
    const done = withUpgradePolicy(() => true, () => planCommit(model, [], request, () => "2026-12-24T00:00:00.000Z", []));
    if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
    model = done.model;
  }
  return model;
}

let dispose = () => {};
afterEach(() => dispose());

function standAndLook(to: Plan, site: readonly Command[] = []) {
  const made = headlessViewer(ModelViewer3D);
  ({ dispose } = made);
  const { viewer, pass } = made;
  viewer.setAuthored(build([...BUILDING, ...site]));
  expect(viewer.walkPlace()).toBeNull();
  const scene = ([x, y]: Plan) => ({ x: x / 1000, y: Z / 1000, z: -y / 1000 });
  viewer.dropIntoGameWalk(scene([X, Y]), scene(to));
  pass(0.3);
  const place = viewer.walkPlace();
  const mm = (p?: { x: number; y: number; z: number }) => p && { x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) };
  return { at: mm(place?.at), toward: mm(place?.toward), elementId: place?.elementId };
}

const SITES: readonly [string, readonly Command[]][] = [
  ["where the site is square to the model", []],
  ["where true north is turned", [{ type: "set_true_north", angleDeg: 37 }]],
  ["where the site is far away and high up", [
    { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 412_000_000, northSouth: 1_034_000_000, elevation: 88_000 } },
    { type: "set_true_north", angleDeg: -112 },
  ]],
  ["where people draw at an angle", [{ type: "set_working_angle", angleDeg: 30 }]],
];

describe.each(SITES)("%s", (_, site) => {
  it("gives the feet, the point on the face they look at, and that wall", () => {
    // The near face of each wall: 100 mm this side of its middle line.
    expect(standAndLook([X, Y + 4000], site)).toMatchObject({ at: { x: X, y: Y, z: Z }, toward: { x: X, y: Y + 3900 }, elementId: "north" });
    dispose();
    expect(standAndLook([X + 3000, Y], site)).toMatchObject({ at: { x: X, y: Y, z: Z }, toward: { x: X + 2900, y: Y }, elementId: "east" });
  });
});

it("says only where they stand when they look at nothing", () => {
  expect(standAndLook([X - 8000, Y])).toEqual({ at: { x: X, y: Y, z: Z }, toward: undefined, elementId: undefined });
});
