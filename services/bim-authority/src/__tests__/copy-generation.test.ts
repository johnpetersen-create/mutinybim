/** @jest-environment node */
import { DEFAULT_SETTINGS, asRevision, planCommit, type ModelState } from "@permitzip/bim-kernel";
import { PostgresCommitStore, type Sql } from "../pg-store";

jest.mock("postgres", () => ({ __esModule: true, default: jest.fn() }), { virtual: true });

const epoch = "2026-12-27 00:00:00.123456+00";
const model: ModelState = { modelId: "main~study", revision: asRevision(2), elements: {}, connections: [], settings: DEFAULT_SETTINGS };

it("PG store rotates the copy generation after a successful serialized branch replacement, not before its transaction lands", async () => {
  let fail = false;
  let branchRevision = 2;
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?").replace(/\s+/g, " ").trim();
    if (query.startsWith("select id, branch_state from bim.models")) return Promise.resolve([{ id: model.modelId, branch_state: "open" }]);
    if (query.startsWith("update bim.models set base_revision")) branchRevision = Number(values[1]);
    if (query.startsWith("select revision, created_at::text as epoch from bim.models")) return Promise.resolve([{ revision: String(branchRevision), epoch }]);
    return Promise.resolve([]);
  }) as unknown as Sql;
  Object.assign(sql, {
    begin: async (run: (tx: Sql) => Promise<void>) => { if (fail) throw new Error("rollback"); await run(sql); },
    json: (value: unknown) => value,
  });
  const opts = { modelId: model.modelId, owner: "authority", ownerMachine: null, leaseTtlMs: 10000,
    branch: { baseRevision: 0, base: { head: async () => model, changesSince: async () => [] } } };
  const store = new PostgresCommitStore(sql, opts);
  Object.assign(store, { cache: { model, epoch }, term: { owner: opts.owner, generation: 1, expiresAt: new Date(Date.now() + 60000) }, durable: 2, loaded: 2 });
  const before = await store.headSnapshot();
  expect(before.copyGeneration).toBeDefined();
  const replacement = { ...model, elements: {} };
  const input = { parentModelId: "main", newBaseRevision: 1, model: replacement, ownChangeset: null };
  fail = true;
  await expect(store.rebaseBranch(input)).rejects.toThrow("rollback");
  expect(store.copyGenerationFor(model)).toBe(before.copyGeneration);
  fail = false;
  await store.rebaseBranch(input);
  const after = await store.headSnapshot();
  expect(after.model.revision).toBe(before.model.revision);
  expect(after.epoch).toBe(before.epoch);
  expect(after.copyGeneration).not.toBe(before.copyGeneration);
  expect(store.copyGenerationFor(model)).toBeUndefined();
  expect(store.copyGenerationFor(replacement)).toBe(after.copyGeneration);
  // Reopening the same DB row deliberately changes the per-owner token.
  const reopened = new PostgresCommitStore(sql, opts);
  Object.assign(reopened, { cache: { model: replacement, epoch } });
  expect((await reopened.headSnapshot()).copyGeneration).not.toBe(after.copyGeneration);
});


it("PG cached decision keeps the generation through an ordinary commit", async () => {
  const store = new PostgresCommitStore({} as Sql, { modelId: model.modelId, owner: "authority", ownerMachine: null, leaseTtlMs: 10000 });
  Object.assign(store, { cache: { model, epoch }, term: { owner: "authority", generation: 1, expiresAt: new Date(Date.now() + 60000) }, durable: 2, loaded: 2 });
  const generation = store.copyGenerationFor(model);
  if (!generation) throw new Error("Missing generation");
  const actor = { kind: "human" as const, id: "A", name: "A" };
  const result = store.decideLocal(1, "normal-save", model.revision, (head, since) =>
    planCommit(head, since, { actor, idempotencyKey: "normal-save", baseRevision: model.revision, command: { type: "batch_edits", expectedRevision: model.revision, exactCopy: { generation }, commands: [{ type: "create_level", levelId: "new", name: "new", elevationMm: 0 }] } },
      undefined, since, { copyGeneration: store.copyGenerationFor(head) }), actor.id);
  expect(result.kind).toBe("decided");
  expect((await store.headSnapshot()).copyGeneration).toBe(generation);
  expect((await store.headSnapshot()).model.revision).toBe(3);
});

it("PG rebaseBranch retires replaced branch saved_versions and their version history_pins inside the transaction without touching other models (#3219 / #2353)", async () => {
  const statements: { query: string; values: unknown[] }[] = [];
  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const query = strings.join("?").replace(/\s+/g, " ").trim();
    statements.push({ query, values });
    if (query.startsWith("select id, branch_state from bim.models")) return Promise.resolve([{ id: model.modelId, branch_state: "open" }]);
    return Promise.resolve([]);
  }) as unknown as Sql;
  Object.assign(sql, {
    begin: async (run: (tx: Sql) => Promise<void>) => { await run(sql); },
    json: (value: unknown) => value,
  });
  const opts = {
    modelId: model.modelId,
    owner: "authority",
    ownerMachine: null,
    leaseTtlMs: 10000,
    branch: { baseRevision: 5, base: { head: async () => model, changesSince: async () => [] } },
  };
  const store = new PostgresCommitStore(sql, opts);
  Object.assign(store, { cache: { model, epoch }, term: { owner: opts.owner, generation: 1, expiresAt: new Date(Date.now() + 60000) }, durable: 2, loaded: 2 });
  await store.rebaseBranch({ parentModelId: "main", newBaseRevision: 7, model: { ...model, revision: asRevision(8) }, ownChangeset: null });

  const retire = statements.find((s) => s.query.includes("delete from bim.saved_versions"));
  expect(retire).toBeDefined();
  expect(retire!.query).toContain("delete from bim.history_pins where model_id = ?");
  expect(retire!.query).toContain("pinned_by in (select 'version:' || version_id::text from replaced)");
  // Scoped strictly to this branch's modelId and old baseRevision (5), never Main or sibling branches.
  expect(retire!.values).toEqual([model.modelId, 5, model.modelId, "main", model.modelId]);
});
