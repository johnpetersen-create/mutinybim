import * as THREE from "three";
import { isTyping } from "./walk-keys";
import { onWalkFocusLost } from "./walk";
import type { WallProposal, WallTouch } from "./walk-wrist";

/** What + and − add to a wall or take off it (mm). */
export const WALL_STEP_MM = 10;
/** A wall grows both ways from its line. Pulled, each face goes in whole millimeters, so the wall goes in twos. */
const PULL_STEP_MM = 2;
/** What a pixel of the pointer's travel adds to the wall (mm): little enough to stop on any size by hand. */
const MM_PER_PIXEL = 0.5;
/** A click or a look round can move the pointer a little. The pull starts this far on, and counts from there. */
const START_PX = 10;
/** A ghost is drawn no thinner or thicker than this (mm). What the wall may be is the page's to say. */
const THINNEST_MM = 0.1;
const THICKEST_MM = 10_000;
/** Someone who walks this far off lets go (m). */
const LET_GO_M = 1;

/** What a change to a wall asks of the page. The walk works out a size and edits nothing: whoever may edit the model lends it this. */
export interface WallEditor {
  /** Why this wall can't be this thick, in words, asked at each new size of a pull. Null when it can. */
  refuses(wallId: string, thicknessMm: number): string | null;
  /** They are pulling a wall. `problem`: why the size it is at won't do. */
  pulling(problem: string | null): void;
  /** They stopped pulling and want nothing changed. `why`: when that needs saying. */
  dropped(why: string | null): void;
  /** They settled on this size from the last size they saw. Make it one edit only if the wall is still that size. Call `done` once the wall shows it or it is refused: the ghost stays up until then. */
  edit(wallId: string, thicknessMm: number, done: () => void, fromMm: number): void;
}

export interface WallPullHost {
  readonly canvas: HTMLElement;
  readonly camera: THREE.PerspectiveCamera;
  /** The wall under their finger. Null in a game, on a ride and wherever something else wants the hands. */
  touched(): WallTouch | null;
  /** Show a size being tried, or stop. */
  propose(proposal: WallProposal | null): void;
  /** Give the pointer's travel to the hand in place of the head, or back. */
  grab(hand: ((right: number, down: number) => void) | null): void;
}

interface Pull {
  readonly wallId: string;
  readonly fromMm: number;
  readonly eye: THREE.Vector3;
  /** The pointer was locked when it began. */
  readonly locked: boolean;
  /** The pointer has gone far enough to mean it. Until then nothing is shown, said or asked for. */
  begun: boolean;
  /** How far the pointer has gone the way the wall's face looks since then, in pixels. */
  gone: number;
  sizeMm: number;
}

const right = new THREE.Vector3();

/** How far this travel of the pointer goes the way the face looks. Down the screen is toward them, right is to their right. */
function outward(camera: THREE.Camera, { x, y }: WallTouch["out"], across: number, down: number): number {
  right.set(1, 0, 0).applyQuaternion(camera.quaternion);
  // The plan's y is the scene's -z.
  return across * (right.x * x - right.z * y) + down * (-right.z * x - right.x * y);
}

/**
 * Changes the wall under a walker's finger: + and − by one step, or hold the
 * button and pull. Only a ghost moves until they let go, and that asks for one
 * edit. The model is never touched from here.
 */
export class WallPull {
  private stopWatching?: () => void;
  private pull: Pull | null = null;

  constructor(private readonly host: WallPullHost, private readonly editor: WallEditor) {
    window.addEventListener("keydown", this.key, true);
    window.addEventListener("mouseup", this.up, true);
    this.stopWatching = onWalkFocusLost(window, this.lost);
    document.addEventListener("pointerlockchange", this.lock);
    host.canvas.addEventListener("mousedown", this.down);
  }

  /** Once a frame, before the wrist: show the size the hand has got to. */
  step(): void {
    const { pull, host } = this;
    if (!pull) return;
    const touch = host.touched();
    if (touch?.wallId !== pull.wallId || host.camera.position.distanceTo(pull.eye) > LET_GO_M) return this.drop("You let go of the wall. Nothing was changed.");
    if (touch.thicknessMm !== pull.fromMm) return this.drop("This wall changed. Take hold again to try the new size.");
    if (!pull.begun) return;
    const pulled = pull.fromMm + Math.round((pull.gone * MM_PER_PIXEL) / PULL_STEP_MM) * PULL_STEP_MM;
    const sizeMm = THREE.MathUtils.clamp(pulled, THINNEST_MM, THICKEST_MM);
    if (sizeMm === pull.sizeMm) return;
    pull.sizeMm = sizeMm;
    const problem = sizeMm === pull.fromMm ? null : this.editor.refuses(pull.wallId, sizeMm);
    host.propose(sizeMm === pull.fromMm ? null : { wallId: pull.wallId, thicknessMm: sizeMm, ...(problem ? { says: "Not possible" } : {}) });
    this.editor.pulling(problem);
  }

  private readonly down = (event: MouseEvent) => {
    if (event.button !== 0 || event.ctrlKey || event.defaultPrevented || this.pull) return;
    const touch = this.host.touched();
    if (!touch) return;
    if (touch.side === "edge") return this.editor.dropped("Take hold of a side of the wall to pull it.");
    const { out } = touch, { camera, canvas } = this.host;
    const pull: Pull = { wallId: touch.wallId, fromMm: touch.thicknessMm, eye: camera.position.clone(), locked: document.pointerLockElement === canvas, begun: false, gone: 0, sizeMm: touch.thicknessMm };
    this.pull = pull;
    let across = 0, down = 0;
    this.host.grab((x, y) => {
      if (pull.begun) {
        pull.gone += outward(camera, out, x, y);
        return;
      }
      across += x;
      down += y;
      const far = Math.hypot(across, down);
      if (far < START_PX) return;
      const past = 1 - START_PX / far;
      pull.begun = true;
      pull.gone = outward(camera, out, across * past, down * past);
      this.editor.pulling(null);
    });
  };

  private readonly up = (event: MouseEvent) => {
    if (event.button !== 0 || !this.pull) return;
    // The last of the travel may not have been drawn yet.
    this.step();
    const { pull } = this;
    if (!pull) return;
    if (pull.sizeMm === pull.fromMm) return this.drop(null);
    this.pull = null;
    this.host.grab(null);
    this.editor.edit(pull.wallId, pull.sizeMm, this.done, pull.fromMm);
  };

  /** The ghost has served, unless they already pull another size. */
  private readonly done = () => {
    const { pull } = this;
    if (!pull || pull.sizeMm === pull.fromMm) this.host.propose(null);
  };

  private readonly key = (event: KeyboardEvent) => {
    if (event.defaultPrevented) return;
    if (this.pull) {
      if (event.code !== "Escape") return;
      // Esc lets go of the wall. The next one leaves the walk.
      event.preventDefault();
      event.stopImmediatePropagation();
      return this.cancel();
    }
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    const { code } = event;
    const way = code === "Minus" || code === "NumpadSubtract" ? -1 : code === "Equal" || code === "NumpadAdd" ? 1 : 0;
    const touch = way ? this.host.touched() : null;
    if (!touch) return;
    event.preventDefault();
    if (!event.repeat) this.editor.edit(touch.wallId, touch.thicknessMm + way * WALL_STEP_MM, this.done, touch.thicknessMm);
  };

  /** A browser takes Esc for itself while it holds the pointer, and gives the pointer back. */
  private readonly lock = () => {
    if (this.pull?.locked && document.pointerLockElement !== this.host.canvas) this.cancel();
  };

  private readonly lost = () => {
    if (this.pull) this.cancel();
  };

  private cancel(): void {
    this.drop("Left as it was.");
  }

  private drop(why: string | null): void {
    const begun = this.pull?.begun;
    this.letGo();
    if (begun) this.editor.dropped(why);
  }

  private letGo(): void {
    this.pull = null;
    this.host.grab(null);
    this.host.propose(null);
  }

  dispose(): void {
    if (this.pull) this.letGo();
    else this.host.propose(null);
    window.removeEventListener("keydown", this.key, true);
    window.removeEventListener("mouseup", this.up, true);
    this.stopWatching?.();
    document.removeEventListener("pointerlockchange", this.lock);
    this.host.canvas.removeEventListener("mousedown", this.down);
  }
}
