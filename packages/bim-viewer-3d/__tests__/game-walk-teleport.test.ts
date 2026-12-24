/**
 * @jest-environment jsdom
 */
import * as THREE from "three";
import { asElementId } from "@permitzip/bim-kernel";
import { DEFAULT_ATMOSPHERE_STATE } from "../src/atmosphere-controller";
import { GameWalkController } from "../src/game-walk";
import { SiteContextRenderer } from "../src/site-context";
import { ModelViewer3D } from "../src/viewer";
import { WalkMotion } from "../src/walk";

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
  const walkPlay = { stop: jest.fn() };
  const fragments = { update: jest.fn(async () => {}) };
  Object.assign(viewer, {
    mode: "3d",
    projection: "perspective",
    paused: false,
    disposed: false,
    perspective,
    orthoView: ortho,
    container: canvas,
    renderer: { domElement: canvas },
    pointerClaims: new Set(),
    passThroughListeners: new Set(),
    cameraListeners: new Set(),
    cameraSettledListeners: new Set(),
    zoomFloor: 1,
    walk: new WalkMotion(),
    walkOn: false,
    walkListeners: new Set(),
    gameWalk: new GameWalkController(),
    walkPlay,
    gameWalkOn: false,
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
      nativeEntries: [], nativeEntriesByElement: new Map(),
      visualFallbackMeshes: new Map(), visualAssetRoot: new THREE.Group(),
      visualAssetModulePromise: Promise.resolve({}), visualAssetManager: { mount },
      visualStyle: "shaded", materials: new Map(), toneMaterials: new Map(),
      palette: { edge: new THREE.LineBasicMaterial() },
    });
    viewer["drawSolid"]({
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
      nativeEntries: [], nativeEntriesByElement: new Map(),
      visualFallbackMeshes: new Map(), visualAssetRoot: new THREE.Group(),
      visualAssetModulePromise: Promise.resolve({}), visualAssetManager: { mount },
      visualStyle: "shaded", materials: new Map(), toneMaterials: new Map(),
      palette: { edge: new THREE.LineBasicMaterial() },
    });
    const id = asElementId("platform");
    const material = new THREE.MeshBasicMaterial();
    const draw = (uri: string) => {
      viewer["drawSolid"]({
        elementId: id, version: 1, shape: "box", group: "structure",
        center: [3, 0.2, -2], size: [4, 0.2, 4], yaw: 0,
        visualAsset: { format: "glb", uri }, visualAnchor: { position: [3, 0.2, -2], yaw: 0 },
      }, material, false);
      // Only the first solid carries the asset. Its sibling must follow the same visibility.
      viewer["drawSolid"]({
        elementId: id, version: 1, shape: "box", group: "structure",
        center: [7, 0.2, -2], size: [3, 0.2, 4], yaw: 0,
      }, material, false);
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
      for (const { object } of viewer["nativeEntries"]) viewer["nativeRoot"].remove(object);
      viewer["nativeEntries"] = [];
      viewer["nativeEntriesByElement"].clear();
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
});
