/**
 * @jest-environment node
 *
 * Hardware kept as a part of its own goes along with the door it is put on:
 * what is on the leaf moves with it, and tracks and springs stay.
 */
import * as THREE from "three";
import { MeshCache } from "@permitzip/bim-geometry";
import { asElementId, exampleFoldingLeaves, executeCommand, partBodyPoses, rideOn, setPartMeshProvider, UsableIndex, usablesOf, withUpgradePolicy, type Command, type ModelState, type PartRide, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { sectionalDoorCommands } from "@permitzip/bim-pack-architecture";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { DEFAULT_ELEVATIONS, elementSolids, partBodySolids, partFeatureSolids, type Solid } from "../src/native-geometry";
import { GameWalkController } from "../src/game-walk";
import { WalkPlay } from "../src/walk-play";
import type { WalkRider } from "../src/walk-mover-point";
import { walkMover } from "../src/walk-movers";

installFirstPartyAddOns();
beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

type Box = readonly [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number];

/** A part of plain boxes, each a drawn feature with the name given. Boxes that touch are one solid when it is drawn whole. */
function boxes(all: Readonly<Record<string, Box>>, more: Partial<PartTypeDefinition> = {}): PartTypeDefinition {
  const entries = Object.entries(all);
  return {
    schemaVersion: 1, familyName: "Door hardware", typeName: "Door hardware", category: "generic", hosting: "wall_face", instanceParams: [], connectors: [], geometry: [], symbol: [],
    typeParams: [{ name: "opening_accessory", label: "Opening accessory", kind: "boolean" }], typeValues: { opening_accessory: true }, tagFields: ["mark"], source: { kind: "script" },
    model: {
      schema: 2, id: "hardware", referencePlanes: [], symbols: [], planDisplay: "model", types: [],
      sketches: entries.map(([id, [x0, y0, , x1, y1]]) => ({
        id, name: id, plane: "base",
        points: ([["a", x0, y0], ["b", x1, y0], ["c", x1, y1], ["d", x0, y1]] as const).map(([k, u, v]) => ({ id: `${id}_${k}`, u, v })),
        entities: [{ kind: "rectangle", id: `${id}_edge`, corners: ["a", "b", "c", "d"].map((k) => `${id}_${k}`) }],
        constraints: [{ kind: "fix", point: `${id}_a`, u: x0, v: y0 }, { kind: "fix", point: `${id}_c`, u: x1, v: y1 }],
      })),
      profiles: entries.map(([id]) => ({ id: `${id}_p`, name: id, sketch: id, outer: { edges: [`${id}_edge`] } })),
      features: entries.map(([id, [, , z0, , , z1]]) => ({ kind: "extrude", id, name: id, operation: "join", profile: `${id}_p`, start: z0, end: z1 })),
    },
    ...more,
  } as unknown as PartTypeDefinition; // The command's own schema checks it.
}

const run = (state: ModelState, commands: readonly Command[]) => withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
  const r = executeCommand(model, command);
  if (!r.ok) throw new Error(`${command.type}: ${r.error.message}`);
  return r.model;
}, state));
const EMPTY = { modelId: "riders", revision: 0, elements: {}, connections: [], settings: { units: "imperial" } } as unknown as ModelState;

// A 2.4 m by 2.1 m door of four sections, in the middle of a 6 m wall. The part is put on the room's side of the wall, y into the room.
const SECTION = 525;
const HARDWARE: Readonly<Record<string, Box>> = {
  hinge: [-20, 0, SECTION - 40, 20, 12, SECTION + 40],
  roller: [1150, 0, SECTION * 2 - 20, 1260, 30, SECTION * 2 + 20],
  strut: [-1150, 0, SECTION * 3 + 100, 1150, 60, SECTION * 3 + 160],
  seal: [-1190, -60, 0, 1190, 0, 30],
  // The roller's stem runs into this, so drawn whole the two are one solid.
  track: [1210, 0, 0, 1260, 50, 2500],
  run: [1210, 50, 2450, 1260, 2300, 2500],
  spring: [-1100, 40, 2350, 1100, 140, 2450],
  pan: [-1200, -190, -10, 1200, 0, 0],
};

function overhead(hardware = boxes(HARDWARE), values: Record<string, string | number | boolean> = {}): ModelState {
  return run(EMPTY, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 200, heightMm: 4000 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } } },
    { type: "create_element_type", typeId: "ohd", name: "Overhead door", classId: "arch.sectional_door", forKinds: ["opening"], values: { "architecture.sectional_section_count": 4 } },
    ...sectionalDoorCommands({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 3000, side: 1, typeId: "ohd", mark: "OH", size: { widthMm: 2400, heightMm: 2100 } }),
    { type: "place_part", partId: "hw", typeId: "hw-type", partType: hardware, levelId: "L1", position: { x: 3000, y: 100 }, mark: "HW", host: { kind: "wall_face", elementId: "w", stationMm: 3000, side: 1 } },
    ...(Object.keys(values).length > 0 ? [{ type: "set_element_values", elementIds: ["hw"], values } satisfies Command] : []),
  ]);
}

function meshOf(solid: Solid): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(solid.mesh?.positions ?? new Float32Array(), 3));
  geometry.setIndex(new THREE.BufferAttribute(solid.mesh?.indices ?? new Uint32Array(), 1));
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial());
  mesh.position.set(...solid.center);
  mesh.rotation.y = solid.yaw;
  return mesh;
}

/** Open a door the way the viewer does, and see where each feature of the hardware goes. */
function open(model: ModelState, doorId = "d", hardwareId = "hw", older = false) {
  const door = model.elements[asElementId(doorId)];
  const part = model.elements[asElementId(hardwareId)];
  const use = usablesOf(model.elements, doorId)[0];
  if (!door || part?.kind !== "part" || !use) throw new Error("a door with hardware");
  const ride = rideOn(model.elements, doorId, hardwareId);
  const scene = new THREE.Scene();
  const names = new Map<THREE.Material, string>();
  const riders = (): WalkRider[] => (ride ? partFeatureSolids(part, DEFAULT_ELEVATIONS, model).map(({ bodyId, feature, solid }) => {
    const drawn = meshOf(solid);
    names.set(drawn.material as THREE.Material, feature ?? bodyId);
    return { mesh: drawn, putOn: true, ride: ride.of(bodyId, feature) };
  }) : []);
  const motion = walkMover("door")?.start?.({ elementId: doorId, scene, colliders: new THREE.Group(), how: use.how, solids: elementSolids(door, DEFAULT_ELEVATIONS, model), material: () => new THREE.MeshBasicMaterial(), meshes: () => [], take: () => (older ? riders().map(({ mesh }) => mesh) : []), ...(older ? {} : { riders }) });
  if (!motion) throw new Error("it opens");
  const places = () => {
    scene.updateMatrixWorld(true);
    const out: Record<string, THREE.Vector3> = {};
    scene.traverse((o) => { const name = o instanceof THREE.Mesh && names.get(o.material as THREE.Material); if (name) out[name] = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3()); });
    return out;
  };
  const shut = places();
  return {
    shut,
    moved(fraction: number) {
      motion.step(fraction, {}, 1);
      const now = places();
      return Object.keys(now).filter((name) => (now[name]?.distanceTo(shut[name] ?? new THREE.Vector3()) ?? 0) > 1e-3).sort();
    },
    places,
    step: (fraction: number) => motion.step(fraction, {}, 1),
  };
}

const riding = (bodies: readonly PartRide[]) => ({ behaviors: [{ kind: "rides", bodies }] });

it("takes an overhead door's hardware up with it, and leaves its tracks, springs and sill pan", () => {
  const door = open(overhead());
  expect(Object.keys(door.shut).sort()).toEqual(Object.keys(HARDWARE).sort());
  expect(door.moved(0.5)).toEqual(["hinge", "roller", "seal", "strut"]);
  door.step(1);
  const at = door.places();
  // All of it is overhead now. The top section went up first, so it is furthest back.
  for (const name of ["hinge", "roller", "seal", "strut"]) expect(at[name]?.y).toBeGreaterThan(1.9);
  const back = (name: string) => Math.abs((at[name]?.z ?? 0) - (door.shut[name]?.z ?? 0));
  expect(back("strut")).toBeGreaterThan(back("roller"));
  expect(back("roller")).toBeGreaterThan(back("hinge"));
  expect(door.moved(0)).toEqual([]);
});

it("still opens for a viewer that hands over meshes and says nothing of how they go along", () => {
  expect(open(overhead(), "d", "hw", true).moved(0.5)).toEqual(["hinge", "roller", "seal", "strut"]);
});

it("lets the part's type say which pieces go along, and a placed part's own values win", () => {
  const rides: PartRide[] = [{ body: "spring", piece: "section_4" }, { body: "hinge", stays: true }];
  expect(open(overhead(boxes(HARDWARE, riding(rides)))).moved(1)).toEqual(["roller", "seal", "spring", "strut"]);
  // A name the door has no piece for is no reason to drop it: where it sits decides.
  expect(open(overhead(boxes(HARDWARE, riding([{ body: "strut", piece: "flap" }])))).moved(1)).toContain("strut");
  expect(open(overhead(boxes(HARDWARE, riding(rides)), { "use.rides_piece": "leaf" })).moved(1)).toEqual(Object.keys(HARDWARE).sort());
  expect(rideOn(overhead(boxes(HARDWARE), { "use.rides": false }).elements, "d", "hw")).toBeNull();
});

it("goes with the door it is put on and no other, unless it names one", () => {
  const model = run(overhead(), [
    ...sectionalDoorCommands({ type: "create_hosted", elementId: "d2", kind: "opening", openingType: "door", hostId: "w", s: 5000, side: 1, typeId: "ohd", mark: "OH-2", size: { widthMm: 1200, heightMm: 2100 } }),
  ]);
  expect(rideOn(model.elements, "d2", "hw")).toBeNull();
  const named = run(model, [{ type: "set_element_values", elementIds: ["hw"], values: { "use.rides_on": "d2" } }]);
  expect(rideOn(named.elements, "d2", "hw")).not.toBeNull();
  expect(rideOn(named.elements, "d", "hw")).toBeNull();
  const index = new UsableIndex();
  index.read(model.elements);
  expect(index.ridersOf("d2")).toEqual([]);
  index.read(named.elements);
  expect(index.asked).toBe(1);
  expect(index.ridersOf("d2")).toEqual(["hw"]);
  // Hardware nobody marked is still told by its place, as before.
  const { typeParams: _p, typeValues: _v, ...plain } = boxes(HARDWARE);
  expect(rideOn(overhead({ ...plain, typeParams: [], typeValues: {} }).elements, "d", "hw")).toBeNull();
});

it("goes with the door on its own floor when it stands on no wall, and not with the one below it", () => {
  const { hosting: _wall, ...loose } = boxes(HARDWARE);
  const model = run(overhead(), [
    { type: "create_level", levelId: "L2", name: "Level 2", elevationMm: 4000 },
    ...["L1", "L2"].map((levelId): Command => ({ type: "place_part", partId: `loose-${levelId}`, typeId: "loose", partType: loose, levelId, position: { x: 3000, y: 100 } })),
  ]);
  expect(rideOn(model.elements, "d", "loose-L1")).not.toBeNull();
  expect(rideOn(model.elements, "d", "loose-L2")).toBeNull();
});

it("swings a lock set with its leaf by the same rule, and leaves the hinge post and the pan", () => {
  const lock: Record<string, Box> = { lever: [330, 0, 950, 430, 70, 990], strike: [457, -100, 900, 475, 0, 1050], pan: [-457, -140, 0, 457, 0, 10] };
  const model = run(EMPTY, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "w", kind: "wall", levelId: "L1", size: { thicknessMm: 150, heightMm: 2700 }, placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 4000, y: 0 } } },
    { type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 2000, side: 1, mark: "1", size: { widthMm: 914, heightMm: 2134 } },
    { type: "place_part", partId: "hw", typeId: "hw-type", partType: boxes(lock), levelId: "L1", position: { x: 2000, y: 75 }, mark: "HW", host: { kind: "wall_face", elementId: "w", stationMm: 2000, side: 1 } },
  ]);
  expect(open(model).moved(1)).toEqual(["lever"]);
});

it("rides on a scripted part's own moving body, however either is turned", () => {
  const leaves: PartTypeDefinition = { ...exampleFoldingLeaves(), interactions: [{ id: "leaves", name: "Leaves", trigger: "use", seconds: 0, states: [{ name: "Shut", values: { fold_q: 0 } }, { name: "Folded", values: { fold_q: 1 } }] }] };
  const body = leaves.model && "bodies" in leaves.model ? leaves.model.bodies[0]?.id : undefined;
  if (body === undefined) throw new Error("a part with a moving body");
  const { hosting: _wall, ...sign } = boxes({ plate: [-50, 0, 0, 50, 10, 100] }, riding([{ piece: body }]));
  const model = run(EMPTY, [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "place_part", partId: "carrier", typeId: "c-type", partType: leaves, levelId: "L1", position: { x: 1000, y: 500 }, rotationDeg: 30, mark: "C" },
    { type: "place_part", partId: "sign", typeId: "s-type", partType: sign, levelId: "L1", position: { x: 1100, y: 700 }, rotationDeg: 75, mark: "S" },
    { type: "set_element_values", elementIds: ["sign"], values: { "use.rides_on": "carrier" } },
  ]);
  const partOf = (id: string) => { const el = model.elements[asElementId(id)]; if (el?.kind !== "part") throw new Error(id); return el; };
  const definitionOf = (id: string) => { const t = model.elements[partOf(id).typeId]; if (t?.kind !== "part_type") throw new Error(id); return t.definition; };
  const back = jest.fn();
  const drawn: THREE.Mesh[] = [];
  const play = new WalkPlay({
    part: (id) => ({ part: partOf(id), definition: definitionOf(id) }), partIds: () => ["carrier", "sign"], partIdOf: () => null,
    solids: (part) => partBodySolids(part, DEFAULT_ELEVATIONS, model), mesh: ({ solid }) => meshOf(solid), hide: () => [() => {}], settled: () => {},
    riders: (id, restore) => {
      const ride = rideOn(model.elements, id, "sign");
      if (!ride) return [];
      restore.push(back);
      return partFeatureSolids(partOf("sign"), DEFAULT_ELEVATIONS, model).map(({ bodyId, feature, solid }) => { const mesh = meshOf(solid); drawn.push(mesh); return { mesh, putOn: true, ride: ride.of(bodyId, feature) }; });
    },
  });
  const camera = new THREE.PerspectiveCamera();
  const walk = new GameWalkController();
  walk.start(camera, null, () => []);
  play.play.use("carrier", "leaves");
  for (let i = 0; i < 5; i++) play.step(0.1, walk, camera);
  const pose = partBodyPoses(definitionOf("carrier"), { fold_q: 1 }).find((b) => b.id === body);
  const [plate] = drawn;
  if (!pose || !plate) throw new Error("both are drawn");
  // The same move worked out by hand: from the scene into the carrier's own frame, with its joints, and back.
  const carrier = new THREE.Matrix4().makeRotationZ(Math.PI / 6).setPosition(1000, 500, 0);
  const move = carrier.clone().multiply(new THREE.Matrix4().fromArray(pose.transform)).multiply(carrier.clone().invert());
  const still = new THREE.Matrix4().makeRotationZ((75 * Math.PI) / 180).setPosition(1100, 700, 0);
  const want = new THREE.Vector3(0, 0, 0).applyMatrix4(still).applyMatrix4(move);
  plate.updateMatrixWorld(true);
  const got = new THREE.Vector3(0, 0, 0).applyMatrix4(plate.matrixWorld);
  expect([got.x * 1000, -got.z * 1000, got.y * 1000].map(Math.round)).toEqual([want.x, want.y, want.z].map(Math.round));
  expect(got.distanceTo(new THREE.Vector3(1.1, 0, -0.7))).toBeGreaterThan(0.05);
  play.stop();
  expect(back).toHaveBeenCalledTimes(1);
});

it("refuses a type that names a body it doesn't have, or one twice", () => {
  expect(() => overhead(boxes(HARDWARE, riding([{ body: "hinges" }])))).toThrow(/no body or feature hinges.*hinge/s);
  expect(() => overhead(boxes(HARDWARE, riding([{ body: "hinge" }, { body: "hinge", stays: true }])))).toThrow(/twice/);
});
