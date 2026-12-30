/**
 * @jest-environment jsdom
 */
import * as THREE from "three";
import { asElementId } from "@permitzip/bim-kernel";
import { cropBoxScenePlanes } from "../src/crop-box";
import { DEFAULT_ATMOSPHERE_STATE } from "../src/atmosphere-controller";
import { GameWalkController } from "../src/game-walk";
import { WalkCompany } from "../src/walk-company";
import { WalkAvatars } from "../src/walk-avatars";
import { WalkBehind } from "../src/walk-behind";
import { WalkMarks } from "../src/walk-marks";
import { SiteContextRenderer } from "../src/site-context";
import { ModelViewer3D } from "../src/viewer";
import { WalkMotion } from "../src/walk";
import { KeptDraws } from "../src/kept-draws";
import { StandIn, WaitingDraws } from "../src/waiting-draws";
import { drawSolids } from "./draw-solids";

function makeFloorMesh(w: number, d: number, cx: number, cy: number, cz: number): THREE.Mesh {
  const geo = new THREE.BoxGeometry(w, 0.2, d);
  const mat = new THREE.MeshBasicMaterial();
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.set(cx, cy - 0.1, cz);
  mesh.updateMatrixWorld(true);
  return mesh;
}

function viewerRig(floorMesh: THREE.Mesh) {
  const canvas = document.createElement("canvas");
  document.body.appendChild(canvas);
  const perspective = new THREE.PerspectiveCamera(45, 4 / 3, 0.1, 5000);
  const ortho = new THREE.OrthographicCamera(-8, 8, 6, -6, -5000, 5000);
  const nativeRoot = new THREE.Group();
  nativeRoot.add(floorMesh);
  const referenceRoot = new THREE.Group();
  const massingGroup = new THREE.Group();

  const viewer = Object.create(ModelViewer3D.prototype) as ModelViewer3D;
  const walkPlay = { stop: jest.fn(), climbable: () => false };
  const avatars = new WalkAvatars({ definition: () => null, types: () => [], meshes: () => [], skins: () => [], material: () => new THREE.MeshBasicMaterial() });
  const fragments = { update: jest.fn(async () => {}) };
  Object.assign(viewer, {
    options: {},
    mode: "3d",
    projection: "perspective",
    paused: false,
    disposed: false,
    perspective,
    orthoView: ortho,
    container: canvas,
    renderer: { domElement: canvas, clippingPlanes: [] },
    pointerClaims: new Set(),
    passThroughListeners: new Set(),
    cameraListeners: new Set(),
    cameraSettledListeners: new Set(),
    zoomFloor: 1,
    walk: new WalkMotion(),
    walkOn: false,
    walkListeners: new Set(),
    gameWalk: new GameWalkController(),
    company: new WalkCompany(),
    walkPlay,
    walkEffects: { stop: () => false },
    gameWalkOn: false,
    avatars,
    behind: new WalkBehind(avatars),
    marks: new WalkMarks(),
    pendingTeleport: null,
    gameWalkListeners: new Set(),
    releaseGameWalkMode: null,
    cameraModeListeners: new Set(),
    activeCameraMode: null,
    activeCameraRelease: null,
    walkStep: new THREE.Vector3(),
    walkForward: new THREE.Vector3(),
    walkRight: new THREE.Vector3(),
    fragments,
    nativeRoot,
    referenceRoot,
    siteContextRenderer: { massingGroup },
    scene: new THREE.Scene(),
    references: new Map(),
    palette: { css: () => "orange" },
  });

  const controls = viewer["makeControls"](perspective);
  viewer["controls"] = controls;
  void controls.setLookAt(20, 15, 20, 0, 0, 0, false);
  controls.update(0);

  return { viewer, controls, perspective, walkPlay, gameWalk: viewer["gameWalk"] as GameWalkController };
}

it("releases the camera after a failed ground probe so the next Walk click starts movement", () => {
  const { viewer, controls, gameWalk } = viewerRig(makeFloorMesh(100, 100, 0, 0, 0));
  const entered = jest.fn();
  viewer.onGameWalkChange(entered);
  jest.spyOn(gameWalk, "resetFromCamera").mockImplementationOnce(() => { throw new Error("ground probe"); });
  expect(() => viewer.setGameWalk(true)).toThrow("ground probe");
  expect(viewer.gameWalking()).toBe(false);
  expect(viewer.cameraMode()).toBeNull();
  expect(controls.enabled).toBe(true);
  expect(entered).not.toHaveBeenCalledWith(true);
  try {
    viewer.setGameWalk(true);
    expect(entered).toHaveBeenLastCalledWith(true);
    expect(viewer.cameraMode()).toBe("game-walk");
    expect(controls.enabled).toBe(false);
  } finally {
    viewer.setGameWalk(false);
    controls.dispose();
  }
});

describe("walk mode teleportCamera (#903)", () => {
  it("keeps gameWalkOn true and controls disabled when teleportCamera is called while walking", () => {
    const floor = makeFloorMesh(20, 20, 0, 0, 0);
    const { viewer, controls, perspective, walkPlay, gameWalk } = viewerRig(floor);
    const events: boolean[] = [];
    viewer.onGameWalkChange((active) => events.push(active));

    viewer.setGameWalk(true);
    expect(viewer.gameWalking()).toBe(true);
    expect(gameWalk.isActive()).toBe(true);
    expect(controls.enabled).toBe(false);
    expect(events).toEqual([true]);

    // Teleport while already walking: kernel (3000, 2000, 1650) -> scene (3, 1.65, -2)
    viewer.teleportCamera(3000, 2000, 1650, 90, 0);

    expect(viewer.gameWalking()).toBe(true);
    expect(gameWalk.isActive()).toBe(true);
    expect(controls.enabled).toBe(false);
    expect(events).toEqual([true]);
    expect(perspective.position.x).toBeCloseTo(3, 3);
    expect(perspective.position.y).toBeCloseTo(1.65, 2);
    expect(perspective.position.z).toBeCloseTo(-2, 3);

    expect(walkPlay.stop).not.toHaveBeenCalled();
    viewer.setGameWalk(false);
    expect(walkPlay.stop).toHaveBeenCalledTimes(1);
    expect(viewer.gameWalking()).toBe(false);
    expect(gameWalk.isActive()).toBe(false);
    expect(controls.enabled).toBe(true);
    expect(events).toEqual([true, false]);
  });

  it("lands on the visible floor after a linked platform is hidden, shown or removed", async () => {
    const { viewer, perspective, gameWalk } = viewerRig(makeFloorMesh(20, 20, 0, 0, 0));
    const platform = makeFloorMesh(4, 4, 3, 0.3, -2);
    viewer["referenceRoot"].add(platform);
    Object.assign(viewer, {
      references: new Map([["link", { model: { object: platform } }]]),
      referenceTones: new Map(),
      sessionHiddenReferences: new Set(),
      markers: new Map(),
      refreshOrbitFallback: jest.fn(async () => {}),
    });
    Object.assign(viewer["fragments"], { disposeModel: jest.fn(async () => {}) });
    const rebuild = jest.spyOn(gameWalk["spatialIndex"], "rebuild");
    const land = (eyeY: number) => {
      viewer.teleportCamera(3000, 2000, 1650);
      expect(perspective.position.y).toBeCloseTo(eyeY, 3);
    };
    viewer.setGameWalk(true);
    try {
      land(1.95);
      viewer.setReferenceVisible("link", false);
      land(1.65);
      viewer.setReferenceVisible("link", false);
      land(1.65);
      expect(rebuild).toHaveBeenCalledTimes(2);
      viewer.setReferenceVisible("link", true);
      land(1.95);
      await viewer.removeReference("link");
      land(1.65);
      expect(rebuild).toHaveBeenCalledTimes(4);
      expect(viewer.gameWalking()).toBe(true);
    } finally {
      viewer.setGameWalk(false);
    }
  });

  it("refreshes walk collisions for site massing changes but reuses the index for imagery", () => {
    const { viewer, perspective, gameWalk } = viewerRig(makeFloorMesh(20, 20, 0, 0, 0));
    const site = new SiteContextRenderer();
    site.massingGroup.add(makeFloorMesh(4, 4, 3, 0.3, -2));
    Object.assign(viewer, {
      siteContextRenderer: site,
      atmosphere: DEFAULT_ATMOSPHERE_STATE,
      atmosphereListeners: new Set(),
    });
    const rebuild = jest.spyOn(gameWalk["spatialIndex"], "rebuild");
    const land = (eyeY: number) => {
      viewer.teleportCamera(3000, 2000, 1650);
      expect(perspective.position.y).toBeCloseTo(eyeY, 3);
    };
    viewer.setSiteContextVisibility({ massing: false });
    viewer.setGameWalk(true);
    try {
      land(1.65);
      viewer.setSiteContextVisibility({ massing: true });
      land(1.95);
      viewer.setSiteContextVisibility({ imagery: false });
      land(1.95);
      expect(rebuild).toHaveBeenCalledTimes(2);
      viewer.setAtmosphere({ siteContext: { ...viewer.getAtmosphere().siteContext, massing: false } });
      land(1.65);
      expect(rebuild).toHaveBeenCalledTimes(3);
    } finally {
      viewer.setGameWalk(false);
      site.dispose();
    }
  });

  it("updates walk landings when a GLB replaces a native fallback and styles restore it", async () => {
    const { viewer, perspective, gameWalk } = viewerRig(makeFloorMesh(20, 20, 0, 0, 0));
    const site = new SiteContextRenderer();
    const mount = jest.fn((_root: unknown, _id: string, _asset: unknown, _pose: unknown, loaded: () => void) => loaded());
    Object.assign(viewer, {
      siteContextRenderer: site,
      keptDraws: new KeptDraws(), nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(),
      visualFallbackMeshes: new Map(), visualAssetRoot: new THREE.Group(),
      visualAssetModulePromise: Promise.resolve({}), visualAssetManager: { mount },
      visualStyle: "shaded", materials: new Map(), toneMaterials: new Map(),
      palette: { edge: new THREE.LineBasicMaterial() },
    });
    drawSolids(viewer).solid({
      elementId: asElementId("platform"), version: 1, shape: "box", group: "structure",
      center: [3, 0.2, -2], size: [4, 0.2, 4], yaw: 0,
      visualAsset: { format: "glb", uri: "/platform.glb" },
      visualAnchor: { position: [3, 0.2, -2], yaw: 0 },
    }, new THREE.MeshBasicMaterial(), false);
    const rebuild = jest.spyOn(gameWalk["spatialIndex"], "rebuild");
    const land = (eyeY: number) => {
      viewer.teleportCamera(3000, 2000, 1650);
      expect(perspective.position.y).toBeCloseTo(eyeY, 3);
    };
    viewer.setGameWalk(true);
    try {
      land(1.95);
      await Promise.resolve();
      expect(mount).toHaveBeenCalledTimes(1);
      land(1.65);
      viewer.setVisualStyle("wireframe");
      land(1.95);
      viewer.setVisualStyle("hidden_line");
      land(1.95);
      expect(rebuild).toHaveBeenCalledTimes(3);
      viewer.setVisualStyle("shaded");
      land(1.65);
      expect(rebuild).toHaveBeenCalledTimes(4);
    } finally {
      viewer.setGameWalk(false);
      site.dispose();
    }
  });

  it("keeps pending and failed fallbacks walkable and ignores a late mount after replacement", async () => {
    const { viewer, perspective, gameWalk } = viewerRig(makeFloorMesh(20, 20, 0, 0, 0));
    const site = new SiteContextRenderer();
    const deliveries: Array<() => void> = [];
    const mount = (_root: unknown, _id: string, _asset: unknown, _pose: unknown, loaded: () => void) => {
      deliveries.push(loaded);
    };
    Object.assign(viewer, {
      siteContextRenderer: site,
      keptDraws: new KeptDraws(), nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(),
      visualFallbackMeshes: new Map(), visualAssetRoot: new THREE.Group(),
      visualAssetModulePromise: Promise.resolve({}), visualAssetManager: { mount },
      visualStyle: "shaded", materials: new Map(), toneMaterials: new Map(),
      palette: { edge: new THREE.LineBasicMaterial() },
    });
    const id = asElementId("platform");
    const material = new THREE.MeshBasicMaterial();
    const drawn = drawSolids(viewer);
    const draw = (uri: string) => {
      drawn.solid({
        elementId: id, version: 1, shape: "box", group: "structure",
        center: [3, 0.2, -2], size: [4, 0.2, 4], yaw: 0,
        visualAsset: { format: "glb", uri }, visualAnchor: { position: [3, 0.2, -2], yaw: 0 },
      }, material, false);
      // Only the first solid carries the asset. Its sibling must follow the same visibility.
      drawn.solid({
        elementId: id, version: 1, shape: "box", group: "structure",
        center: [7, 0.2, -2], size: [3, 0.2, 4], yaw: 0,
      }, material, false, true);
    };
    const land = (eyeY: number) => {
      for (const x of [3000, 7000]) {
        viewer.teleportCamera(x, 2000, 1650);
        expect(perspective.position.y).toBeCloseTo(eyeY, 3);
      }
    };
    draw("/old.glb");
    const rebuild = jest.spyOn(gameWalk["spatialIndex"], "rebuild");
    viewer.setGameWalk(true);
    try {
      await Promise.resolve();
      land(1.95);
      // Replace the authored solids under the same ID while the old mount is pending.
      drawn.clear();
      viewer["visualFallbackMeshes"].clear();
      gameWalk.invalidateColliders();
      draw("/new.glb");
      await Promise.resolve();
      expect(deliveries).toHaveLength(2);
      deliveries[0]!();
      land(1.95);
      // A failed mount never calls loaded. Style changes alone cannot retire a fallback.
      viewer.setVisualStyle("wireframe");
      viewer.setVisualStyle("shaded");
      land(1.95);
      expect(rebuild).toHaveBeenCalledTimes(2);
      viewer.setVisualStyle("wireframe");
      deliveries[1]!();
      land(1.95);
      viewer.setVisualStyle("shaded");
      land(1.65);
      expect(rebuild).toHaveBeenCalledTimes(3);
      viewer.setVisualStyle("hidden_line");
      land(1.95);
    } finally {
      viewer.setGameWalk(false);
      site.dispose();
      material.dispose();
    }
  });

  it("hides all of a fallback once its asset came, also what of it wasn't drawn yet", async () => {
    const { viewer, controls, perspective } = viewerRig(makeFloorMesh(20, 20, 0, 0, 0));
    void controls.setLookAt(0, 1.65, -2, 1, 1.65, -2, false);
    controls.update(0);
    const site = new SiteContextRenderer();
    const deliveries: Array<() => void> = [];
    Object.assign(viewer, {
      siteContextRenderer: site, waiting: new WaitingDraws(),
      keptDraws: new KeptDraws(), nativeEntries: [], nativeEntriesByElement: new Map(), piecesByElement: new Map(),
      visualFallbackMeshes: new Map(), visualAssetRoot: new THREE.Group(),
      visualAssetModulePromise: Promise.resolve({}),
      visualAssetManager: { mount: (_root: unknown, _id: string, _asset: unknown, _pose: unknown, loaded: () => void) => { deliveries.push(loaded); } },
      visualStyle: "shaded", materials: new Map(), toneMaterials: new Map(),
      palette: { edge: new THREE.LineBasicMaterial() },
    });
    const id = asElementId("platform");
    const material = new THREE.MeshBasicMaterial();
    const root = viewer["nativeRoot"];
    // Enough triangles nearer than the far half that it has to wait.
    const many = 10_001;
    const mesh = { positions: Float32Array.from([0, 0, 0, 0.1, 0, 0, 0, 0.1, 0]), indices: Uint32Array.from({ length: many * 3 }, (_, i) => i % 3) };
    drawSolids(viewer).together([
      { elementId: id, version: 1, shape: "box", group: "structure", center: [3, 0.2, -2], size: [4, 0.2, 4], yaw: 0,
        visualAsset: { format: "glb", uri: "/stage.glb" }, visualAnchor: { position: [3, 0.2, -2], yaw: 0 } },
      { elementId: asElementId("carving"), version: 1, shape: "mesh", group: "structure", center: [2, 0.2, 1], size: [0.1, 0.1, 0.1], yaw: 0, mesh },
      { elementId: id, version: 1, shape: "box", group: "structure", center: [7, 0.2, -2], size: [3, 0.2, 4], yaw: 0 },
    ], material);
    const waits = () => root.children.filter((child) => child instanceof StandIn).length;
    const land = (eyeY: number) => {
      for (const x of [3000, 7000]) {
        viewer.teleportCamera(x, 2000, 1650);
        expect(perspective.position.y).toBeCloseTo(eyeY, 3);
      }
    };
    viewer.setGameWalk(true);
    try {
      await Promise.resolve();
      expect([deliveries.length, waits()]).toEqual([1, 1]);
      deliveries[0]!();
      viewer["waiting"].come(new THREE.Vector3(), () => true);
      expect(waits()).toBe(0);
      land(1.65);
      viewer.setVisualStyle("wireframe");
      land(1.95);
      viewer.setVisualStyle("shaded");
      land(1.65);
    } finally {
      viewer.setGameWalk(false);
      site.dispose();
      material.dispose();
    }
  });

  it("keeps pointer lock and reuses clean colliders across teleports until a real exit", () => {
    const { viewer, gameWalk } = viewerRig(makeFloorMesh(20, 20, 0, 0, 0));
    const rebuild = jest.spyOn(gameWalk["spatialIndex"], "rebuild");
    const exit = jest.fn();
    const originalLock = Object.getOwnPropertyDescriptor(document, "pointerLockElement");
    const originalExit = Object.getOwnPropertyDescriptor(document, "exitPointerLock");
    Object.defineProperty(document, "pointerLockElement", { configurable: true, value: viewer["renderer"].domElement });
    Object.defineProperty(document, "exitPointerLock", { configurable: true, value: exit });
    try {
      viewer.setGameWalk(true);
      expect(gameWalk.isPointerLocked()).toBe(true);
      viewer.teleportCamera(3000, 2000, 1650);
      expect(exit).not.toHaveBeenCalled();
      expect(rebuild).toHaveBeenCalledTimes(1);
      gameWalk.invalidateColliders();
      viewer.teleportCamera(2000, 2000, 1650);
      expect(rebuild).toHaveBeenCalledTimes(2);
      viewer.setGameWalk(false);
      expect(exit).toHaveBeenCalledTimes(1);
    } finally {
      viewer.setGameWalk(false);
      if (originalLock) Object.defineProperty(document, "pointerLockElement", originalLock);
      else Reflect.deleteProperty(document, "pointerLockElement");
      if (originalExit) Object.defineProperty(document, "exitPointerLock", originalExit);
      else Reflect.deleteProperty(document, "exitPointerLock");
    }
  });

  it("keeps walking after a teleport when a menu handles Escape, then exits on the next Escape", () => {
    const { viewer, controls, gameWalk } = viewerRig(makeFloorMesh(20, 20, 0, 0, 0));
    viewer.setGameWalk(true);
    viewer.teleportCamera(3000, 2000, 1650);

    const escape = () =>
      new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true });
    document.addEventListener("keydown", (e) => e.preventDefault(), { once: true });
    document.body.dispatchEvent(escape());
    expect(viewer.gameWalking()).toBe(true);
    expect(gameWalk.isActive()).toBe(true);
    expect(controls.enabled).toBe(false);

    const next = escape();
    document.body.dispatchEvent(next);
    expect(next.defaultPrevented).toBe(true);
    expect(viewer.gameWalking()).toBe(false);
    expect(gameWalk.isActive()).toBe(false);
    expect(controls.enabled).toBe(true);
  });

  it("snaps an in-flight teleportCamera to its destination when walk starts mid-flight", () => {
    // Floor only covers the destination room around scene (3, 0, -2), NOT the mid-flight path from (20, 15, 20)
    const floor = makeFloorMesh(4, 4, 3, 0, -2);
    const { viewer, controls, perspective, gameWalk } = viewerRig(floor);

    // Start teleport from orbit (20, 15, 20) -> kernel (3000, 2000, 1650) = scene (3, 1.65, -2)
    viewer.teleportCamera(3000, 2000, 1650, 0, 0);
    controls.update(1 / 60);

    // Confirm camera is still mid-flight (far from destination)
    expect(perspective.position.distanceTo(new THREE.Vector3(3, 1.65, -2))).toBeGreaterThan(5);

    // Enter walk mode mid-flight: must snap to destination floor instead of dropping from mid-flight
    viewer.setGameWalk(true);
    expect(viewer.gameWalking()).toBe(true);
    expect(perspective.position.x).toBeCloseTo(3, 3);
    expect(perspective.position.y).toBeCloseTo(1.65, 2);
    expect(perspective.position.z).toBeCloseTo(-2, 3);

    for (let i = 0; i < 30; i++) {
      gameWalk.step(1 / 30);
    }
    expect(perspective.position.y).toBeCloseTo(1.65, 2);
    viewer.setGameWalk(false);
  });

  it("lands on the destination floor even with an off-centre orbit pin", () => {
    const { viewer, controls, perspective, gameWalk } = viewerRig(makeFloorMesh(4, 4, 3, 0, -2));
    viewer.setOrbitPoint([10, 0, 0]);
    controls.update(0);
    viewer.teleportCamera(3000, 2000, 1650);
    controls.update(1 / 60);
    viewer.setGameWalk(true);
    for (let i = 0; i < 30; i++) gameWalk.step(1 / 30);
    expect(perspective.position.x).toBeCloseTo(3, 3);
    expect(perspective.position.z).toBeCloseTo(-2, 3);
    expect(perspective.position.y).toBeCloseTo(1.65, 2);
    viewer.setGameWalk(false);
  });

  it("clears the pending teleport when the pinned orbit finishes moving", () => {
    const { viewer, controls, perspective } = viewerRig(makeFloorMesh(4, 4, 3, 0, -2));
    viewer.setOrbitPoint([10, 0, 0]);
    controls.update(0);
    viewer.teleportCamera(3000, 2000, 1650);
    expect(viewer["pendingTeleport"]).not.toBeNull();
    for (let i = 0; i < 300; i++) controls.update(1 / 60);
    expect(viewer["pendingTeleport"]).toBeNull();
    expect(perspective.position.x).toBeCloseTo(3, 3);
    expect(perspective.position.z).toBeCloseTo(-2, 3);
  });

  it("honours a newer walk drop during a teleport", () => {
    const { viewer, controls, perspective } = viewerRig(makeFloorMesh(4, 4, 8, 0, 1));
    viewer.teleportCamera(3000, 2000, 1650);
    controls.update(1 / 60);
    viewer.dropIntoGameWalk({ x: 8, y: 0, z: 1 }, { x: 8, y: 0, z: 0 });
    expect(perspective.position.x).toBeCloseTo(8, 3);
    expect(perspective.position.z).toBeCloseTo(1, 3);
    viewer.setGameWalk(false);
  });

  it("keeps the current eye when manual navigation interrupts a teleport", () => {
    const { viewer, controls, perspective } = viewerRig(makeFloorMesh(4, 4, 3, 0, -2));
    viewer.teleportCamera(3000, 2000, 1650);
    controls.update(1 / 60);
    const eye = perspective.position.clone();
    controls.dispatchEvent({ type: "controlstart" });
    viewer.setGameWalk(true);
    expect(perspective.position.x).toBeCloseTo(eye.x, 3);
    expect(perspective.position.z).toBeCloseTo(eye.z, 3);
    viewer.setGameWalk(false);
  });

  const hall = { l1: { id: "l1", kind: "level", name: "L1", elevationMm: 0 }, hall: { id: "hall", kind: "space", number: "", name: "Hall", levelId: "l1", bounds: { kind: "outline", outline: [{ x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 8000 }, { x: 0, y: 8000 }] } } };

  it("walks straight into the building from a bird's-eye view", () => {
    const { viewer, perspective, gameWalk } = viewerRig(makeFloorMesh(12, 8, 6, 0, -4));
    Object.assign(viewer, { solidsById: new Map(), hiddenElements: new Set(), lastAuthored: { accepted: { elements: hall }, view: { elements: hall } } });
    perspective.position.set(30, 25, 30);
    viewer.enterWalk(0);
    expect(viewer.gameWalking()).toBe(true);
    for (let i = 0; i < 30; i++) gameWalk.step(1 / 30);
    expect(perspective.position.x).toBeGreaterThan(3);
    expect(perspective.position.x).toBeLessThan(9);
    expect(perspective.position.z).toBeCloseTo(-4, 0);
    expect(perspective.position.y).toBeLessThan(2);
    viewer.setGameWalk(false);
  });

  it("enters an L-shaped hall facing a run wide enough for both shoulders", () => {
    const outline = [
      { x: 0, y: 0 }, { x: 12000, y: 0 }, { x: 12000, y: 4000 },
      { x: 2200, y: 4000 }, { x: 2200, y: 24000 }, { x: 0, y: 24000 },
    ];
    const elements = { ...hall, hall: { ...hall.hall, bounds: { kind: "outline", outline } } };
    const { viewer, perspective, gameWalk } = viewerRig(makeFloorMesh(12, 24, 6, 0, -12));
    Object.assign(viewer, { solidsById: new Map(), hiddenElements: new Set(), lastAuthored: { accepted: { elements }, view: { elements } } });
    // The longer sightline clips the inside corner. The clear run ends at x = 12 m.
    const corner = new THREE.Mesh(new THREE.BoxGeometry(9.8, 3, 20));
    corner.position.set(7.1, 1.5, -14);
    const end = new THREE.Mesh(new THREE.BoxGeometry(0.2, 3, 4));
    end.position.set(12.1, 1.5, -2);
    viewer["nativeRoot"].add(corner, end);
    perspective.position.set(30, 25, 30);
    viewer.enterWalk(0);
    try {
      const from = perspective.position.clone();
      gameWalk.holdDirection("forward", true);
      for (let i = 0; i < 30; i++) gameWalk.step(1 / 30);
      expect(perspective.position.x - from.x).toBeGreaterThan(2.9);
      for (let i = 0; i < 90; i++) gameWalk.step(1 / 30);
      expect(perspective.position.x).toBeCloseTo(12 - 0.32, 2);
    } finally {
      viewer.setGameWalk(false);
    }
  });

  it("walks in the part of the model a cropped view shows, not in the building it cuts away", () => {
    const outline = [{ x: 60000, y: 0 }, { x: 80000, y: 0 }, { x: 80000, y: 15000 }, { x: 60000, y: 15000 }];
    const elements = { ...hall, warehouse: { id: "warehouse", kind: "slab", outline, thickness: 100, partition: { level: "L1" } } };
    const { viewer, perspective } = viewerRig(makeFloorMesh(20, 15, 70, 0, -7.5));
    Object.assign(viewer, { solidsById: new Map([["warehouse", {}]]), hiddenElements: new Set(), lastAuthored: { accepted: { elements }, view: { elements } } });
    viewer["renderer"].clippingPlanes = cropBoxScenePlanes({ center: { x: 70000, y: 7500, z: 2200 }, halfSize: { x: 10200, y: 7700, z: 2500 }, rotationDeg: 0 }, 3);
    // As high as an eye over the floor's level, but beside the floor.
    perspective.position.set(59, 1.7, 1);
    expect(viewer.isCameraAerial()).toBe(true);
    viewer.enterWalk(0);
    expect(perspective.position.x).toBeCloseTo(70, 0);
    expect(perspective.position.z).toBeCloseTo(-7.5, 0);
    expect(viewer.isCameraAerial()).toBe(false);
    viewer.setGameWalk(false);
  });

  it("starts where you already stand, on an upper floor too", () => {
    const { viewer, perspective } = viewerRig(makeFloorMesh(12, 8, 6, 0, -4));
    const upper = makeFloorMesh(12, 8, 6, 8, -4);
    viewer["nativeRoot"].add(upper);
    Object.assign(viewer, { solidsById: new Map(), hiddenElements: new Set(), lastAuthored: { accepted: { elements: hall }, view: { elements: hall } } });
    perspective.position.set(2, 9.7, -2);
    viewer.enterWalk();
    expect(perspective.position.x).toBeCloseTo(2, 3);
    expect(perspective.position.y).toBeGreaterThan(9);
    viewer.setGameWalk(false);
  });
});

it("keeps operated doors and scripted movers independent without rebuilding the static index", () => {
  const walk = new GameWalkController();
  const door = makeFloorMesh(1, 1, 0, 0, 0);
  const part = makeFloorMesh(1, 1, 0, 0, 0);
  const initial = walk.colliderBuild();
  walk.setMovers([part]);
  walk.setDoorMovers([door]);
  expect(walk.collidersNear(0, 0, 1)).toEqual([part, door]);
  walk.setMovers([]);
  expect(walk.collidersNear(0, 0, 1)).toEqual([door]);
  walk.setMovers([part]);
  walk.setDoorMovers([]);
  expect(walk.collidersNear(0, 0, 1)).toEqual([part]);
  expect(walk.colliderBuild()).toBe(initial);
});

it("keeps operated doors and scripted movers independent without rebuilding the static index", () => {
  const walk = new GameWalkController();
  const door = makeFloorMesh(1, 1, 0, 0, 0);
  const part = makeFloorMesh(1, 1, 0, 0, 0);
  const initial = walk.colliderBuild();
  walk.setMovers([part]);
  walk.setDoorMovers([door]);
  expect(walk.collidersNear(0, 0, 1)).toEqual([part, door]);
  walk.setMovers([]);
  expect(walk.collidersNear(0, 0, 1)).toEqual([door]);
  walk.setMovers([part]);
  walk.setDoorMovers([]);
  expect(walk.collidersNear(0, 0, 1)).toEqual([part]);
  expect(walk.colliderBuild()).toBe(initial);
});

it("does not apply the orbit offset again on each return from Walk", () => {
  const { viewer, controls, perspective } = viewerRig(makeFloorMesh(20, 20, 0, 0, 0));
  void controls.setFocalOffset(0.5, 1.56, -0.03, false);
  controls.update(0);
  viewer.dropIntoGameWalk({ x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: -1 });
  const eye = perspective.position.clone();
  for (let i = 0; i < 5; i++) {
    viewer.setGameWalk(false);
    controls.update(0.1);
    expect(perspective.position.distanceTo(eye)).toBeLessThan(1e-5);
    viewer.setGameWalk(true);
    expect(perspective.position.distanceTo(eye)).toBeLessThan(1e-5);
  }
  viewer.setGameWalk(false);
});
