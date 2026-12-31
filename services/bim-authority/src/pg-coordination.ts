// SPDX-License-Identifier: Apache-2.0
import { emptyCoordinationRecord, type ModelCoordinationRecord } from "@permitzip/bim-kernel";
import {
  applyAcknowledgeNotices,
  applyConfirmResolution,
  applyProposeResolution,
  applyRecordDependency,
  applyRecordModelCommit,
  applyReleaseAssignment,
  applyRemoveDependency,
  applyUpsertAssignment,
  type AcknowledgeNoticesInput,
  type ConfirmResolutionInput,
  type CoordinationStore,
  type ProposeResolutionInput,
  type RecordDependencyInput,
  type RecordModelCommitInput,
  type ReleaseAssignmentInput,
  type RemoveDependencyInput,
  type UpsertAssignmentInput,
} from "@permitzip/bim-sync";
import type postgres from "postgres";
import { toJson } from "./pg-json";
import type { Sql } from "./pg-store";

type Tx = postgres.TransactionSql;

function parseRecord(raw: unknown): ModelCoordinationRecord {
  if (!raw || typeof raw !== "object") return emptyCoordinationRecord();
  const obj = raw as Partial<ModelCoordinationRecord>;
  return {
    version: 1,
    nextSeq: typeof obj.nextSeq === "number" && Number.isInteger(obj.nextSeq) && obj.nextSeq >= 1 ? obj.nextSeq : 1,
    assignments: Array.isArray(obj.assignments) ? obj.assignments : [],
    dependencies: Array.isArray(obj.dependencies) ? obj.dependencies : [],
    notices: Array.isArray(obj.notices) ? obj.notices : [],
    proposals: Array.isArray(obj.proposals) ? obj.proposals : [],
    cursors: Array.isArray(obj.cursors) ? obj.cursors : [],
  };
}

/**
 * Postgres-backed model coordination store for `bim-authority` (#2793).
 * Uses row-level locking on `bim.model_coordination` so concurrent writers
 * across branches and machines serialize cleanly with monotonic sequence numbers.
 */
export class PgCoordinationStore implements CoordinationStore {
  constructor(
    private readonly sql: Sql,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async read(baseModelId: string): Promise<ModelCoordinationRecord> {
    const [row] = await this.sql<{ state: unknown }[]>`
      select state from bim.model_coordination where base_model_id = ${baseModelId}`;
    return row ? parseRecord(row.state) : emptyCoordinationRecord();
  }

  private async mutate<T>(
    baseModelId: string,
    fn: (record: ModelCoordinationRecord, now: string) => { readonly next: ModelCoordinationRecord; readonly result: T },
  ): Promise<T> {
    const now = this.now();
    let out!: T;
    await this.sql.begin(async (tx: Tx) => {
      await tx`
        insert into bim.model_coordination (base_model_id, state, updated_at)
        values (${baseModelId}, ${tx.json(toJson(emptyCoordinationRecord()))}, now())
        on conflict (base_model_id) do nothing`;
      const [row] = await tx<{ state: unknown }[]>`
        select state from bim.model_coordination where base_model_id = ${baseModelId} for update`;
      const current = row ? parseRecord(row.state) : emptyCoordinationRecord();
      const { next, result } = fn(current, now);
      if (next !== current) {
        await tx`
          update bim.model_coordination
          set state = ${tx.json(toJson(next))}, updated_at = now()
          where base_model_id = ${baseModelId}`;
      }
      out = result;
    });
    return out;
  }

  upsertAssignment(baseModelId: string, input: UpsertAssignmentInput) {
    return this.mutate(baseModelId, (record, now) => {
      const res = applyUpsertAssignment(record, input, now);
      return { next: res.next, result: { assignment: res.assignment, overlaps: res.overlaps } };
    });
  }

  releaseAssignment(baseModelId: string, input: ReleaseAssignmentInput) {
    return this.mutate(baseModelId, (record, now) => {
      const res = applyReleaseAssignment(record, input, now);
      return { next: res.next, result: res.assignment };
    });
  }

  recordDependency(baseModelId: string, input: RecordDependencyInput) {
    return this.mutate(baseModelId, (record, now) => {
      const res = applyRecordDependency(record, input, now);
      return { next: res.next, result: res.dependency };
    });
  }

  removeDependency(baseModelId: string, input: RemoveDependencyInput) {
    return this.mutate(baseModelId, (record, now) => {
      const next = applyRemoveDependency(record, input, now);
      return { next, result: undefined };
    });
  }

  acknowledgeNotices(baseModelId: string, input: AcknowledgeNoticesInput) {
    return this.mutate(baseModelId, (record, now) => {
      const res = applyAcknowledgeNotices(record, input, now);
      return { next: res.next, result: res.cursorSeq };
    });
  }

  proposeResolution(baseModelId: string, input: ProposeResolutionInput) {
    return this.mutate(baseModelId, (record, now) => {
      const res = applyProposeResolution(record, input, now);
      return { next: res.next, result: res.proposal };
    });
  }

  confirmResolution(baseModelId: string, input: ConfirmResolutionInput) {
    return this.mutate(baseModelId, (record, now) => {
      const res = applyConfirmResolution(record, input, now);
      return { next: res.next, result: res.proposal };
    });
  }

  recordModelCommit(baseModelId: string, input: RecordModelCommitInput) {
    return this.mutate(baseModelId, (record, now) => {
      const res = applyRecordModelCommit(record, input, now);
      return { next: res.next, result: { notices: res.notices, staleDependencyIds: res.staleDependencyIds } };
    });
  }
}
