/**
 * @jest-environment node
 */
import * as THREE from "three";
import {
  buildIesSpotTexture,
  DEFAULT_REALISTIC_RENDER_STYLE,
  RealisticPostProcessBackend,
  haltonSequence,
  sampleIesCookieAlpha,
} from "../src/realistic-pipeline";
import {
  DEFAULT_GAME_WALK_CONFIG,
  GameWalkController,
  resolveGroundHeight,
  resolveHorizontalSlide,
} from "../src/game-walk";
import {
  registerRenderBackend,
  registeredRenderBackendIds,
  renderBackendFactory,
  unregisterRenderBackend,
  type RenderBackend,
} from "../src/render-backend";

function makeBoxMesh(
  width: number,
  height: number,
  depth: number,
  x: number,
  y: number,
  z: number,
): THREE.Mesh {
  const geo = new THREE.BoxGeometry(width, height, depth);
  const mat = new THREE.MeshStandardMaterial({ color: 0xcccccc });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(x, y, z);
  return mesh;
}

describe("IES photometric spotlight cookie", () => {
  it("peaks at the center and falls off smoothly to zero at the circular aperture edge", () => {
    const center = sampleIesCookieAlpha(0.5, 0.5, 60, 0.5);
    const mid = sampleIesCookieAlpha(0.72, 0.5, 60, 0.5);
    const outer = sampleIesCookieAlpha(0.92, 0.5, 60, 0.5);
    const rim = sampleIesCookieAlpha(1.0, 0.5, 60, 0.5);
    const corner = sampleIesCookieAlpha(0.0, 0.0, 60, 0.5);

    expect(center).toBeCloseTo(1.0, 5);
    expect(mid).toBeGreaterThan(0);
    expect(mid).toBeLessThan(center);
    expect(outer).toBeGreaterThan(0);
    expect(outer).toBeLessThan(mid);
    expect(rim).toBe(0);
    expect(corner).toBe(0);
  });

  it("interpolates normalized custom IES vertical candela curves from 0° nadir to 90°", () => {
    // Batwing photometric distribution peaking at 22.5° off-nadir
    const batwing = [0.4, 1.0, 0.6, 0.1, 0.0];
    const atNadir = sampleIesCookieAlpha(0.5, 0.5, 180, 0.1, batwing);
    const at22_5 = sampleIesCookieAlpha(0.625, 0.5, 180, 0.1, batwing);
    const at33_75 = sampleIesCookieAlpha(0.6875, 0.5, 180, 0.1, batwing);
    const at45 = sampleIesCookieAlpha(0.75, 0.5, 180, 0.1, batwing);
    const at67_5 = sampleIesCookieAlpha(0.875, 0.5, 180, 0.1, batwing);

    expect(atNadir).toBeCloseTo(0.4, 3);
    expect(at22_5).toBeCloseTo(1.0, 3);
    expect(at33_75).toBeCloseTo(0.8, 3);
    expect(at45).toBeCloseTo(0.6, 3);
    expect(at67_5).toBeCloseTo(0.1, 3);
  });

  it("builds a deterministic 128x128 RGBA DataTexture with bright center and dark corners", () => {
    const tex = buildIesSpotTexture(70, 0.45);
    expect(tex).toBeInstanceOf(THREE.DataTexture);
    const img = tex.image as { width: number; height: number; data: Uint8Array };
    expect(img.width).toBe(128);
    expect(img.height).toBe(128);
    expect(img.data.length).toBe(128 * 128 * 4);

    const centerIdx = (64 * 128 + 64) * 4;
    expect(img.data[centerIdx]).toBeGreaterThan(240);
    expect(img.data[centerIdx + 3]).toBe(255);

    // Corner outside circular aperture must be black
    expect(img.data[0]).toBe(0);
    expect(img.data[1]).toBe(0);
    expect(img.data[2]).toBe(0);
    expect(img.data[3]).toBe(255);

    tex.dispose();
  });
});

describe("haltonSequence", () => {
  it("produces exact low-discrepancy radical-inverse values strictly inside (0, 1)", () => {
    expect(haltonSequence(1, 2)).toBeCloseTo(0.5, 12);
    expect(haltonSequence(2, 2)).toBeCloseTo(0.25, 12);
    expect(haltonSequence(3, 2)).toBeCloseTo(0.75, 12);
    expect(haltonSequence(4, 2)).toBeCloseTo(0.125, 12);

    expect(haltonSequence(1, 3)).toBeCloseTo(1 / 3, 12);
    expect(haltonSequence(2, 3)).toBeCloseTo(2 / 3, 12);
    expect(haltonSequence(3, 3)).toBeCloseTo(1 / 9, 12);

    const pairs = new Set<string>();
    let lowHalf = 0;
    let highHalf = 0;
    let sumX = 0;
    let sumY = 0;
    const count = 64;

    for (let i = 1; i <= count; i++) {
      const hx = haltonSequence(i, 2);
      const hy = haltonSequence(i, 3);
      expect(hx).toBeGreaterThan(0);
      expect(hx).toBeLessThan(1);
      expect(hy).toBeGreaterThan(0);
      expect(hy).toBeLessThan(1);
      pairs.add(`${hx.toFixed(9)},${hy.toFixed(9)}`);
      if (hx < 0.5) lowHalf += 1;
      else highHalf += 1;
      sumX += hx;
      sumY += hy;
    }

    expect(pairs.size).toBe(count);
    expect(lowHalf).toBe(32);
    expect(highHalf).toBe(32);
    expect(Math.abs(sumX / count - 0.5)).toBeLessThan(0.05);
    expect(Math.abs(sumY / count - 0.5)).toBeLessThan(0.05);
  });
});

describe("resolveGroundHeight", () => {
  const floor = makeBoxMesh(20, 0.2, 20, 0, -0.1, 0); // top surface at y = 0.0
  const stairStep = makeBoxMesh(2, 0.3, 2, 3, 0.15, 0); // top surface at y = 0.30
  const ceiling = makeBoxMesh(20, 0.2, 20, 0, 2.9, 0); // underside at y = 2.80, top at y = 3.00
  const colliders = [floor, stairStep, ceiling];

  it("snaps onto a floor mesh while ignoring ceilings above maxStepUpM", () => {
    const height = resolveGroundHeight(new THREE.Vector3(0, 1.65, 0), 0, colliders, 0.45);
    expect(height).not.toBeNull();
    expect(height!).toBeCloseTo(0, 4);
  });

  it("climbs a stair step within maxStepUpM", () => {
    const height = resolveGroundHeight(new THREE.Vector3(3, 1.65, 0), 0, colliders, 0.45);
    expect(height).not.toBeNull();
    expect(height!).toBeCloseTo(0.3, 4);
  });

  it("ignores surfaces above maxStepUpM and returns null over empty void", () => {
    const highSoffit = makeBoxMesh(4, 0.2, 4, 30, 1.2, 0); // y = 1.1..1.3, well above 0.45
    const noFloorUnderSoffit = resolveGroundHeight(new THREE.Vector3(30, 1.65, 0), 0, [highSoffit], 0.45);
    expect(noFloorUnderSoffit).toBeNull();

    const voidHeight = resolveGroundHeight(new THREE.Vector3(100, 1.65, 100), 0, colliders, 0.45);
    expect(voidHeight).toBeNull();
  });
});

describe("resolveHorizontalSlide", () => {
  const radius = DEFAULT_GAME_WALK_CONFIG.collisionRadiusM;

  it("blocks straight penetration through a solid wall box", () => {
    // Wall spans z in [-2.15, -1.85], x in [-5, 5], y in [0, 3]
    const wall = makeBoxMesh(10, 3, 0.3, 0, 1.5, -2);
    const origin = new THREE.Vector3(0, 1.65, 0);
    const step = resolveHorizontalSlide(origin, new THREE.Vector3(0, 0, -5), [wall], radius);
    const endZ = origin.z + step.z;

    expect(Math.abs(step.x)).toBeLessThan(1e-4);
    expect(endZ).toBeGreaterThanOrEqual(-1.85 + radius - 0.01);
    expect(endZ).toBeLessThan(0);
  });

  it("slides smoothly parallel to a wall face on diagonal impact", () => {
    const wall = makeBoxMesh(10, 3, 0.3, 0, 1.5, -2);
    const origin = new THREE.Vector3(0, 1.65, -1.2);
    const step = resolveHorizontalSlide(origin, new THREE.Vector3(2.0, 0, -2.0), [wall], radius);
    const endZ = origin.z + step.z;

    expect(endZ).toBeGreaterThanOrEqual(-1.85 + radius - 0.02);
    expect(step.x).toBeGreaterThan(1.5);
  });

  it("passes freely through an open doorway wider than 2 * radius", () => {
    // Left jamb ends at x = -0.6; right jamb starts at x = +0.6 -> 1.2 m clear doorway
    const leftWall = makeBoxMesh(4, 3, 0.3, -2.6, 1.5, -2);
    const rightWall = makeBoxMesh(4, 3, 0.3, 2.6, 1.5, -2);
    const origin = new THREE.Vector3(0, 1.65, 0);
    const desired = new THREE.Vector3(0, 0, -4);
    const step = resolveHorizontalSlide(origin, desired, [leftWall, rightWall], radius);

    expect(step.x).toBeCloseTo(0, 4);
    expect(step.z).toBeCloseTo(-4, 4);
  });
});

describe("GameWalkController headless lifecycle", () => {
  it("starts, snaps eye height to floor, transitions crouch smoothly, and stops cleanly without DOM", () => {
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 100);
    camera.position.set(0, 2.5, 0);
    const floor = makeBoxMesh(20, 0.2, 20, 0, -0.1, 0);
    let exited = 0;

    const controller = new GameWalkController();
    controller.start(camera, null, () => [floor], () => {
      exited += 1;
    });

    expect(controller.isActive()).toBe(true);
    expect(controller.isPointerLocked()).toBe(false);
    expect(camera.position.y).toBeCloseTo(DEFAULT_GAME_WALK_CONFIG.eyeHeightM, 3);

    controller.setCrouch(true);
    for (let i = 0; i < 60; i++) {
      controller.step(1 / 30);
    }
    expect(camera.position.y).toBeCloseTo(DEFAULT_GAME_WALK_CONFIG.crouchEyeHeightM, 2);

    controller.stop();
    expect(controller.isActive()).toBe(false);
    expect(exited).toBe(1);
    controller.dispose();
  });
});

describe("render backend registry round-trip", () => {
  const customId = "test.unit-custom-backend";

  afterEach(() => {
    unregisterRenderBackend(customId);
  });

  it("registers, looks up, lists, and unregisters custom backends alongside built-in realistic backends", () => {
    const builtIns = registeredRenderBackendIds();
    expect(builtIns).toContain("viewer.realistic");
    expect(builtIns).toContain("viewer.studio");
    expect(renderBackendFactory("viewer.realistic")).not.toBeNull();
    expect(renderBackendFactory("viewer.studio")).not.toBeNull();

    const stubBackend: RenderBackend = {
      id: customId,
      label: "Custom Test Backend",
      progressive: false,
      resize: () => {},
      resetAccumulation: () => {},
      render: () => true,
      progress: () => ({ samples: 0, targetSamples: 0, converged: true }),
      dispose: () => {},
    };
    const factory = () => stubBackend;

    registerRenderBackend(customId, factory);
    expect(renderBackendFactory(customId)).toBe(factory);
    expect(registeredRenderBackendIds()).toContain(customId);

    unregisterRenderBackend(customId);
    expect(renderBackendFactory(customId)).toBeNull();
    expect(registeredRenderBackendIds()).not.toContain(customId);
  });
});

it("applies the low detail step to the realistic composer's capped 4K walk and restores the ordinary floor", () => {
  const renderer = { capabilities: { isWebGL2: true, maxSamples: 4 } } as unknown as THREE.WebGLRenderer;
  const scene = new THREE.Scene();
  const backend = new RealisticPostProcessBackend(renderer, scene);
  const composer = {
    renderTarget1: new THREE.WebGLRenderTarget(),
    renderTarget2: new THREE.WebGLRenderTarget(),
    setPixelRatio: jest.fn(), setSize: jest.fn(), render: jest.fn(),
  };
  Object.assign(backend, { composer });
  const frame = {
    renderer, scene, camera: new THREE.PerspectiveCamera(), width: 3840, height: 2160,
    quality: "standard" as const, style: DEFAULT_REALISTIC_RENDER_STYLE, dirty: true,
  };
  backend.render({ ...frame, walking: true, pixelRatio: 0.5, detail: { resolution: 0.5, corners: false, glow: false } });
  expect(composer.setPixelRatio).toHaveBeenLastCalledWith(0.25);
  backend.render({ ...frame, walking: false, pixelRatio: 0.25 });
  expect(composer.setPixelRatio).toHaveBeenLastCalledWith(0.5);
});
