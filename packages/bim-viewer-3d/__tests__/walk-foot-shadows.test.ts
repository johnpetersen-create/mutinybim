/**
 * @jest-environment node
 *
 * Standing on the floor: the patch under everyone in a walk, and feet that stay
 * on the ground whoever made the figure.
 */
import * as THREE from "three";
import { builtinPartTypes, setPartMeshProvider } from "@permitzip/bim-kernel";
import { MeshCache } from "@permitzip/bim-geometry";
import { nodeManifoldEngine } from "../../bim-geometry/testing/node-manifold";
import { GameWalkController } from "../src/game-walk";
import { partTypeMeshes, partTypeSkins } from "../src/native-geometry";
import { Wardrobe } from "../src/walk-avatars";
import type { Figure, FigureStep } from "../src/walk-figure";
import { FootShadows, spreadOf } from "../src/walk-foot-shadows";
import { PersonFigure } from "../src/walk-person";
import { WalkTogether, type Walker } from "../src/walk-together";

beforeAll(async () => setPartMeshProvider(new MeshCache(await nodeManifoldEngine())));
afterAll(() => setPartMeshProvider(null));

const SPREAD = { across: 0.3, along: 0.2, ahead: 0 };
const patchesOf = (shadows: FootShadows) => {
  const [mesh] = shadows.group.children;
  if (shadows.group.children.length !== 1 || !(mesh instanceof THREE.InstancedMesh)) throw new Error("everyone's patches are one draw");
  const matrix = new THREE.Matrix4();
  return Array.from({ length: mesh.count }, (_, i) => {
    mesh.getMatrixAt(i, matrix);
    const { x, y, z } = new THREE.Vector3().setFromMatrixPosition(matrix);
    return { x, y, z, across: new THREE.Vector3().setFromMatrixColumn(matrix, 0).length(), strength: mesh.geometry.getAttribute("strength").getX(i), dark: mesh.geometry.getAttribute("strength").getY(i) };
  });
};

describe("the patch under someone", () => {
  it("is one draw for a whole crowd, each where they stand, and gives its place to the next who comes", () => {
    const shadows = new FootShadows();
    const crowd = Array.from({ length: 40 }, () => shadows.add());
    crowd.forEach((one, i) => one.lay(new THREE.Vector3(i, 0, -i), 0, 0, SPREAD, []));
    const laid = patchesOf(shadows);
    expect(laid).toHaveLength(40);
    laid.forEach(({ x, z, strength }, i) => expect([x, z, strength]).toEqual([i, -i, 1]));
    crowd[3]?.dispose();
    crowd[3]?.dispose();
    expect(patchesOf(shadows)[3]?.strength).toBe(0);
    shadows.add();
    shadows.add();
    expect(patchesOf(shadows)).toHaveLength(41);
    shadows.dispose();
    expect(shadows.group.children).toHaveLength(0);
  });

  it("stays on the floor, fades and grows as they rise, and is gone a metre up or over nothing", () => {
    const shadows = new FootShadows();
    const one = shadows.add();
    const at = (y: number, floor: number | null) => {
      one.lay(new THREE.Vector3(0, y, 0), floor, 0, SPREAD, []);
      const [patch] = patchesOf(shadows);
      if (!patch) throw new Error("no patch");
      return patch;
    };
    const [low, high] = [at(2, 2), at(2.4, 2)];
    expect(high.y).toBeCloseTo(low.y);
    expect(high.strength).toBeLessThan(low.strength);
    expect(high.strength).toBeGreaterThan(0);
    expect(high.across).toBeGreaterThan(low.across);
    expect(at(3, 2).strength).toBe(0);
    expect(at(2, 2).strength).toBe(1);
    expect(at(2, null).strength).toBe(0);
    shadows.dispose();
  });

  it("has a small spot besides where each foot touches, turned with them, gone with the foot and with a hop", () => {
    const shadows = new FootShadows();
    const [one, other] = [shadows.add(), shadows.add()];
    const sole = { x: 0.1, y: -0.2, long: 0.12, wide: 0.05, turn: Math.PI / 2, firm: 1 };
    const spots = (y: number, touches: (typeof sole)[], yaw = 0) => {
      one.lay(new THREE.Vector3(5, y, 0), 0, yaw, SPREAD, touches);
      return patchesOf(shadows).filter(({ dark }) => dark > 0);
    };
    const both = spots(0, [sole, { ...sole, x: -0.1 }]);
    expect(both.map(({ x }) => x)).toEqual([expect.closeTo(5.1), expect.closeTo(4.9)]);
    for (const { z, across, strength } of both) {
      expect(z).toBeCloseTo(-0.2);
      expect(across).toBeLessThan(0.2);
      expect(strength).toBe(0);
    }
    // Facing -X now, so what was before them is to that side.
    expect(spots(0, [sole], Math.PI / 2)).toMatchObject([{ x: expect.closeTo(4.8), z: expect.closeTo(-0.1) }]);
    expect(spots(0.05, [sole])).toEqual([]);
    spots(0, [sole, sole]);
    one.hide();
    expect(patchesOf(shadows).some(({ dark, strength }) => dark > 0 || strength > 0)).toBe(false);
    one.dispose();
    other.dispose();
    for (let i = 0; i < 4; i++) shadows.add();
    expect(patchesOf(shadows)).toHaveLength(4);
    shadows.dispose();
  });

  it("is as faint as the even light it keeps off", () => {
    const shadows = new FootShadows();
    shadows.add();
    const [mesh] = shadows.group.children;
    if (!(mesh instanceof THREE.InstancedMesh) || !(mesh.material instanceof THREE.ShaderMaterial)) throw new Error("no patch");
    const { uniforms } = mesh.material;
    const dark = (light: number) => {
      shadows.setEvenLight(light);
      return Number(uniforms.light?.value);
    };
    expect(dark(0)).toBe(0);
    expect(dark(0.005)).toBeLessThan(0.05);
    expect(dark(0.6)).toBeGreaterThan(0.45);
    expect(dark(50)).toBeLessThan(0.6);
    shadows.dispose();
  });

  it("is as wide as what stands there, and hardly wider for one long thin thing on it", () => {
    const body = Array.from({ length: 200 }, (_, i) => [Math.cos(i) * 0.4, Math.sin(i) * 0.8] as const);
    const { across, along } = spreadOf(body);
    expect(along).toBeGreaterThan(across * 1.5);
    expect(along).toBeGreaterThan(0.8);
    expect(spreadOf([...body, [2, 0]]).across).toBeLessThan(across * 1.3);
  });

  it("lies under the middle of a body that stands behind its own feet, whichever way it faces", () => {
    const spread = spreadOf([[-0.2, 1], [0.2, 1], [-0.2, 3], [0.2, 3]]);
    expect(spread.ahead).toBeCloseTo(-2);
    const shadows = new FootShadows();
    shadows.add().lay(new THREE.Vector3(5, 0, 5), 0, Math.PI / 2, spread, []);
    const [patch] = patchesOf(shadows);
    expect(patch?.x).toBeCloseTo(7);
    expect(patch?.z).toBeCloseTo(5);
    shadows.dispose();
  });
});

describe("who has one", () => {
  const builtin = builtinPartTypes().find(({ id }) => id.startsWith("builtin:avatar-"));
  const camera = new THREE.PerspectiveCamera();
  const walk = () => {
    const floorUnder = jest.fn((_: Readonly<THREE.Vector3>, _reachM: number): number | null => 0);
    const wardrobe = new Wardrobe({ definition: () => null, types: () => [], meshes: (d) => partTypeMeshes(d, "m"), skins: (d) => partTypeSkins(d, "m"), material: () => new THREE.MeshStandardMaterial(), floorUnder });
    const share = new WalkTogether(new THREE.Scene(), jest.fn(), jest.fn(), undefined, undefined, wardrobe);
    const told = (pose: Partial<Walker["pose"]>, frames = 60) => {
      share.receive("a", { id: "a", name: "A", pose: { x: 0, y: 0, z: -4, yaw: 0, pitch: 0, eyeHeight: 1.65, ...pose } }, 0);
      for (let i = 0; i < frames; i++) {
        wardrobe.step(() => true);
        share.step(new GameWalkController(), camera, 0.016, 0);
      }
      return patchesOf(wardrobe.shadows)[0];
    };
    return { share, wardrobe, floorUnder, told };
  };

  it("is anyone in the walk, in whatever they wear, and the model is only asked about someone off the ground", () => {
    const { share, wardrobe, floorUnder, told } = walk();
    expect(told({})).toMatchObject({ strength: 1 });
    expect(told({ avatar: builtin?.id })).toMatchObject({ strength: 1 });
    // On an upper floor the feet say where it is.
    expect(told({ y: 3 })?.y).toBeCloseTo(3, 1);
    expect(floorUnder).not.toHaveBeenCalled();
    const jump = told({ y: 0.5, stance: "air" });
    expect(floorUnder).toHaveBeenCalled();
    expect(jump?.y).toBeCloseTo(0, 1);
    expect(jump?.strength).toBeGreaterThan(0);
    expect(jump?.strength).toBeLessThan(0.6);
    share.receive("a", null);
    expect(patchesOf(wardrobe.shadows)[0]?.strength).toBe(0);
    share.dispose();
  });
});

describe("the floor under someone in the air", () => {
  it("is the nearest thing below in reach", () => {
    const floor = new THREE.Mesh(new THREE.BoxGeometry(4, 0.2, 4), new THREE.MeshBasicMaterial());
    floor.position.y = -0.1;
    floor.updateMatrixWorld(true);
    const walker = new GameWalkController();
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(0, 1.65, 0);
    walker.start(camera, null, () => [floor]);
    expect(walker.floorUnder(new THREE.Vector3(1, 0.6, 1), 1)).toBeCloseTo(0);
    expect(walker.floorUnder(new THREE.Vector3(1, 1.4, 1), 1)).toBeNull();
    expect(walker.floorUnder(new THREE.Vector3(9, 0.6, 1), 1)).toBeNull();
    walker.stop();
  });
});

describe("feet on the ground", () => {
  const lowest = (figure: Figure) => {
    figure.root.updateMatrixWorld(true);
    const point = new THREE.Vector3();
    let low = Infinity;
    figure.root.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const at = o.geometry.getAttribute("position");
      for (let i = 0; i < at.count; i++) low = Math.min(low, point.fromBufferAttribute(at, i).applyMatrix4(o.matrixWorld).y);
    });
    return low;
  };
  const still: FigureStep = { seconds: 1 / 60, movedM: 0, pitch: 0, eyeHeightM: 1.65, crouched: false, airborne: false, seated: false, reach: 0 };
  const built = (id: string) => {
    const definition = builtinPartTypes().find((type) => type.id === id)?.definition;
    if (!definition) throw new Error(`no ${id}`);
    const wardrobe = new Wardrobe({ definition: () => null, types: () => [], meshes: (d) => partTypeMeshes(d, "m"), skins: (d) => partTypeSkins(d, "m"), material: () => new THREE.MeshStandardMaterial() });
    wardrobe.claim(definition);
    wardrobe.step(() => true);
    const figure = wardrobe.figure(definition);
    if (!figure) throw new Error(`${id} wasn't made`);
    return figure;
  };
  const figures: [string, () => Figure][] = [
    ["the plain person", () => new PersonFigure({ name: "Ann", color: new THREE.Color("teal") })],
    ...builtinPartTypes().filter(({ id }) => id.startsWith("builtin:avatar-")).map(({ id }): [string, () => Figure] => [id, () => built(id)]),
  ];

  it.each(figures)("keeps the lower one there in every step it takes: %s", (_, make) => {
    const figure = make();
    for (let i = 0; i < 60; i++) figure.step(still);
    const stood = lowest(figure);
    const off: number[] = [];
    expect(figure.touches.length).toBeGreaterThan(1);
    const across = figure.touches.map(({ x }) => x);
    expect(Math.min(...across)).toBeLessThan(-0.03);
    expect(Math.max(...across)).toBeCloseTo(-Math.min(...across), 1);
    expect(Math.max(...across)).toBeLessThan(0.5);
    for (const { long, wide, firm } of figure.touches) {
      expect(long).toBeGreaterThan(0.06);
      expect(wide).toBeLessThan(long);
      expect(firm).toBeGreaterThan(0.8);
    }
    const down = new Set<number>();
    for (let i = 0; i < 90; i++) {
      figure.step({ ...still, movedM: 1.4 / 60 });
      off.push(Math.abs(lowest(figure) - stood) * 1000);
      down.add(figure.touches.length);
    }
    // One foot after the other, never none.
    expect(down.has(1)).toBe(true);
    expect(down.has(0)).toBe(false);
    figure.step({ ...still, airborne: true, seconds: 1 });
    expect(figure.touches).toEqual([]);
    expect(Math.max(...off)).toBeLessThan(5);
    figure.dispose();
  });
});
