// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { BimElement } from "@permitzip/bim-kernel";
import { lineageModelId } from "@permitzip/bim-kernel/lineages";
import { PgLineageStore } from "./lineages/store";
import { PgBranchRegistry } from "./pg-branches";
import type { Sql } from "./pg-store";

const element = z.looseObject({ id: z.string(), kind: z.string(), version: z.number() });
const valueRow = z.looseObject({
  id: z.string(),
  value: z.custom<BimElement>(v => element.safeParse(v).success).nullable(),
});

/**
 * A cold copy stores only its own writes. For each watched id, use the first
 * later edit's before value, or the current row if this copy wrote it. An
 * absent row after a write is a deletion. Only untouched ids walk to the
 * parent at the fork revision. Read the whole chain in one database snapshot.
 */
export async function storedCoordinationElements(sql: Sql, base: string, modelId: string, ids: readonly string[]) {
  return sql.begin("isolation level repeatable read read only", async tx => {
    const chain = await new PgLineageStore(tx, new PgBranchRegistry(tx)).chainOf(base, modelId);
    if (!chain) throw new Error("The coordination source is unavailable.");
    const found = new Map<string, BimElement | null>();
    let revision: number | undefined;
    for (const { lineage } of chain) {
      const wanted = ids.filter(id => !found.has(id));
      if (!wanted.length) break;
      const model = lineageModelId(base, lineage);
      const pin = lineage.parent?.revision;
      if (pin !== undefined && revision !== undefined && revision <= pin) continue;
      const [row] = await tx`select revision::text from bim.models where id = ${model}`;
      const head = Number(row?.revision);
      const at = revision ?? head;
      const from = pin ?? at;
      if (!Number.isSafeInteger(head) || at > head || from > at) throw new Error("The coordination revision is unavailable.");
      if (from < head) {
        const [history] = await tx`
          select count(*)::int as kept from bim.changesets
          where model_id = ${model} and revision > ${from} and revision <= ${head}
            and jsonb_typeof(body->'before') = 'object'`;
        if (history?.kept !== head - from) throw new Error("The coordination history is incomplete.");
      }
      const rows = await tx`
        with changes as materialized (
          select revision, body->'before' as prior from bim.changesets
          where model_id = ${model} and revision > ${from} and revision <= ${head}
            and (body->'before') ?| ${tx.array(wanted)}::text[]
        )
        select w.id, case when later.revision is not null then later.prior->w.id else e.body end as value
        from unnest(${tx.array(wanted)}::text[]) w(id)
        left join bim.elements e on e.model_id = ${model} and e.element_id = w.id
        left join lateral (
          select revision, prior from changes where revision > ${at} and prior ? w.id order by revision limit 1
        ) later on true
        where ${pin === undefined} or later.revision is not null or e.element_id is not null
          or exists (select 1 from changes where prior ? w.id)`;
      for (const raw of rows) {
        const parsed = valueRow.safeParse(raw);
        if (!parsed.success || (parsed.data.value && parsed.data.value.id !== parsed.data.id)) {
          throw new Error("Invalid element in the coordination history.");
        }
        found.set(parsed.data.id, parsed.data.value);
      }
      revision = pin;
    }
    return Object.fromEntries(found);
  });
}
