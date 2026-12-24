import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { GameWalkController, DEFAULT_GAME_WALK_CONFIG } from "./game-walk";
import { isMesh } from "./scene-objects";
import { WalkTogether, type Walker } from "./walk-together";

type Start = { eye: [number, number, number]; target: [number, number, number]; fov: number };
type Options = {
  start: Start | null;
  onExit: () => void;
  onFlight: (flying: boolean) => void;
  onCount: (others: number) => void;
};

// Prefer an authored view. Otherwise approach the building from just outside
// a broad face, looking towards its centre, without spawning in a wall.
function place(camera: THREE.PerspectiveCamera, model: THREE.Group, start: Start | null) {
  camera.fov = start?.fov ?? 68;
  if (start) {
    camera.position.set(...start.eye);
    camera.lookAt(...start.target);
  } else {
    const bounds = new THREE.Box3().setFromObject(model);
    const centre = bounds.getCenter(new THREE.Vector3());
    const size = bounds.getSize(new THREE.Vector3());
    const height = bounds.min.y + DEFAULT_GAME_WALK_CONFIG.eyeHeightM;
    const distance = THREE.MathUtils.clamp(Math.max(size.x, size.z) / 5, 2, 8);
    camera.position.set(centre.x, height, bounds.max.z + distance);
    camera.lookAt(centre.x, height, centre.z);
  }
  camera.updateProjectionMatrix();
}

/** Read-only presentation of an exported scene. All movement and avatars belong to the normal Walk runtime. */
export async function mountWalkScene(canvas: HTMLCanvasElement, bytes: ArrayBuffer, options: Options) {
  const { scene: model } = await new GLTFLoader().parseAsync(bytes, "");
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xdde9f2);
  const sun = new THREE.DirectionalLight(0xfff2da, 1.7);
  sun.position.set(4, 8, 3);
  scene.add(model, sun, new THREE.HemisphereLight(0xffffff, 0xd6cabc, 2.1));
  model.updateMatrixWorld(true);
  const camera = new THREE.PerspectiveCamera(68, 1, .035, 3000);
  const walk = new GameWalkController({ cursorMode: "visible" });
  let disposed = false;
  let dirty = true;
  const together = new WalkTogether(scene, () => {}, options.onCount);
  together.group.visible = true;
  const resize = () => {
    const { clientWidth: width, clientHeight: height } = canvas;
    if (!width || !height) return;
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    renderer.setSize(width, height, false);
    dirty = true;
  };
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  resize();
  function resume() {
    if (walk.isActive() || disposed) return;
    walk.start(camera, canvas, () => [model], () => { if (!disposed) options.onExit(); }, undefined, degrees => {
      camera.fov = THREE.MathUtils.clamp(degrees, 15, 110);
      camera.updateProjectionMatrix();
      dirty = true;
    }, options.onFlight);
    canvas.focus({ preventScroll: true });
  }
  function reset() {
    place(camera, model, options.start);
    walk.setSpeedScale(1);
    if (walk.isActive()) walk.resetFromCamera();
    else resume();
    dirty = true;
  }
  reset();
  let last = performance.now();
  renderer.setAnimationLoop(now => {
    const dt = Math.min(.1, (now - last) / 1000);
    last = now;
    const changed = walk.step(dt);
    const moving = together.step(walk, camera, dt, now);
    if (changed || moving || dirty) renderer.render(scene, camera);
    dirty = false;
  });
  return {
    reset, resume, walk,
    receive(peers: Walker[]) {
      for (const peer of peers) together.receive(peer.id, peer);
    },
    dispose() {
      disposed = true;
      observer.disconnect();
      renderer.setAnimationLoop(null);
      walk.dispose();
      together.dispose();
      model.traverse(object => {
        if (!isMesh(object)) return;
        object.geometry.dispose();
        for (const material of [object.material].flat()) material.dispose();
      });
      renderer.dispose();
    },
  };
}
