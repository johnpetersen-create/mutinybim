import * as THREE from "three";
import type { PartGrip } from "@permitzip/bim-kernel";
import { CONTACT_SECONDS } from "./walk-hands";
import type { HandHold } from "./walk-grip";
import { handGrip } from "./walk-hold";

const WIDTH = 800;
const HEIGHT = 336;
const BUTTON_OFFSET = 274;

/** One cached LCD face. The readout belongs to Walk, never to a building control. */
function drawFace(ctx: CanvasRenderingContext2D, mark: string, degreesF: number, pressed: number) {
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
    // A key under a finger sits lower in its well, and darker.
    const down = sign === pressed ? 7 : 0;
    panel(x - 78 + down / 2, 87 + down, 156 - down, 151 - down / 2, 47, sign > 0 ? (down ? "#b4cf33" : "#daf652") : down ? "#1c3849" : "#26485b");
    const ink = sign > 0 ? "#182e39" : "#f0fafb";
    panel(x - 44, 158 + down, 88, 18, 9, ink);
    if (sign > 0) panel(x - 9, 123 + down, 18, 88, 9, ink);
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
  private lastPressed = 0;
  /** Which key a finger is on: -1, 1 or 0 for neither, and how long until it goes down and comes up. */
  private finger = 0;
  private downIn = 0;
  private upIn = 0;

  constructor(scene: THREE.Scene) {
    this.group.name = "Walk thermostat";
    this.group.visible = false;
    this.group.userData.nonPickable = true;
    const face = new THREE.Mesh(this.plane, this.material);
    face.raycast = () => {};
    this.group.add(face);
    scene.add(this.group);
  }

  /** Stand it in front of the walker. True when its face was drawn again. */
  show(camera: THREE.PerspectiveCamera, target: THREE.Vector3, mark: string, degreesF: number): boolean {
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
    const stale = mark !== this.lastMark || degreesF !== this.lastDegrees || this.pressed() !== this.lastPressed;
    let redrawn = false;
    if (this.context && this.material.map && stale) {
      redrawn = true;
      this.lastPressed = this.pressed();
      drawFace(this.context, mark, degreesF, this.lastPressed);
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
    if (!this.group.visible) return redrawn;
    const span = 2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2);
    this.group.scale.setScalar(Math.min(.65, span * Math.min(.43, camera.aspect * .68)));
    return redrawn;
  }

  /** Press a key: where the finger goes, and the key goes down under it. */
  press(delta: number, seconds: number): HandHold {
    this.finger = delta < 0 ? -1 : 1;
    this.downIn = CONTACT_SECONDS;
    this.upIn = seconds;
    // The panel is a metre wide in its own frame and faces along Z.
    const grip = { kind: "press", at: [this.finger * BUTTON_OFFSET / WIDTH, 0, 0], out: [0, 0, 1], along: [1, 0, 0], free: [this.finger, 0, 0] } satisfies PartGrip;
    return { grip: handGrip(grip, new THREE.Matrix4()), frame: this.group, seconds };
  }

  private pressed(): number {
    return this.downIn <= 0 && this.upIn > 0 ? this.finger : 0;
  }

  step(seconds: number) {
    this.downIn -= seconds;
    this.upIn -= seconds;
  }

  /** World-space spot just over the panel, for the ring that marks it. */
  key(): THREE.Vector3 {
    return this.group.localToWorld(new THREE.Vector3(0, HEIGHT / WIDTH / 2 + .07, 0));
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
