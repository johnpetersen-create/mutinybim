/**
 * @jest-environment node
 *
 * Regression test for GHSA-g8jw-8r3m-gc39 Item 6:
 * With group commit enabled, recording a refusal-only run (zero changesets written)
 * on a merged or closed branch must omit the `branch_state in ('open', 'merge_proposed')`
 * guard so recording the refusal succeeds instead of updating 0 rows and throwing
 * `PipelineBrokenError` (`stale_lease_on_write`), which retires the model for everyone.
 * Meanwhile, a run that DOES write a changeset must keep the `takesEdits` guard so no
 * changeset can ever land on a merged or closed branch.
 */
import {
  DEFAULT_SETTINGS,
  commandSchema,
  planCommit,
  withUpgradePolicy,
  type Changeset,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PipelineBrokenError, type DecidedCommit } from "@permitzip/bim-sync";
import { PostgresCommitStore, type Sql } from "../pg-store";

jest.mock("postgres", () => ({ __esModule: true, default: jest.fn() }), { virtual: true });

const NOW = () => "2026-12-07T00:00:00.000Z";
const EPOCH = "2026-12-07 00:00:00+00";
const ACTOR = { id: "user-1", name: "User", kind: "human" as const };

type BranchState = "open" | "merge_proposed" | "merged" | "closed";

function makeModel(modelId: string, revision = 1): ModelState {
  return { modelId, revision: revision as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function makeChangeset(head: ModelState, key: string): { model: ModelState; changeset: Changeset } {
  const decision = withUpgradePolicy(() => true, () =>
    planCommit(
      head,
      [],
      {
        idempotencyKey: key,
        baseRevision: head.revision,
        actor: ACTOR,
        command: commandSchema.parse({ type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 }),
        clientSessionId: "s",
      },
      NOW,
      [],
    ),
  );
  if (!decision.ok) throw new Error(decision.error.message);
  return { model: decision.model, changeset: decision.changeset };
}

function fakeBranchPg(branchState: BranchState) {
  const recordedAnswers: unknown[] = [];
  const writeRunSawTakesEdits: boolean[] = [];

  const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim().toLowerCase();

    if (
      text === "" ||
      text === "guard" ||
      text === "fence" ||
      text === ", patch" ||
      text === ", r->'p'" ||
      text.startsWith("and (m.branch_state") ||
      text.startsWith("insert into bim.connections")
    ) {
      return { __fragment: text };
    }

    if (text.includes("with guard as") && text.includes("insert into bim.command_outcomes")) {
      const hasTakesEditsGuard = values.some(
        (v) => typeof v === "object" && v !== null && "__fragment" in v && String((v as { __fragment: string }).__fragment).includes("m.branch_state"),
      );
      writeRunSawTakesEdits.push(hasTakesEditsGuard);

      const takesEditsAllowed = branchState === "open" || branchState === "merge_proposed";
      if (hasTakesEditsGuard && !takesEditsAllowed) {
        return Promise.resolve([{ applied: "0" }]);
      }

      const jsonValues = values.filter((v): v is { readonly __json: unknown } => typeof v === "object" && v !== null && "__json" in v);
      const answers = (jsonValues.at(-1)?.__json ?? []) as unknown[];
      recordedAnswers.push(...answers);
      return Promise.resolve([{ applied: "1" }]);
    }

    if (text.includes("from bim.models m where m.id =") && text.includes("as answered")) {
      return Promise.resolve([{ revision: "1", answered: false }]);
    }

    return Promise.reject(new Error(`unexpected query: ${text.slice(0, 120)}`));
  }) as unknown as Sql;

  Object.assign(sql, {
    json: (value: unknown) => ({ __json: value }),
    array: (value: unknown[]) => value,
  });

  return { sql, recordedAnswers, writeRunSawTakesEdits };
}

type StoreInternals = {
  term: { owner: string; generation: number; expiresAt: Date };
  cache: { model: ModelState; epoch: string } | null;
  durable: number;
  loaded: number;
  storage: { branches: boolean; changesetPatch: boolean };
};

describe("pg-store group-commit refusals on merged or closed branches (GHSA Item 6)", () => {
  it.each<BranchState>(["merged", "closed"])(
    "flushes a refusal-only run on a %s branch without tripping takesEdits or PipelineBrokenError",
    async (branchState) => {
      const { sql, recordedAnswers, writeRunSawTakesEdits } = fakeBranchPg(branchState);
      const store = new PostgresCommitStore(sql, { modelId: "br-1", owner: "test", ownerMachine: null, leaseTtlMs: 60_000 });
      const head = makeModel("br-1", 1);
      const internals = store as unknown as StoreInternals;
      internals.term = { owner: "auth-1", generation: 1, expiresAt: new Date(Date.now() + 60_000) };
      internals.cache = { model: head, epoch: EPOCH };
      internals.durable = 1;
      internals.loaded = 1;
      internals.storage = { branches: true, changesetPatch: false };

      const refusedCommit: DecidedCommit = {
        idempotencyKey: "refused-on-closed-1",
        actorId: ACTOR.id,
        outcome: { status: "rejected", error: { code: "forbidden", message: "This branch is closed.", elementIds: [] } },
        before: head,
        after: head,
      };

      await expect(store.flush(1, [refusedCommit])).resolves.toBeUndefined();
      expect(writeRunSawTakesEdits).toEqual([false]);
      expect(recordedAnswers).toHaveLength(1);
    },
  );

  it("still enforces takesEdits when a group-commit run writes a changeset to a merged branch", async () => {
    const { sql, recordedAnswers, writeRunSawTakesEdits } = fakeBranchPg("merged");
    const store = new PostgresCommitStore(sql, { modelId: "br-1", owner: "test", ownerMachine: null, leaseTtlMs: 60_000 });
    const head = makeModel("br-1", 1);
    const { model: next, changeset } = makeChangeset(head, "write-on-merged-1");
    const internals = store as unknown as StoreInternals;
    internals.term = { owner: "auth-1", generation: 1, expiresAt: new Date(Date.now() + 60_000) };
    internals.cache = { model: next, epoch: EPOCH };
    internals.durable = 1;
    internals.loaded = 1;
    internals.storage = { branches: true, changesetPatch: false };

    const writeCommit: DecidedCommit = {
      idempotencyKey: "write-on-merged-1",
      actorId: ACTOR.id,
      outcome: { status: "committed", revision: changeset.revision, rebased: false },
      changeset,
      before: head,
      after: next,
    };

    await expect(store.flush(1, [writeCommit])).rejects.toBeInstanceOf(PipelineBrokenError);
    expect(writeRunSawTakesEdits).toEqual([true]);
    expect(recordedAnswers).toHaveLength(0);
  });
});
