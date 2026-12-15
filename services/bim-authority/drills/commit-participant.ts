/**
 * From services/bim-authority with initdb and pg_ctl on PATH, as a non-root user:
 *   node --import tsx --test drills/commit-participant.ts
 * The cluster accepts only a private local socket and is removed after the drill.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import postgres from "postgres";
import { DEFAULT_SETTINGS } from "@permitzip/bim-kernel";
import { Sequencer, StaleLeaseError } from "@permitzip/bim-sync";
import { PostgresCommitStore, type PgStoreOptions } from "../src/pg-store";

// The sequencer schedules a head read to finish point indexing after a save.
// Wait for it before closing the database, without racing an arbitrary delay.
class DrillStore extends PostgresCommitStore {
  readonly readAfterSave = Promise.withResolvers<void>();
  override async head() {
    const head = await super.head();
    if (head.revision > 0) this.readAfterSave.resolve();
    return head;
  }
}

test("host SQL and a new revision commit together or roll back together", { timeout: 60000 }, async t => {
  const dir = await mkdtemp("/tmp/commit-drill-");
  const data = join(dir, "data");
  let running = false;
  let closePool: (() => Promise<void>) | undefined;
  t.after(async () => {
    try {
      await closePool?.();
    } finally {
      if (running) execFileSync("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
      await rm(dir, { recursive: true, force: true });
    }
  });
  execFileSync("initdb", ["-D", data, "-U", "postgres", "--locale=C", "--encoding=UTF8", "--auth-host=reject", "--auth-local=trust"]);
  execFileSync("pg_ctl", ["-D", data, "-l", join(dir, "server.log"), "-o",
    `-k ${dir} -c listen_addresses='' -c unix_socket_permissions=0700`, "-w", "start"]);
  running = true;
  const sql = postgres({ host: dir, database: "postgres", user: "postgres", port: 5432, onnotice: () => {} });
  closePool = () => sql.end();
  const db = new URL("../db/", import.meta.url);
  const migrations = await readdir(new URL("migrations/", db));
  for (const path of ["local/00_plain_postgres_prelude.sql", "disposable/20261017000000_feasibility_identity_shim.sql",
    ...migrations.filter(file => file.endsWith(".sql")).sort().map(file => "migrations/" + file)]) {
    const source = await readFile(new URL(path, db), "utf8");
    await sql.begin(tx => tx.unsafe(source));
  }
  await sql`create table app_receipts (model_id text, revision bigint, change jsonb, answer jsonb, primary key (model_id, revision))`;
  const project = randomUUID();
  await sql`insert into public.projects(id, project_number, name) values (${project}, 'demo', 'Sample')`;
  const modelId = "sample";
  await sql`insert into bim.models(id, project_id, settings) values (${modelId}, ${project}, ${JSON.stringify(DEFAULT_SETTINGS)}::text::jsonb)`;
  const request = { actor: { kind: "human" as const, id: "editor", name: "Editor" }, baseRevision: 0,
    idempotencyKey: "sample-level", command: { type: "create_level" as const, levelId: "lobby", name: "Lobby", elevationMm: 0 } };
  const store = (beforeCommitWrite?: PgStoreOptions["beforeCommitWrite"], leaseTtlMs = 30000) =>
    new DrillStore(sql, { modelId, owner: randomUUID(), ownerMachine: null, leaseTtlMs, beforeCommitWrite });

  let calls = 0;
  const participate: NonNullable<PgStoreOptions["beforeCommitWrite"]> = (tx, event) => {
    const attempt = ++calls;
    if (attempt === 1) throw new Error("synchronous refusal");
    return (async () => {
      const { changeset, outcome } = event;
      assert.equal(event.modelId, modelId);
      assert.equal(changeset.idempotencyKey, request.idempotencyKey);
      // The host must see the original head, before either native insert.
      const receipt = await tx`insert into app_receipts
        select m.id, m.revision + 1, ${JSON.stringify(changeset)}::text::jsonb, ${JSON.stringify(outcome)}::text::jsonb
        from bim.models m where m.id=${event.modelId} and m.created_at::text=${event.epoch}
          and m.lease_owner=${event.owner} and m.lease_generation=${event.generation}
          and m.revision=${changeset.revision - 1}
          and not exists (select from bim.changesets where model_id=m.id)
          and not exists (select from bim.command_outcomes where model_id=m.id)
        returning revision::int`;
      assert.equal(receipt[0]?.revision, 1, "participant must run before the native write");
      if (attempt === 2) throw new Error("refused after insert");
      if (attempt === 3) {
        await tx`select pg_sleep(greatest(0,extract(epoch from lease_expires_at-clock_timestamp()))+0.01)
          from bim.models where id=${event.modelId}`;
      }
      // Deliberately mutate the event. Cached and published changes must stay intact.
      Object.assign(changeset.elements[0]!, { name: "Tampered" });
      Object.assign(outcome, { revision: 42 });
    })();
  };
  const writer = store(participate);
  const seq = await Sequencer.start(writer);
  assert.equal(seq.groupCommit(), false);
  const before = await writer.head();
  const term = writer.leaseTerm()!;
  assert.deepEqual(writer.decideLocal(term.generation, request.idempotencyKey, 0, () => assert.fail("unexpected local decision"),
    request.actor.id), { kind: "fallback", reason: "commit_participant" });
  await assert.rejects(writer.flush(term.generation, [{
    before, after: before, idempotencyKey: request.idempotencyKey, actorId: request.actor.id,
    outcome: { status: "rejected", error: { code: "forbidden", message: "Closed", elementIds: [] } },
  }]), /require a locked transaction/);
  let published = 0;
  seq.onCommit(() => published++);
  const unchanged = async (target: PostgresCommitStore) => {
    assert.equal(published, 0);
    assert.deepEqual(await target.head(), before);
    assert.deepEqual(await store().head(), before);
    assert.equal(await target.priorOutcome(request.idempotencyKey), null);
    assert.equal((await sql`select 1 from bim.changesets`).length, 0);
    assert.equal((await sql`select 1 from app_receipts`).length, 0);
  };
  for (const failure of [/synchronous refusal/, /refused after insert/]) {
    await assert.rejects(seq.submit(request), failure);
    await unchanged(writer);
  }
  await writer.releaseLease();
  const expiring = store(participate, 1500);
  const slow = await Sequencer.start(expiring);
  await assert.rejects(slow.submit(request), StaleLeaseError);
  assert.equal(calls, 3);
  await unchanged(expiring);

  const next = store(participate);
  const retry = await Sequencer.start(next);
  retry.onCommit(cs => {
    published++;
    assert.equal(Reflect.get(cs.elements[0]!, "name"), "Lobby");
  });
  const result = await retry.submit(request);
  assert.deepEqual(result, { status: "committed", revision: 1, rebased: false });
  await next.readAfterSave.promise;
  assert.deepEqual(await next.head(), await store().head());
  assert.deepEqual(await retry.submit(request), result);
  retry.setWriteGate(() => "Closed for edits");
  assert.equal((await retry.submit({ ...request, idempotencyKey: "refused-edit" })).status, "rejected");
  await next.releaseLease();
  const cold = store(participate);
  const restarted = await Sequencer.start(cold);
  assert.deepEqual(await restarted.submit(request), result);
  assert.equal(calls, 4);
  assert.equal(published, 1);
  assert.equal((await sql`select 1 from bim.changesets`).length, 1);
  assert.equal((await sql`select 1 from app_receipts`).length, 1);
  assert.equal((await sql`select 1 from app_receipts r
    join bim.changesets c on c.model_id=r.model_id and c.revision=r.revision
    join bim.command_outcomes o on o.model_id=c.model_id and o.idempotency_key=c.idempotency_key
    where c.body=r.change and o.outcome=r.answer`).length, 1);
  await cold.releaseLease();

  const normal = store();
  assert.equal((await Sequencer.start(normal)).groupCommit(), true);
  const serial = await Sequencer.start(normal, { enabled: false });
  await normal.headSnapshot();
  const second = await serial.submit({ ...request, baseRevision: 1, idempotencyKey: "sample-roof",
    command: { ...request.command, levelId: "roof", name: "Roof", elevationMm: 4000 } });
  assert.equal(second.status, "committed");
  await normal.readAfterSave.promise;
  assert.equal(normal.pathStats.fast_commit, 1);
  assert.equal((await sql`select 1 from app_receipts`).length, 1);
});
