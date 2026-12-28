import * as THREE from "three";
import { fineLengthText, metricStockSizeText, paperLengthText, roundedMark, type UnitSystem, type Vec2, type Wall } from "@permitzip/bim-kernel";
import { sceneToPoint } from "./coords";
import type { HandHold, Held } from "./walk-grip";
import { BONES, PALM } from "./walk-hand-shape";
import { CONTACT_SECONDS, type WalkHands } from "./walk-hands";
import { handGrip, METRES, still } from "./walk-hold";

/** As far as a hand goes (walk-hands.ts). A wall further off than this is not touched (m). */
export const WRIST_REACH_M = 1.45;
/** They look at one place on a wall this long before the hand goes to it, so it stays down as they pass by. */
const SETTLE_SECONDS = 0.25;
const SETTLE_M = 0.12;
/** The finger goes below and beside the middle of the view, as shares of half its height, so it hides nothing they look at. */
const FINGER_X = 0.2;
const FINGER_Y = -0.3;
/** How quickly the finger slides to a new place on the wall. Any slower and it trails out of view as they walk along it. */
const SLIDE_RATE = 45;
/** A hand that keeps hold lets go when this much further off than it began. Before that it touches again. */
const STRETCH_M = 0.25;
const ARM_M = 0.85;
/** How square a face is to the wall's line to be one of its two sides. */
const SIDE = 0.7;

/** What the aim met: an element, where, and which way that face looks. */
export interface WalkMet {
  readonly id: string;
  readonly point: THREE.Vector3;
  readonly out: THREE.Vector3;
}

/** The wall under the walker's finger, as the model has it now. */
export interface WallTouch {
  readonly wallId: string;
  readonly thicknessMm: number;
  /** The place touched, model millimetres. */
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  /** Its left or right side, seen from its start to its end. An `edge` is an end, a top or the inside of a hole. */
  readonly side: "left" | "right" | "edge";
  /** Straight out of that face in plan, one long. */
  readonly out: Vec2;
}

/** A thickness being tried on the wall under the finger. The model has the old one until an edit lands. */
export interface WallProposal {
  readonly wallId: string;
  readonly thicknessMm: number;
  /** The word over the number. Absent: "Proposed". */
  readonly says?: string;
}

/** What the wrist asks of the walk. The wall is asked for by id at every step, and only its id is kept. */
export interface WristHost {
  /** What the walker looks at now, null while it is something they can use. The same object until the next aim. */
  met(): WalkMet | null;
  /** What a hand going from the eye to there meets first. */
  meets(at: THREE.Vector3): string | null;
  wall(id: string): Wall | null;
  units(): UnitSystem;
  /** A guest reads the thickness and nothing else. */
  guest(): boolean;
  /** What is touched, or how thick it is, changed. */
  touched(touch: WallTouch | null): void;
}

/** What the wrist shows: `over` and `under` are the small lines about the number. */
export interface WristText {
  readonly over: string;
  readonly main: string;
  readonly under: string;
  readonly proposed: boolean;
}

/** A thickness in the model's units, and its millimetres under it where those say more. */
export function wristText(wall: Wall, units: UnitSystem, guest: boolean, proposal?: WallProposal | null): WristText {
  const mm = proposal?.thicknessMm ?? wall.thickness;
  const metric = units === "metric";
  const type = guest ? "" : wall.wallType.trim();
  return {
    over: proposal ? proposal.says ?? "Proposed" : type || "Wall",
    main: metric ? fineLengthText(mm, units) : `${paperLengthText(mm, units)}${roundedMark(mm)}`,
    under: [metric ? "" : metricStockSizeText(mm), proposal ? `now ${metricStockSizeText(wall.thickness)}` : ""].filter(Boolean).join(", "),
    proposed: proposal != null,
  };
}

/** Which side of a wall a face that looks `out` is on. */
export function wallSide({ start, end }: Pick<Wall, "start" | "end">, out: Vec2): WallTouch["side"] {
  const [dx, dy] = [end.x - start.x, end.y - start.y];
  const left = (out.y * dx - out.x * dy) / Math.max(Math.hypot(dx, dy), 1e-9);
  return left > SIDE ? "left" : left < -SIDE ? "right" : "edge";
}

const WIDTH = 520;
const HEIGHT = 312;
/** The plate's height as a share of the view's, whatever the lens. */
const TALL = 0.17;
/** In front of the hand and of anything the hand reaches past (m). */
const PLATE_M = 0.2;
/** The walk's keys are written along the bottom of the view, this share of its height. */
const KEYS = 0.1;
const FONT = "system-ui, sans-serif";
/** A longer name is cut, so it stays big enough to read. */
const OVER_CHARS = 26;
const PROPOSED = "#ffb648";
const MEASURED = "#d8f44a";

function drawPlate(ctx: CanvasRenderingContext2D, { over, main, under, proposed }: WristText): void {
  const ink = proposed ? PROPOSED : MEASURED;
  ctx.clearRect(0, 0, WIDTH, HEIGHT);
  const body = ctx.createLinearGradient(0, 0, 0, HEIGHT);
  body.addColorStop(0, "#2b323a");
  body.addColorStop(1, "#14181d");
  ctx.beginPath();
  ctx.roundRect(5, 5, WIDTH - 10, HEIGHT - 10, 46);
  ctx.fillStyle = body;
  ctx.fill();
  // A broken edge says it isn't so yet, whatever the colour.
  ctx.lineWidth = proposed ? 8 : 5;
  ctx.setLineDash(proposed ? [34, 20] : []);
  ctx.strokeStyle = proposed ? ink : "#5a6570";
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.roundRect(36, 40, 12, 44, 6);
  ctx.fillStyle = ink;
  ctx.fill();
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = proposed ? ink : "#c4ced6";
  ctx.font = `600 46px ${FONT}`;
  ctx.fillText(over.length > OVER_CHARS ? `${over.slice(0, OVER_CHARS - 1).trimEnd()}…` : over, 66, 64, WIDTH - 104);
  ctx.fillStyle = "#ffffff";
  ctx.font = `700 ${under ? 124 : 148}px ${FONT}`;
  ctx.fillText(main, 34, under ? 160 : 192, WIDTH - 68);
  ctx.fillStyle = "#c4ced6";
  ctx.font = `600 46px ${FONT}`;
  ctx.fillText(under, 38, 256, WIDTH - 76);
}

const ray = new THREE.Ray();
const plane = new THREE.Plane();
const spot = new THREE.Vector3();
const turn = new THREE.Quaternion();
const look = new THREE.Vector3();
const AHEAD = new THREE.Vector3(0, 0, 1);

/**
 * A finger on the wall in front of the walker, and how thick that wall is on
 * a plate at their wrist. It edits nothing and keeps no size: the model is
 * asked at every step, so the plate can't show an old one.
 */
export class WalkWrist {
  readonly group = new THREE.Group();
  /** What the plate says now, null while it is blank. */
  text: WristText | null = null;
  touch: WallTouch | null = null;
  private met: WalkMet | null = null;
  /** Where the finger may go: beside the middle of the view, or on it where that would miss the wall. */
  private beside = false;
  private readonly settledAt = new THREE.Vector3(Infinity, Infinity, Infinity);
  private settled = 0;
  private hold: HandHold | null = null;
  /** How far off the wall was when the hand went to it. */
  private from = 0;
  private proposal: WallProposal | null = null;
  /** Drawn over everything, and with its own depth, so a realistic view lays no shadow of the arm across it. */
  private readonly material = new THREE.MeshBasicMaterial({ transparent: true, alphaTest: 0.05, toneMapped: false, fog: false, depthFunc: THREE.AlwaysDepth });
  private readonly plate = new THREE.Mesh(new THREE.PlaneGeometry(WIDTH / HEIGHT, 1), this.material);
  private context?: CanvasRenderingContext2D | null;
  private shown = 0;

  constructor(scene: THREE.Scene, private readonly host: WristHost) {
    this.group.name = "Walk wrist";
    this.group.userData.nonPickable = true;
    this.group.visible = false;
    this.group.matrixAutoUpdate = false;
    this.plate.raycast = () => {};
    this.plate.renderOrder = 1001;
    this.group.add(this.plate);
    scene.add(this.group);
  }

  /** Try a thickness on the wall under the finger. False when that isn't the one touched. */
  propose(proposal: WallProposal | null): boolean {
    if (proposal && this.touch?.wallId !== proposal.wallId) return false;
    this.proposal = proposal;
    return true;
  }

  /** What the hands hold on to for this: the right one's finger on the wall. */
  holding(): Held | null {
    return this.hold && [null, this.hold];
  }

  /** Advance one frame, before the hands do. `free`: nothing else wants the hands. True when what is drawn changed. */
  step(dt: number, camera: THREE.PerspectiveCamera, hands: WalkHands, free: boolean): boolean {
    const wall = free ? this.find(dt, camera) : null;
    if (!wall || !this.met) return this.letGo();
    const { met } = this;
    if (this.reach(dt, camera, met, wall)) hands.take(this.hold ?? this.start(), camera);
    const out = { x: met.out.x, y: -met.out.z };
    this.report({ wallId: wall.id, thicknessMm: wall.thickness, at: sceneToPoint(met.point), side: wallSide(wall, out), out });
    this.shown += dt;
    // The number comes as the finger gets there.
    return this.say(this.shown < CONTACT_SECONDS ? null : wristText(wall, this.host.units(), this.host.guest(), this.proposal));
  }

  /** The wall they look at within reach, once they have looked at it for a moment. */
  private find(dt: number, camera: THREE.PerspectiveCamera): Wall | null {
    const { proposal } = this;
    const met = this.host.met();
    // While one is being pulled the finger stays on it, wherever the aim goes.
    if (!proposal && met !== this.met) {
      this.met = met;
      this.beside = met !== null && this.host.meets(this.fingerOn(camera, met, 0, true)) === met.id;
    }
    const wall = this.met && this.host.wall(proposal?.wallId ?? this.met.id);
    if (!this.met || !wall || (!proposal && this.met.point.distanceTo(camera.position) > WRIST_REACH_M)) return null;
    if (this.touch) return wall;
    if (this.met.point.distanceTo(this.settledAt) > SETTLE_M) {
      this.settledAt.copy(this.met.point);
      this.settled = 0;
    }
    this.settled += dt;
    return this.settled >= SETTLE_SECONDS ? wall : null;
  }

  /** Where the finger goes on the face they look at, `grown` metres out from where it was met. */
  private fingerOn(camera: THREE.PerspectiveCamera, { point, out }: WalkMet, grown: number, beside: boolean): THREE.Vector3 {
    plane.setFromNormalAndCoplanarPoint(out, spot.copy(point).addScaledVector(out, grown));
    const half = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2);
    const x = beside ? FINGER_X * half : 0, y = beside ? FINGER_Y * half : 0;
    ray.set(camera.position, look.set(x, y, -1).normalize().applyQuaternion(camera.quaternion));
    return ray.intersectPlane(plane, new THREE.Vector3()) ?? spot.clone();
  }

  /** Move the finger. True when the hand has to be sent there: for a new touch, or when it is about to be out at arm's length. */
  private reach(dt: number, camera: THREE.PerspectiveCamera, met: WalkMet, wall: Wall): boolean {
    // A wall grows both ways from its line, so its face moves half of what it gains.
    const grown = this.proposal ? (this.proposal.thicknessMm - wall.thickness) / 2000 : 0;
    const to = this.fingerOn(camera, met, grown, this.beside);
    const fresh = this.hold === null;
    const { frame } = this.hold ?? this.start();
    frame.position.lerp(to, fresh ? 1 : 1 - Math.exp(-SLIDE_RATE * dt));
    look.subVectors(camera.position, frame.position).setY(0);
    if (look.lengthSq() > 1e-4) frame.quaternion.copy(turn.setFromUnitVectors(AHEAD, look.normalize()));
    const away = frame.position.distanceTo(camera.position);
    if (!fresh && away < Math.max(ARM_M, this.from + STRETCH_M)) return false;
    this.from = away;
    return true;
  }

  private start(): HandHold {
    const frame = still();
    return (this.hold = { grip: handGrip({ kind: "press", at: [0, 0, 0], out: [0, 0, 1] }, METRES), frame, seconds: Infinity });
  }

  private letGo(): boolean {
    this.hold = null;
    this.proposal = null;
    this.shown = 0;
    this.report(null);
    return this.say(null);
  }

  private report(touch: WallTouch | null): void {
    const was = this.touch;
    this.touch = touch;
    if (was?.wallId !== touch?.wallId || was?.side !== touch?.side || was?.thicknessMm !== touch?.thicknessMm) this.host.touched(touch);
  }

  private say(text: WristText | null): boolean {
    const { text: was } = this;
    if (was === text || (was && text && was.main === text.main && was.over === text.over && was.under === text.under && was.proposed === text.proposed)) return false;
    this.text = text;
    if (!text) return true;
    if (this.context === undefined) {
      const canvas = document.createElement("canvas");
      canvas.width = WIDTH;
      canvas.height = HEIGHT;
      this.context = canvas.getContext("2d");
      if (this.context) {
        this.material.map = new THREE.CanvasTexture(canvas);
        this.material.map.colorSpace = THREE.SRGBColorSpace;
        this.material.needsUpdate = true;
      }
    }
    if (this.context && this.material.map) {
      drawPlate(this.context, text);
      this.material.map.needsUpdate = true;
    }
    return true;
  }

  /** Put the plate over the wrist for the picture about to be drawn. */
  show(camera: THREE.PerspectiveCamera, hands: WalkHands): void {
    const wrist = this.text && this.context !== null ? wristOf(hands) : null;
    this.group.visible = wrist !== null;
    if (!wrist) return;
    const half = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV()) / 2) * PLATE_M;
    const tall = 2 * half * TALL;
    const wide = tall * WIDTH / HEIGHT;
    // It lies along the forearm from the wrist down, clear of the hand, and never past the edge of the view.
    const at = wrist.multiplyScalar(PLATE_M / Math.max(-wrist.z, 1e-3));
    const right = half * camera.aspect - wide * 0.56, top = half - tall * 0.58, bottom = half * (2 * KEYS - 1) + tall * 0.5;
    this.plate.position.set(THREE.MathUtils.clamp(at.x + wide * 0.36, -right, right), THREE.MathUtils.clamp(at.y - tall * 0.5, bottom, top), -PLATE_M);
    this.plate.scale.setScalar(tall);
    this.group.matrix.copy(camera.matrixWorld);
    this.group.matrixWorldNeedsUpdate = true;
  }

  hide(): void {
    this.group.visible = false;
  }

  dispose(): void {
    this.letGo();
    this.group.removeFromParent();
    this.plate.geometry.dispose();
    this.material.map?.dispose();
    this.material.dispose();
  }
}

/** The right wrist before the eye. */
function wristOf(hands: WalkHands): THREE.Vector3 | null {
  const mesh = hands.group.children.find((child): child is THREE.SkinnedMesh => child instanceof THREE.SkinnedMesh);
  const palm = mesh?.skeleton.bones[BONES + PALM];
  return palm ? new THREE.Vector3().setFromMatrixPosition(palm.matrixWorld) : null;
}

/** What the aim met, with the face's direction in the scene and turned to the walker. */
export function metAt(id: string, { point, face, object }: THREE.Intersection, eye: THREE.Vector3): WalkMet {
  const out = face ? face.normal.clone().transformDirection(object.matrixWorld) : new THREE.Vector3().subVectors(eye, point);
  if (out.dot(look.subVectors(eye, point)) < 0) out.negate();
  return { id, point: point.clone(), out: out.normalize() };
}
