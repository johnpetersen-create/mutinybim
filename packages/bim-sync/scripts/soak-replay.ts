// SPDX-License-Identifier: Apache-2.0
import type { Actor, Command, CommandRequest, ModelState } from "@permitzip/bim-kernel";
import { clientProtocol, SyncClient, type ClientMessage, type ServerMessage, type Transport } from "../src";

/**
 * All the scripted peers subscribe to the same whole model. Check every socket's
 * actual sequence of welcome and changeset frames for byte equality, in order.
 * A missing, changed or extra frame invalidates that socket, even if a subsequent
 * snapshot hides it. Replay the common sequence with SyncClient after the timed run.
 * Nothing here reads the hub log or uses it as a substitute for a received frame.
 */
export class ModelReplay {
  private readonly frames: string[] = [];
  private model: ModelState | null = null;

  observe(index: number, raw: string) {
    if (index === this.frames.length) this.frames.push(raw);
    return this.frames[index] === raw;
  }

  verify(length: number, revision: number) {
    if (length !== this.frames.length) return null;
    if (!this.model) {
      const unexpected = () => { throw Error("Model replay needed additional network traffic"); };
      const reader = new SyncClient({ send: unexpected, close() {} },
        { kind: "agent", name: "Replay", id: "replay" }, { onDenied: unexpected }, 10000, { modelId: "local-soak" });
      try {
        for (const raw of this.frames) reader.receive(raw);
        this.model = reader.confirmedModel();
      } finally {
        reader.dispose();
      }
    }
    return this.model?.revision === revision ? this.model : null;
  }
}

/**
 * Loopback soak peers use the same messages as SyncClient, including the session,
 * base revision read from this socket, heartbeat and resubmission on reconnect.
 * This measures the hub. The regular driver also measures local edit prediction.
 */
export class ScriptedPeer {
  private readonly pending = new Map<string, CommandRequest>();
  private revision = -1;
  private frames = 0;
  private matching = true;
  private welcomed = false;
  private heartbeat?: NodeJS.Timeout;

  constructor(private readonly replay: ModelReplay, private readonly transport: Transport,
    private readonly actor: Actor, private readonly clientSessionId: string, private readonly fail: (reason: string) => void) {}

  private send(message: ClientMessage) { this.transport.send(JSON.stringify(message)); }

  opened() {
    this.send({ type: "hello", actor: this.actor, lastRevision: this.revision, modelId: "local-soak", protocol: clientProtocol() });
    this.heartbeat = setInterval(() => {
      if (this.welcomed) this.send({ type: "heartbeat", lastRevision: this.revision, sentAt: Date.now() });
    }, 10000);
  }

  closed() { clearInterval(this.heartbeat); this.welcomed = false; }
  dispose() { this.closed(); this.transport.close(); }

  submit(command: Command, { idempotencyKey }: { idempotencyKey: string }) {
    const request = { idempotencyKey, baseRevision: this.revision, actor: this.actor, command, clientSessionId: this.clientSessionId };
    this.pending.set(idempotencyKey, request);
    this.send({ type: "command", request });
    return { ok: true as const };
  }

  receive(raw: string, msg: ServerMessage) {
    if (msg.type === "welcome" || msg.type === "changeset") {
      if (!this.replay.observe(this.frames++, raw)) {
        this.matching = false;
        this.fail("Model frames differ for " + this.actor.id);
      }
      if (msg.type === "welcome") {
        if (this.welcomed || msg.model.modelId !== "local-soak") this.fail("Unexpected welcome for " + this.actor.id);
        this.revision = msg.model.revision;
        this.welcomed = true;
        for (const request of this.pending.values()) this.send({ type: "command", request });
      } else {
        const { revision, idempotencyKey } = msg.changeset;
        if (!this.welcomed || revision !== this.revision + 1) this.fail("Revision gap for " + this.actor.id);
        this.revision = revision;
        this.pending.delete(idempotencyKey);
      }
    } else if (msg.type === "head" || msg.type === "outcome") {
      const head = msg.type === "head" ? msg.revision : msg.outcome.status === "committed" ? msg.outcome.revision : -1;
      if (head > this.revision) this.send({ type: "sync", fromRevision: this.revision });
    } else if (msg.type !== "left" && msg.type !== "presence") this.fail("Unexpected message to " + this.actor.id + " " + msg.type);
  }

  confirmedRevision() { return this.revision; }
  pendingCount() { return this.pending.size; }
  confirmedModel() { return this.matching ? this.replay.verify(this.frames, this.revision) : null; }
}
