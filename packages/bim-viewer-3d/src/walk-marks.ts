import * as THREE from "three";
import { WALK_MARK_LABEL_CHARS, WALK_MARK_SECONDS, type WalkMark } from "@permitzip/bim-kernel";
import { kernelToScene } from "./coords";
import { nameTag } from "./walk-together";

/** Shares of the view's height, so a mark reads the same at any distance. */
const SPOT = 0.045;
const TAG = 0.05;
const ARROW = 0.05;
/** Pointers sit on a ring around the middle of the view, clear of the panels along its edges. */
const RING = 0.22;
/** A mark closer to the border than this is as good as off screen. */
const SEEN = 0.94;
/** Where the pointer is drawn, metres in front of the eye. */
const HUD_M = 1;
const FADE_SECONDS = 0.5;
/** Rules may place several. Past this the oldest goes. */
export const MAX_WALK_MARKS = 24;

interface Pin {
  readonly expiresAtMs: number;
  readonly at: THREE.Vector3;
  readonly root: THREE.Group;
  readonly spot: THREE.Sprite;
  readonly arrow: THREE.Sprite;
  readonly tag: { readonly sprite: THREE.Sprite; readonly aspect: number } | null;
}

/**
 * Marks people and rules place in a walk (`WalkMark`). Each shows through
 * walls at one size, with its label, and has a pointer to it near the middle
 * of the view while it is out of sight. Nothing can be picked or bumped into.
 */
export class WalkMarks {
  readonly group = new THREE.Group();
  private readonly pins = new Map<string, Pin>();
  private readonly seen = new THREE.Vector3();

  constructor(private readonly now: () => number = () => performance.now()) {
    this.group.name = "Walk marks";
    this.group.visible = false;
  }

  /** `key` is whose mark it is: a new one takes the place of their last. Returns a way to take it down early. */
  place(key: string, mark: WalkMark, color: THREE.Color): () => void {
    this.remove(key);
    const oldest = this.pins.keys().next().value;
    if (oldest !== undefined && this.pins.size >= MAX_WALK_MARKS) this.remove(oldest);
    const label = mark.label.trim().slice(0, WALK_MARK_LABEL_CHARS);
    const pin: Pin = {
      expiresAtMs: this.now() + (mark.seconds ?? WALK_MARK_SECONDS) * 1000,
      at: new THREE.Vector3(...kernelToScene(mark.at.x, mark.at.y, mark.at.z)),
      root: new THREE.Group(),
      spot: badge(color, drawSpot),
      arrow: badge(color, drawArrow),
      tag: label ? nameTag(label, color) : null,
    };
    pin.root.add(pin.spot, pin.arrow);
    if (pin.tag) pin.root.add(pin.tag.sprite);
    pin.root.traverse((o) => {
      if (!(o instanceof THREE.Sprite)) return;
      o.raycast = () => {};
      o.renderOrder = 1000;
      o.material.depthTest = false;
      o.material.transparent = true;
      o.material.fog = false;
    });
    this.pins.set(key, pin);
    this.group.add(pin.root);
    return () => { if (this.pins.get(key) === pin) this.remove(key); };
  }

  /** Advance one frame. True when something drawn changed. */
  step(camera: THREE.PerspectiveCamera): boolean {
    if (this.pins.size === 0) return false;
    // Walk motion caps long frames and pauses in a hidden tab. A shared mark still expires while away.
    const now = this.now();
    camera.updateMatrixWorld();
    const [sx = 1] = camera.projectionMatrix.elements;
    const sy = camera.projectionMatrix.elements[5] ?? 1;
    for (const [key, pin] of this.pins) {
      const left = (pin.expiresAtMs - now) / 1000;
      if (left <= 0) {
        this.remove(key);
        continue;
      }
      const opacity = Math.min(1, left / FADE_SECONDS);
      for (const sprite of [pin.spot, pin.arrow, pin.tag?.sprite]) if (sprite) sprite.material.opacity = opacity;
      // In the eye's own axes: right, up, and back.
      const p = this.seen.copy(pin.at).applyMatrix4(camera.matrixWorldInverse);
      const depth = -p.z;
      const inView = depth > camera.near && Math.abs(p.x * sx) <= depth * SEEN && Math.abs(p.y * sy) <= depth * SEEN;
      pin.spot.visible = inView;
      pin.arrow.visible = !inView;
      const eye = inView ? p : this.around(p, HUD_M / sy * 2 * RING);
      const tall = 2 * -eye.z / sy;
      pin.spot.scale.setScalar(tall * SPOT);
      pin.spot.position.copy(pin.at);
      pin.arrow.scale.setScalar(tall * ARROW);
      pin.arrow.material.rotation = Math.atan2(eye.y, eye.x) - Math.PI / 2;
      pin.arrow.position.copy(eye).applyMatrix4(camera.matrixWorld);
      if (!pin.tag) continue;
      pin.tag.sprite.scale.set(tall * TAG * pin.tag.aspect, tall * TAG, 1);
      eye.y += tall * (ARROW + TAG) * 0.65;
      pin.tag.sprite.position.copy(eye).applyMatrix4(camera.matrixWorld);
    }
    return true;
  }

  /** The place on the ring, in the eye's axes, that points to `p`. */
  private around(p: THREE.Vector3, radius: number): THREE.Vector3 {
    const length = Math.hypot(p.x, p.y);
    // Straight behind the eye has no side of its own.
    return length < 1e-6 ? p.set(0, -radius, -HUD_M) : p.set(p.x / length * radius, p.y / length * radius, -HUD_M);
  }

  private remove(key: string): void {
    const pin = this.pins.get(key);
    if (!pin) return;
    this.pins.delete(key);
    pin.root.removeFromParent();
    for (const sprite of [pin.spot, pin.arrow, pin.tag?.sprite]) {
      sprite?.material.map?.dispose();
      sprite?.material.dispose();
    }
  }

  clear(): void {
    for (const key of [...this.pins.keys()]) this.remove(key);
  }
}

const BADGE_PX = 96;

function badge(color: THREE.Color, draw: (ctx: CanvasRenderingContext2D) => void): THREE.Sprite {
  const ctx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!ctx) return new THREE.Sprite(new THREE.SpriteMaterial({ color, depthWrite: false, toneMapped: false, fog: false }));
  ctx.canvas.width = ctx.canvas.height = BADGE_PX;
  ctx.fillStyle = color.getStyle();
  ctx.lineJoin = "round";
  draw(ctx);
  // A white edge on a dark one reads on any wall.
  for (const [style, width] of [["rgba(13,23,37,0.92)", 16], ["white", 8]] as const) {
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.stroke();
  }
  ctx.fill();
  const map = new THREE.CanvasTexture(ctx.canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  return new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false, fog: false }));
}

function drawSpot(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.arc(BADGE_PX / 2, BADGE_PX / 2, BADGE_PX * 0.3, 0, 2 * Math.PI);
}

/** Points up; the sprite turns it. */
function drawArrow(ctx: CanvasRenderingContext2D): void {
  ctx.beginPath();
  ctx.moveTo(BADGE_PX / 2, BADGE_PX * 0.14);
  ctx.lineTo(BADGE_PX * 0.84, BADGE_PX * 0.82);
  ctx.lineTo(BADGE_PX / 2, BADGE_PX * 0.64);
  ctx.lineTo(BADGE_PX * 0.16, BADGE_PX * 0.82);
  ctx.closePath();
}
