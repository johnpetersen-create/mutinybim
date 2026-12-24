import * as THREE from "three";
import type { WalkInteraction } from "@permitzip/bim-sync";
import { walkerAccent } from "./walk-colors";
import type { GameWalkController } from "./game-walk";

export type { WalkInteraction };
export type WalkPose = NonNullable<ReturnType<GameWalkController["pose"]>> & { readonly action?: WalkInteraction };
export type Walker = { id: string; name: string; pose: WalkPose };

function nameTag(name: string, accent: THREE.Color) {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const font = "600 40px system-ui, sans-serif";
  ctx.font = font;
  canvas.width = Math.min(560, Math.ceil(ctx.measureText(name).width) + 82);
  canvas.height = 80;
  ctx.font = font;
  ctx.fillStyle = "rgba(13,23,37,0.92)";
  ctx.beginPath();
  ctx.roundRect(0, 0, canvas.width, 80, 36);
  ctx.fill();
  ctx.fillStyle = accent.getStyle();
  ctx.beginPath();
  ctx.arc(32, 40, 11, 0, 2 * Math.PI);
  ctx.fill();
  ctx.fillStyle = "white";
  ctx.textBaseline = "middle";
  ctx.fillText(name, 56, 39, canvas.width - 80);
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map, depthWrite: false, toneMapped: false }));
  tag.raycast = () => {};
  return { sprite: tag, aspect: canvas.width / canvas.height };
}

/** A small, articulated site robot. Local forward is -Z, just like the walk camera. */
export function avatar(person: Walker, now: number) {
  const shell = new THREE.MeshStandardMaterial({ color: walkerAccent(person.id) });
  const dark = new THREE.MeshStandardMaterial({ color: 0x233249 });
  const trim = new THREE.MeshStandardMaterial({ color: 0xe9f3fa });
  const lights = new THREE.MeshBasicMaterial({ color: 0x94ffef });
  const cube = new THREE.BoxGeometry();
  const root = new THREE.Group();
  root.name = "Walk together";
  const joint = (x: number, y: number) => {
    const group = new THREE.Group();
    group.position.set(x, y, 0);
    root.add(group);
    return group;
  };
  function block(parent: THREE.Group, material: THREE.Material, x: number, y: number, z: number, w: number, h: number, d: number) {
    const mesh = new THREE.Mesh(cube, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    mesh.raycast = () => {};
    parent.add(mesh);
    return mesh;
  }
  block(root, shell, 0, 1.12, 0, .46, .59, .29);
  block(root, trim, 0, 1.05, 0, .47, .065, .30);
  block(root, dark, 0, .86, 0, .48, .10, .31);
  const head = joint(0, 1.65);
  block(head, trim, 0, 0, 0, .45, .43, .42);
  block(head, dark, 0, 0, -.19, .42, .22, .07);
  block(head, shell, 0, .21, 0, .49, .14, .46);
  block(head, shell, 0, .14, -.055, .52, .045, .57);
  const limbs = [-1, 1].map(side => {
    block(head, lights, side * .095, 0, -.23, .052, .09, .02);
    const arm = joint(side * .33, 1.32);
    block(arm, shell, 0, -.07, 0, .17, .30, .24);
    block(arm, dark, 0, -.34, 0, .15, .26, .21);
    const glove = block(arm, shell, 0, -.51, 0, .17, .15, .22);
    glove.name = side > 0 ? "Right glove" : "Left glove";
    const leg = joint(side * .125, .82);
    block(leg, dark, 0, -.35, 0, .20, .71, .25);
    block(leg, trim, 0, -.64, 0, .205, .06, .26);
    block(leg, dark, 0, -.75, -.04, .22, .14, .34);
    return { side, arm, leg };
  });
  const tag = nameTag(person.name, shell.color);
  if (tag) root.add(tag.sprite);
  root.position.copy(person.pose);
  root.rotation.y = person.pose.yaw;
  head.rotation.x = person.pose.pitch;
  let eye = person.pose.eyeHeight;
  let phase = 0;
  let swing = 0;
  let elapsed = Infinity;
  let hold = 0;
  return {
    target: person.pose,
    seen: now,
    root,
    reach(kind: WalkInteraction["kind"]) {
      elapsed = 0;
      hold = kind === "door" ? .60 : .32;
    },
    step(dt: number, camera: THREE.Camera) {
      const p = this.target;
      const alpha = 1 - Math.exp(-16 * dt);
      const gap = root.position.distanceTo(p);
      const snap = gap > 4;
      const stride = snap ? 0 : Math.hypot(p.x - root.position.x, p.z - root.position.z) * alpha;
      root.position.lerp(p, snap ? 1 : alpha);
      const turn = p.yaw - root.rotation.y;
      root.rotation.y += Math.atan2(Math.sin(turn), Math.cos(turn)) * alpha;
      head.rotation.x += (p.pitch - head.rotation.x) * alpha;
      eye += (p.eyeHeight - eye) * alpha;
      root.scale.y = THREE.MathUtils.clamp(eye / 1.65, .5, 1.2);
      phase += stride * 4.6;
      swing += (Math.min(.55, stride / Math.max(.001, dt) * .21) - swing) * alpha;
      // The pose stream carries aim, not a hand target. Blend the reach into
      // the stride without sending extra samples or moving the walker.
      elapsed += dt;
      const reach = elapsed >= hold + .33 ? 0 : THREE.MathUtils.smoothstep(elapsed, 0, .26)
        * (1 - THREE.MathUtils.smoothstep(elapsed, hold, hold + .33));
      for (const { arm, leg, side } of limbs) {
        leg.rotation.x = side * Math.sin(phase) * swing;
        arm.rotation.x = -leg.rotation.x * .8;
        if (side > 0 && reach) {
          const angle = Math.PI / 2 + THREE.MathUtils.clamp(head.rotation.x, -.9, .8);
          arm.rotation.x = THREE.MathUtils.lerp(arm.rotation.x, angle, reach);
        }
      }
      const distance = root.position.distanceTo(camera.position);
      // Never fill the screen when two people drop at exactly the same spot.
      root.visible = Math.hypot(root.position.x - camera.position.x, root.position.z - camera.position.z) > .48 || distance > 2.3;
      if (tag) {
        const h = THREE.MathUtils.clamp(distance * .032, .12, .68);
        tag.sprite.position.y = 2.04 + h * .6;
        tag.sprite.scale.set(h * tag.aspect, h / root.scale.y, 1);
      }
    },
    dispose() {
      root.removeFromParent();
      cube.dispose();
      for (const material of [shell, dark, trim, lights]) material.dispose();
      tag?.sprite.material.map?.dispose();
      tag?.sprite.material.dispose();
    },
  };
}

/** Session-only objects live outside all authored/pick/collision roots. */
export class WalkTogether {
  private readonly peers = new Map<string, ReturnType<typeof avatar>>();
  private last: WalkPose | null = null;
  private lastSentSeq = -1;
  private readonly lastReceivedSeq = new Map<string, number>();
  private sent = -Infinity;
  private sampled = -Infinity;

  readonly group = new THREE.Group();

  constructor(
    scene: THREE.Scene,
    private publish: (pose: WalkPose | null) => void,
    private count: (n: number) => void,
    private readAction?: () => WalkInteraction | undefined,
    private receiveAction?: (action: WalkInteraction, pose: WalkPose) => void,
  ) {
    this.group.visible = false;
    scene.add(this.group);
  }

  receive(connection: string, person: Walker | null, now = performance.now()) {
    const peer = this.peers.get(connection);
    if (!person) {
      if (!peer) return;
      peer.dispose();
      this.peers.delete(connection);
      this.lastReceivedSeq.delete(connection);
      this.count(this.peers.size);
      return;
    }
    // Keep only the pose for interpolation. Never relay a peer's action to the next walker.
    const { action, ...pose } = person.pose;
    if (peer) {
      peer.target = pose;
      peer.seen = now;
    } else {
      const next = avatar({ ...person, pose }, now);
      this.group.add(next.root);
      this.peers.set(connection, next);
      this.count(this.peers.size);
    }
    if (action && action.seq > (this.lastReceivedSeq.get(connection) ?? -1)) {
      this.lastReceivedSeq.set(connection, action.seq);
      this.peers.get(connection)?.reach(action.kind);
      this.receiveAction?.(action, pose);
    }
  }

  step(controller: GameWalkController, camera: THREE.Camera, dt: number, now = performance.now()) {
    // At most 12 updates/s while moving. A stationary person still greets new arrivals.
    if (now - this.sampled >= 1000 / 12) {
      this.sampled = now;
      const p = controller.pose();
      const l = this.last;
      // A new action wakes a stationary walker for one sample only. No heartbeat or replay.
      const pending = p ? this.readAction?.() : undefined;
      const action = pending && pending.seq > this.lastSentSeq ? pending : undefined;
      if (p && (action || !l || now - this.sent >= 1000 || Math.hypot(p.x-l.x, p.y-l.y, p.z-l.z, p.eyeHeight-l.eyeHeight) > .002 ||
          Math.abs(p.yaw-l.yaw) + Math.abs(p.pitch-l.pitch) > .002)) {
        this.sent = now;
        this.last = p;
        if (action) this.lastSentSeq = action.seq;
        this.publish(action ? { ...p, action } : p);
      }
    }
    const hadPeers = this.peers.size > 0;
    for (const [id, peer] of this.peers) {
      if (now - peer.seen > 4500) this.receive(id, null);
      else peer.step(dt, camera);
    }
    return hadPeers;
  }

  dispose() {
    for (const peer of this.peers.values()) peer.dispose();
    this.peers.clear();
    this.lastReceivedSeq.clear();
    this.group.removeFromParent();
    this.publish(null);
  }
}
