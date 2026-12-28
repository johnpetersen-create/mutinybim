import * as T from "three";
import { GameWalkController, WalkTogether, WalkRedraw } from "@permitzip/bim-viewer-3d/game-runtime";
import { scene, cam, ren, soft, shell, out, ceiling, services } from "./studio.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { pavilion, setBanner } from "./lounge.js";
import { goToPeer } from "./rendezvous.js";
import { BUILTIN_VIEW_M, MAX_PROJECT_DIAGONAL_M, stageReach } from "../pose.ts";

export { setBanner };
export function updateBanner(banner) {
  setBanner(banner);
  dirty = true;
}

let building = null,
  projectDiagonalM = 0;
export function clearBuilding() {
  if (!building) return;
  building.removeFromParent();
  building.traverse((obj) => {
    if (obj.isMesh) {
      obj.geometry.dispose();
      for (const material of [obj.material].flat()) material.dispose();
    }
  });
  building = null;
  projectDiagonalM = 0;
}
export async function prepareBuilding(data) {
  // The loader must never fetch a secondary asset, even if its extension
  // handling changes in a future version.
  const manager = new T.LoadingManager();
  manager.setURLModifier(() => {
    throw new Error("External resources are disabled for shared buildings.");
  });
  const { scene: root } = await new GLTFLoader(manager).parseAsync(data, "");
  // Derive bounds from the actual geometry rather than trusting accessor hints.
  root.traverse((obj) => {
    if (!obj.isMesh) return;
    obj.geometry.computeBoundingBox();
    obj.geometry.computeBoundingSphere();
  });
  const bounds = new T.Box3().setFromObject(root),
    size = bounds.getSize(new T.Vector3()),
    mid = bounds.getCenter(new T.Vector3());
  const diagonalM = size.length();
  if (!Number.isFinite(diagonalM) || !diagonalM || bounds.isEmpty() || diagonalM > MAX_PROJECT_DIAGONAL_M)
    throw Error("Choose a smaller building exported in metres.");
  root.position.set(-mid.x, -bounds.min.y, -bounds.max.z);
  root.updateMatrixWorld(true);
  return { root, diagonalM };
}
export function installBuilding({ root, diagonalM }) {
  clearBuilding();
  projectDiagonalM = diagonalM;
  building = root;
  scene.add(root);
}
const lobby = pavilion();
scene.add(lobby);
const canvas = ren.domElement;
const redraw = ren.getContext().getContextAttributes()?.preserveDrawingBuffer && new WalkRedraw();
canvas.addEventListener("webglcontextrestored", () => {
  ren.shadowMap.needsUpdate = true;
  dirty = true;
});
const walk = new GameWalkController({ cursorMode: "visible" });
let stage = "lobby",
  roster,
  dirty = true,
  slot = 0,
  started = false,
  prior = 0;
const lobbySky = new T.Color(0xc2e6ff);
const studioSky = scene.background;
const floor = new T.Group();
const border = (x, y, z, w, h, d) => {
  const bar = new T.Mesh(new T.BoxGeometry(w, h, d), new T.MeshBasicMaterial({ side: T.DoubleSide }));
  bar.position.set(x, y, z);
  floor.add(bar);
};
border(0, -0.12, 0, 16, 0.235, 14);
for (const side of [-1, 1]) {
  border(7.95 * side, 3, 0, 0.16, 6, 14);
  border(0, 3, 6.94 * side, 16, 6, 0.12);
  border(5 * side, 0.56, 0.54, 1.55, 1.12, 5);
  for (const z of [-0.66, 1.76]) border(3.19 * side, 0.26, z, 1.1, 0.52, 1.1);
  for (const z of [-4.1, 4.4]) border(5.06 * side, 0.7, z, 1.1, 1.4, 1.1);
  for (const z of [-5.6, 0, 5.6]) border(6 * side, 2.5, z, 0.28, 5, 0.28);
}
border(0, 0.5, -3.6, 4.3, 1, 1.7);
border(0, 2.4, -5.4, 9, 4.8, 0.38);
border(0, 5.14, 0, 16, 0.28, 14);
floor.updateMatrixWorld();
function resize() {
  const { clientWidth: w, clientHeight: h } = canvas;
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  ren.setPixelRatio(soft ? Math.min(0.85, 900 / w) : Math.min(devicePixelRatio, 1.6));
  ren.setSize(w, h, false);
  dirty = true;
}
new ResizeObserver(resize).observe(canvas);
resize();
function show(place) {
  stage = place;
  const here = place === "lobby";
  for (const root of [shell, ceiling, services, out]) root.visible = place === "studio";
  if (building) building.visible = place === "project";
  cam.far = place === "project" ? MAX_PROJECT_DIAGONAL_M + 500 : BUILTIN_VIEW_M;
  lobby.visible = here;
  scene.background = here ? lobbySky : studioSky;
  scene.fog.density = here ? 0.023 : place === "project" ? 0.001 : 0.017;
  ren.shadowMap.needsUpdate = true;
  scene.updateMatrixWorld(true);
  dirty = true;
}
show("lobby");
cam.position.set(-2.3, 1.85, 4.85);
cam.lookAt(-1.6, 1.54, -2.6);
function spawn() {
  const x = [0, -0.65, 1.48, -2.45, 2.45, -1.72, 1.69, 0][slot];
  const z = [4.48, -0.45, 2.45, 1, 1, -0.81, -0.81, -1.72][slot];
  if (stage === "lobby") {
    cam.position.set(x, 1.65, z);
    cam.lookAt(0, 1.6, slot === 0 ? -2.5 : slot === 1 ? 4.48 : 0.88);
  } else if (stage === "project") {
    cam.position.set(x, 1.65, 4 + (z + 2) * 0.5);
    cam.lookAt(0, 1.7, -3);
  } else {
    cam.position.set(x * 0.72, 1.65, 8.45 - (4.48 - z) * 0.49);
    cam.lookAt(0, 1.56, 0);
  }
  cam.fov = 68;
  cam.updateProjectionMatrix();
  dirty = true;
}
export function enter(place, slotNo, events) {
  started = true;
  slot = slotNo;
  show(place);
  spawn();
  roster?.dispose();
  roster = new WalkTogether(
    scene,
    (p) => {
      if (p) events.onPose(p);
    },
    () => {},
  );
  const activeRoster = roster;
  const reach = stageReach(place, projectDiagonalM);
  roster.group.visible = true;
  walk.invalidateColliders();
  const resume = () => {
    walk.start(
      cam,
      canvas,
      () => (stage === "lobby" ? [floor] : stage === "project" ? [building] : [shell, ceiling]),
      events.pause,
      undefined,
      (degrees) => {
        cam.fov = T.MathUtils.clamp(degrees, 18, 105);
        cam.updateProjectionMatrix();
        dirty = true;
      },
      events.flight,
    );
    canvas.focus({ preventScroll: true });
  };
  if (walk.isActive()) walk.resetFromCamera();
  else resume();
  return {
    resume,
    reach,
    pose: () => walk.pose(),
    goTo(pose) {
      if (roster !== activeRoster || !goToPeer(walk, cam, pose, reach)) return false;
      dirty = true;
      canvas.focus({ preventScroll: true });
      return true;
    },
    receive: (id, other) => roster.receive(id, other),
    reset() {
      spawn();
      walk.setSpeedScale(1);
      if (!walk.isActive()) resume();
      else walk.resetFromCamera();
      canvas.focus();
    },
    hold: (direction, on) => walk.holdDirection(direction, on),
    stop() {
      walk.stop();
      roster.dispose();
      roster = null;
      started = false;
    },
  };
}
function animate(now) {
  requestAnimationFrame(animate);
  if (document.hidden) return;
  const dt = Math.min(0.1, (now - prior) / 1000);
  prior = now;
  const changed = started && walk.step(dt);
  const peersChanged = roster?.step(walk, cam, dt, now);
  if (changed || peersChanged || dirty) {
    if (redraw && roster) redraw.render(ren, scene, cam, roster.group, !dirty && !changed);
    else ren.render(scene, cam);
    dirty = false;
  }
}
requestAnimationFrame(animate);
