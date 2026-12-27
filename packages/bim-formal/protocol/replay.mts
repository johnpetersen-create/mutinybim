import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate } from "node:timers/promises";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { Actor } from "@permitzip/bim-kernel";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { DurableLog, GroupCommitMemoryStore, KEY_REUSED_MESSAGE, PipelineBrokenError, Sequencer, StaleLeaseError, type CommitOutcome, type DecidedCommit } from "@permitzip/bim-sync";
import { z } from "zod";

const clientId = z.enum(["a", "b"]);
const keyValue = z.enum(["k0", "k1"]);
const payloadValue = z.enum(["p0", "p1"]);
const dash = z.literal("-");
const revision = z.number().int().min(0).max(3);
const idleStep = z.tuple([z.enum(["init", "takeover", "write", "old-write"]), dash, dash, dash, dash, z.literal(0), revision]);
const submitStep = z.tuple([z.literal("submit"), clientId, keyValue, payloadValue, dash, z.literal(0), revision]);
const replyStep = z.tuple([z.literal("reply"), clientId, keyValue, payloadValue, z.enum(["saved", "refused"]), revision, revision]);
const trace = z.array(z.union([idleStep, submitStep, replyStep])).min(2).max(40);

type Client = z.infer<typeof clientId>;
type Result = { outcome: CommitOutcome } | { error: unknown };
type Batch = {
  readonly keys: readonly string[];
  readonly release: () => void;
  readonly done: Promise<{ error?: unknown }>;
};

/** Pause I/O before the real store executes its fence and atomic append. */
class PausedWrites extends GroupCommitMemoryStore {
  readonly batches: Batch[] = [];

  override async flush(generation: number, commits: readonly DecidedCommit[]): Promise<void> {
    const gate = Promise.withResolvers<void>();
    const finished = Promise.withResolvers<{ error?: unknown }>();
    this.batches.push({ keys: commits.map(c => c.idempotencyKey), release: gate.resolve, done: finished.promise });
    await gate.promise;
    try {
      await super.flush(generation, commits);
      finished.resolve({});
    } catch (error) {
      finished.resolve({ error });
      throw error;
    }
  }
}

async function replay(steps: z.infer<typeof trace>): Promise<{ steps: number; finalRevision: number; writes: number }> {
  assert.equal(steps[0]?.[0], "init", "start from the initial state");
  const demo = createDemoModel();
  const log = new DurableLog(demo);
  const base = demo.revision;
  let previous: PausedWrites | undefined;
  let current = new PausedWrites(log);
  let sequencer = await Sequencer.start(current);
  const outcomes = new Map<Client, Promise<Result>>();
  const detached: Array<Promise<Result>> = [];
  const actors: Record<Client, Actor> = {
    a: { kind: "human", id: "formal-editor-a", name: "Test Editor A" },
    b: { kind: "human", id: "formal-editor-b", name: "Test Editor B" },
  };

  // Submission, writes and takeovers are driven by the witness, not wall-clock delays.
  // Advancing the microtask queue lets the real sequencer publish/queue the decision.
  for (const [offset, step] of steps.slice(1).entries()) {
    const [kind, client, key, payload, answer, rev, count] = step;
    const label = "step " + String(offset + 2) + " " + kind;
    if (kind === "submit") {
      assert(!outcomes.has(client), label + ": one open request per client");
      const saveKey = "formal-save-" + key;
      const settled = sequencer.submit({
        idempotencyKey: saveKey,
        baseRevision: base,
        actor: actors[client],
        clientSessionId: "formal-session-" + client,
        command: {
          type: "create_level",
          levelId: "formal-level-" + key,
          name: "Test level " + key + " " + payload,
          elevationMm: 10_000 + (key === "k1" ? 4_000 : 0) + (payload === "p1" ? 1_000 : 0),
        },
      }).then<Result, Result>(
        (outcome) => {
          if (outcome.status === "committed") {
            assert(log.model.revision >= outcome.revision, label + ": reported saved before durability");
            assert.equal(log.outcomes.get(saveKey)?.status, "committed", label + ": no durable answer");
          }
          return { outcome };
        },
        (error: unknown) => ({ error }),
      ).catch<Result>((error: unknown) => ({ error }));
      outcomes.set(client, settled);
    } else if (kind === "takeover") {
      assert(!previous, label + ": only one takeover is modeled");
      previous = current;
      current = new PausedWrites(log);
      sequencer = await Sequencer.start(current);
      assert.equal((await sequencer.head()).revision, log.model.revision, label + ": reopened an undurable head");
      // Clients lose their connection to the dead process, including any pending replies.
      // Keep observing old promises so a false acknowledgement is still detected below.
      for (const pending of outcomes.values()) detached.push(pending);
      outcomes.clear();
    } else if (kind === "write" || kind === "old-write") {
      const holder = kind === "write" ? current : previous;
      const batch = holder?.batches.shift();
      assert(batch, label + ": expected an in-flight batch");
      const before = log.changesets.length;
      batch.release();
      const completion = await batch.done;
      if (kind === "old-write") {
        assert(completion.error instanceof PipelineBrokenError, label + ": old write not fenced");
        assert(completion.error.reason instanceof StaleLeaseError, label + ": old write failed for the wrong reason");
        assert.equal(log.changesets.length, before, label + ": old write advanced the log");
      } else {
        assert.equal(completion.error, undefined, label + ": current write failed");
        assert.equal(log.changesets.length, before + batch.keys.length, label + ": batch did not fully land");
      }
    } else if (kind === "reply") {
      const pending = outcomes.get(client);
      assert(pending, label + ": no request waiting for this answer");
      const result = await pending;
      if ("error" in result) throw new Error(label + ": save request failed", { cause: result.error });
      const outcome = result.outcome;
      if (answer === "saved") {
        assert(outcome.status === "committed", label + ": did not replay the accepted save");
        assert.equal(outcome.revision, base + rev, label + ": different committed revision");
        const level = log.model.elements["formal-level-" + key];
        assert(level?.kind === "level", label + ": saved level is missing");
        assert.equal(level.name, "Test level " + key + " " + payload, label + ": different saved payload");
      } else {
        assert(outcome.status === "rejected", label + ": wrong payload was accepted");
        assert.equal(outcome.error.message, KEY_REUSED_MESSAGE, label + ": wrong refusal reason");
      }
      outcomes.delete(client);
    } else {
      throw new Error(label + ": unexpected second initial state");
    }
    await setImmediate();
    assert.equal(log.changesets.length, count, label + ": durable revision count differs from model");
    assert.equal(log.model.revision, base + count, label + ": durable head differs from model");
    assert.equal(log.outcomes.size, count, label + ": one durable answer per committed command");
    assert.equal(new Set(log.changesets.map(c => c.idempotencyKey)).size, count, label + ": duplicate durable key");
  }

  // At least the reply which is the subject of the witness must have settled.
  assert.equal(steps.at(-1)?.[0], "reply");
  // A trace may leave another client waiting. Break its connection like teardown
  // would, completing any controlled writes at the now-obsolete lease.
  const finalRevision = log.model.revision;
  const writes = log.writes;
  if (current.batches.length > 0) {
    await Sequencer.start(new PausedWrites(log));
    for (const batch of current.batches) {
      batch.release();
      await batch.done;
    }
  }
  for (const batch of previous?.batches ?? []) {
    batch.release();
    await batch.done;
  }
  for (const pending of [...detached, ...outcomes.values()]) {
    const result = await pending;
    if ("error" in result && !(result.error instanceof PipelineBrokenError)) {
      throw new Error("detached or unobserved request violated the replay contract", { cause: result.error });
    }
  }
  assert.equal(log.model.revision, finalRevision, "teardown added an actual revision");
  return { steps: steps.length, finalRevision: finalRevision - base, writes };
}

const file = process.argv[2];
if (!file || process.argv.length !== 3) throw new Error("usage: node --import tsx replay.mts <witness.json>");
installFirstPartyAddOns();
const schedule = trace.parse(JSON.parse(await readFile(file, "utf8")));
try {
  const result = await replay(schedule);
  process.stdout.write(JSON.stringify(result) + "\n");
} catch (error) {
  console.error(error);
  process.exitCode = 1;
}
