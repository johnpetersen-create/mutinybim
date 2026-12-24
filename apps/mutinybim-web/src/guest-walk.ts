import { randomUUID } from "node:crypto";
import { extractExportScene, writeGlb } from "@permitzip/bim-kernel/formats";
import { elementsOfKind, type ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";
import { digestSha512, randomToken } from "./secrets";
import { guestName, walkKey, walkPose, walkStart } from "./walk-contract";
import type { WebStore } from "./db";

const duration = 2 * 60 * 60_000;
const memoryLimit = 128 * 1024 * 1024;
const gone = { status: 410, error: "This walkthrough ended or the link is invalid. Ask the host for a new link." };
const join = z.strictObject({ key: walkKey, name: guestName });
const update = z.strictObject({ session: walkKey, pose: walkPose.nullable() });

type Guest = { id: string; name: string; seen: number; pose: z.infer<typeof walkPose> | null };
type Room = {
  model: string; owner: string; revision: number; expires: number; key: string;
  start: string; timer?: NodeJS.Timeout; bytes: Uint8Array; guests: Map<string, Guest>; checked: number;
};

// Export only renderable Main geometry. Suppress even the element and material labels
// normally embedded in a GLB. The manifest, warnings and source model stay on the host.
export function guestScene(model: ModelState) {
  const scene = extractExportScene(model, { kind: "model" }, {
    detail: "medium", centerAtOrigin: true, separatePartMaterials: true, float32Unit: "m",
  });
  if (!scene.triangleCount) return { status: 422, error: "Add some 3D geometry to Main before sharing a walkthrough." };
  if (scene.triangleCount > 1_000_000) return { status: 413, error: "This model is too large for a guest walkthrough." };
  const views = elementsOfKind(model.elements, "view").filter(v => !v.deleted && v.viewType === "three_d" && v.props?.camera3d);
  const start = views.find(v => v.id === "guest-start") ?? views.find(v => v.id === "view-3d-walkthrough-reception") ?? views.find(v => /^(?:3D )?Walkthrough\b/i.test(v.name));
  const camera = start?.props?.camera3d;
  const [ox, oy, oz] = scene.facts.originMm ?? [0, 0, 0];
  // Same centered, metre Y-up coordinate system as writeGlb.
  const point = (p: { x: number; y: number; z: number }) => [(p.x - ox) / 1000, (p.z - oz) / 1000, (oy - p.y) / 1000];
  const pose = walkStart.safeParse(camera && { eye: point(camera.eye), target: point(camera.target), fov: camera.fovDeg });
  return { start: JSON.stringify(pose.success ? pose.data : null), bytes: writeGlb({
    ...scene,
    nodes: scene.nodes.map((node, i) => ({ ...node, name: String(i), id: String(i), kind: "mesh" })),
    materials: scene.materials.map((m, i) => ({ ...m, id: String(i), name: String(i) })),
  }) };
}

/** One ephemeral snapshot per model on the single web host. Restart fails closed. */
export class GuestWalks {
  private readonly pending = new Map<string, symbol>();
  private readonly rooms = new Map<string, Room>();
  constructor(private readonly db: Pick<WebStore, "modelById">, private readonly now = Date.now) {}

  private drop(room: Room) {
    clearTimeout(room.timer);
    if (this.rooms.get(room.model) === room) this.rooms.delete(room.model);
  }

  private sweep() {
    for (const room of this.rooms.values()) {
      if (room.expires <= this.now()) this.drop(room);
      for (const [id, guest] of room.guests) if (guest.seen < this.now() - 120_000) room.guests.delete(id);
    }
  }

  private async valid(room: Room, force = false) {
    if (force || this.now() - room.checked >= 5000) {
      if ((await this.db.modelById(room.model))?.owner_id !== room.owner) this.drop(room);
      room.checked = this.now();
    }
    return room.expires > this.now() && this.rooms.get(room.model) === room;
  }

  /** The caller has already authenticated the owner against the base model. */
  async manage(model: string, owner: string, action: string, snapshot: () => Promise<ModelState | null>) {
    this.sweep();
    if (action === "end") this.pending.delete(model);
    const current = this.rooms.get(model);
    if (current && (action === "end" || current.owner !== owner)) this.drop(current);
    if (action === "copy" && !this.rooms.has(model)) {
      if (this.pending.has(model)) return { status: 409, error: "A walkthrough is being prepared. Try again in a moment." };
      const ticket = Symbol();
      this.pending.set(model, ticket);
      try {
        const head = await snapshot();
        if (!head) return { status: 409, error: "Main is changing. Wait for it to save, then copy again." };
        if ((await this.db.modelById(model))?.owner_id !== owner || this.pending.get(model) !== ticket) return gone;
        const scene = guestScene(head);
        if (!scene.bytes) return scene;
        let total = scene.bytes.byteLength;
        for (const room of this.rooms.values()) total += room.bytes.byteLength;
        if (scene.bytes.byteLength > memoryLimit / 2) return { status: 413, error: "This model is too large for a guest walkthrough." };
        if (total > memoryLimit || this.rooms.size >= 64) return { status: 503, error: "All walkthrough slots are full. Try again later." };
        const room: Room = {
          model, owner, revision: head.revision, expires: this.now() + duration, checked: this.now(),
          start: scene.start, bytes: scene.bytes, key: randomToken(), guests: new Map<string, Guest>(),
        };
        this.rooms.set(model, room);
        room.timer = setTimeout(() => this.drop(room), duration).unref();
      } finally {
        if (this.pending.get(model) === ticket) this.pending.delete(model);
      }
    }
    const room = this.rooms.get(model);
    if (room && room.owner !== owner) return gone;
    return { active: room ? {
      revision: room.revision, expires: room.expires, ...(action === "copy" ? { key: room.key } : {}),
    } : null };
  }

  async enter(body: unknown) {
    const input = join.safeParse(body);
    if (!input.success) return { status: 400, error: "Use the complete link and enter a name of up to 40 characters." };
    this.sweep();
    const room = [...this.rooms.values()].find(r => r.key === input.data.key);
    if (!room || !await this.valid(room, true)) return gone;
    if (room.guests.size >= 32) return { status: 429, error: "This walkthrough is full. Try again in a minute." };
    const session = randomToken();
    room.guests.set(digestSha512(session), { id: randomUUID(), name: input.data.name, pose: null, seen: this.now() });
    return { session, bytes: room.bytes, start: room.start };
  }

  async pulse(body: unknown) {
    const input = update.safeParse(body);
    if (!input.success) return gone;
    this.sweep();
    const id = digestSha512(input.data.session);
    const room = [...this.rooms.values()].find(r => r.guests.has(id));
    const self = room?.guests.get(id);
    if (!room || !self || !await this.valid(room)) return gone;
    self.pose = input.data.pose;
    self.seen = this.now();
    const peers = [...room.guests.values()].flatMap(({ id, name, pose, seen }) =>
      id !== self.id && pose && self.seen - seen < 4500 ? [{ id, name, pose }] : []);
    if (!self.pose) room.guests.delete(id);
    return { peers, remainingMs: room.expires - self.seen };
  }
}
