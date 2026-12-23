import * as THREE from "three";

const WIDTH = 800;
const HEIGHT = 336;
const BUTTON_OFFSET = 274;

/** One cached LCD face. The readout belongs to Walk, never to a building control. */
function drawFace(ctx: CanvasRenderingContext2D, mark: string, degreesF: number) {
  const panel = (x: number, y: number, w: number, h: number, radius: number, fill: string | CanvasGradient) => {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, radius);
    ctx.fillStyle = fill;
    ctx.fill();
  };
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  const shell = ctx.createLinearGradient(0, 0, 0, HEIGHT);
  shell.addColorStop(0, "#f4fbff");
  shell.addColorStop(1, "#aac3cc");
  panel(0, 0, WIDTH, HEIGHT, 60, "#132536");
  panel(6, 6, WIDTH - 12, HEIGHT - 22, 55, shell);
  panel(226, 24, 348, 280, 34, "#6e8893");
  panel(231, 29, 338, 270, 30, "#102f37");

  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#b7e4e6";
  ctx.font = "600 32px system-ui, sans-serif";
  ctx.fillText(mark.trim() || "Thermostat", WIDTH / 2, 72, 298);
  ctx.fillStyle = "#edffc9";
  ctx.font = "700 112px system-ui, sans-serif";
  ctx.fillText(`${degreesF}°F`, WIDTH / 2, 161, 312);
  ctx.fillStyle = "#85d6d4";
  ctx.font = "700 27px system-ui, sans-serif";
  ctx.fillText("WALK ONLY", WIDTH / 2, 256);

  for (const sign of [-1, 1]) {
    const x = WIDTH / 2 + sign * BUTTON_OFFSET;
    panel(x - 83, 90, 166, 170, 52, "#698893");
    panel(x - 83, 82, 166, 166, 52, "#1b3447");
    panel(x - 78, 87, 156, 151, 47, sign > 0 ? "#daf652" : "#26485b");
    const ink = sign > 0 ? "#182e39" : "#f0fafb";
    panel(x - 44, 158, 88, 18, 9, ink);
    if (sign > 0) panel(x - 9, 123, 18, 88, 9, ink);
  }
}

/** A non-pickable billboard in front of the targeted device, shown only during interactive renders. */
export class WalkThermostat {
  readonly group = new THREE.Group();
  private readonly material = new THREE.MeshBasicMaterial({ transparent: true, toneMapped: false, depthWrite: false });
  private readonly plane = new THREE.PlaneGeometry(1, HEIGHT / WIDTH);
  private readonly offset = new THREE.Vector3();
  private context?: CanvasRenderingContext2D | null;
  private lastMark?: string;
  private lastDegrees?: number;

  constructor(scene: THREE.Scene) {
    this.group.name = "Walk thermostat";
    this.group.visible = false;
    this.group.userData.nonPickable = true;
    const face = new THREE.Mesh(this.plane, this.material);
    face.raycast = () => {};
    this.group.add(face);
    scene.add(this.group);
  }

  show(camera: THREE.PerspectiveCamera, target: THREE.Vector3, mark: string, degreesF: number) {
    if (this.context === undefined && typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      this.context = canvas.getContext("2d");
      if (this.context) {
        const map = new THREE.CanvasTexture(canvas);
        map.colorSpace = THREE.SRGBColorSpace;
        this.material.map = map;
        this.material.needsUpdate = true;
      }
    }
    if (this.context && this.material.map && (mark !== this.lastMark || degreesF !== this.lastDegrees)) {
      drawFace(this.context, mark, degreesF);
      this.material.map.needsUpdate = true;
      this.lastMark = mark;
      this.lastDegrees = degreesF;
    }
    const distance = this.offset.subVectors(camera.position, target).length();
    this.group.position.copy(target).addScaledVector(this.offset, Math.min(.25, .12 / Math.max(.01, distance)));
    this.group.quaternion.copy(camera.quaternion);
    // Keep the buttons readable on a laptop at arm's length and across the range of lens angles.
    const forward = this.offset.set(0, 0, -1).applyQuaternion(camera.quaternion);
    const depth = this.group.position.dot(forward) - camera.position.dot(forward);
    this.group.visible = depth > camera.near && this.context !== null;
    if (!this.group.visible) return;
    const span = 2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2);
    this.group.scale.setScalar(Math.min(.65, span * Math.min(.43, camera.aspect * .68)));
  }

  /** World-space centre of the drawn key, for the reaching hand. */
  button(delta: number): THREE.Vector3 {
    return this.group.localToWorld(new THREE.Vector3((delta < 0 ? -1 : 1) * BUTTON_OFFSET / WIDTH, 0, 0));
  }

  aim(camera: THREE.PerspectiveCamera): number {
    // Both keys share a depth and height. Their midpoint is the panel centre.
    const right = this.offset.set(1, 0, 0).applyQuaternion(camera.quaternion);
    return this.group.position.dot(right) > camera.position.dot(right) ? -1 : 1;
  }

  hide() {
    this.group.visible = false;
  }

  dispose() {
    this.group.removeFromParent();
    this.plane.dispose();
    this.material.map?.dispose();
    this.material.dispose();
  }
}
