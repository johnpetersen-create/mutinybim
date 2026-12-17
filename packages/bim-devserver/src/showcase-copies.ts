// SPDX-License-Identifier: Apache-2.0
/**
 * Working copies on the Showcase Campus, so `npm run demo` shows sharing and
 * forking with real copies instead of an empty Copies list:
 *
 * - "MEP option: 2N CRAH study" is a private option (read: named only). The
 *   MEP engineer of record changes what CRAH-1 serves there; Main is untouched
 *   until the option is merged back.
 * - "GC busway coordination" is a coordination copy the general contractor
 *   uses to mark up the busway run without touching the design record.
 * - "Owner review (DD)" is a proposal copy with no edits: a clean view of the
 *   design record at the revision it was made from.
 * - "MEP test branch (carried into unified set)" is a finished test branch
 *   whose change was carried into the unified set. Sheet G-707 closes it with
 *   `branches.close` (#1244): it keeps its history and becomes read-only.
 * - "Unified construction set" is a branch of Main, and "Plumbing (condensate
 *   interface)" a branch started from it (#1339). Sheet G-708 merges the
 *   plumbing branch into the unified set with `branches.mergeInto`; Main only
 *   changes through the reviewed merge.
 *
 * Every copy pins its parent's revision. Notes, privacy and access rules are
 * the same as on a hosted model: the copies carry the Campus's party-scoped
 * notes, and the audience projection decides who reads them.
 */
import { forkLineage, lineageModelId, ROOT_LINEAGE_ID, type LineageRoleId } from "@permitzip/bim-kernel/lineages";
import { asRevision, type Command } from "@permitzip/bim-kernel";
import type { InMemoryBranchHost } from "@permitzip/bim-sync";
import { SHOWCASE_CLOSABLE_BRANCH, SHOWCASE_TRADE_BRANCH, SHOWCASE_UNIFIED_BRANCH } from "@permitzip/bim-first-party/seed";

export interface ShowcaseCopy {
  readonly name: string;
  readonly role: LineageRoleId;
  readonly party: string;
  readonly edits: readonly Command[];
  /** The copy it starts from, by name (absent: Main). Listed earlier in SHOWCASE_COPIES. */
  readonly parent?: string;
}

export const SHOWCASE_COPIES: readonly ShowcaseCopy[] = [
  {
    name: "MEP option: 2N CRAH study",
    role: "private_option",
    party: "firm:mep-eor",
    edits: [
      { type: "set_parameters", id: "dc-crah-1", scope: "instance", values: { serves: "Data Hall 01 (2N option, study only)" } } as Command,
      {
        type: "place_part",
        partId: "dc-crah-2n-opt",
        typeId: "showcase:dc-crah-unit@1",
        levelId: "L1",
        discipline: "mechanical",
        position: { x: Math.round(146 * 304.8), y: Math.round(69 * 304.8) },
        offsetMm: 0,
        rotationDeg: 0,
        mark: "CRAH-1S",
        values: { serves: "Data Hall 01 (2N redundant study)", chw_loop: "Secondary CHW" },
      } as Command,
    ],
  },
  {
    name: "GC busway coordination",
    role: "coordination",
    party: "firm:gc",
    edits: [{ type: "set_parameters", id: "dc-crah-1", scope: "instance", values: { chw_loop: "Primary CHW (GC: confirm hanger spacing at busway)" } } as Command],
  },
  { name: "Owner review (DD)", role: "proposal", party: "owner", edits: [] },
  {
    name: SHOWCASE_CLOSABLE_BRANCH,
    role: "coordination",
    party: "firm:mep-eor",
    edits: [{ type: "set_parameters", id: "dc-crah-1", scope: "instance", values: { serves: "Data Hall 01 (test: carried into the unified set)" } } as Command],
  },
  {
    name: SHOWCASE_UNIFIED_BRANCH,
    role: "proposal",
    party: "firm:mep-eor",
    edits: [{ type: "set_parameters", id: "dc-crah-1", scope: "instance", values: { serves: "Data Hall 01 (unified construction set)" } } as Command],
  },
  {
    name: SHOWCASE_TRADE_BRANCH,
    role: "proposal",
    party: "firm:mep-eor",
    parent: SHOWCASE_UNIFIED_BRANCH,
    edits: [{ type: "set_parameters", id: "dc-crah-1", scope: "instance", values: { chw_loop: "Primary CHW (condensate to floor sink, plumbing)" } } as Command],
  },
];

/** Creates the Showcase copies once. Returns each copy's model id (for logs and tests). */
export async function seedShowcaseCopies(host: InMemoryBranchHost, now: () => string = () => new Date().toISOString()): Promise<readonly { readonly name: string; readonly modelId: string; readonly revision: number }[]> {
  const head = await host.main.sequencer.head();
  const base = head.modelId;
  const rows = await host.registry.rows(base);
  const root = rows.find((r) => r.lineage.id === ROOT_LINEAGE_ID)?.lineage;
  if (!root) throw new Error("showcase copies: Main has no copy row");
  const made: { name: string; modelId: string; revision: number }[] = [];
  // Seed two milestone Saved Versions on Main so the branch & history graph displays real tags alongside branches.
  const existingVersions = await host.registry.versions(base);
  if (!existingVersions.some((v) => v.name === "DD Coordination Freeze")) {
    await host.registry.saveVersion({
      modelId: base,
      revision: Number(head.revision),
      name: "DD Coordination Freeze",
      savedBy: "Project Lead",
    });
  }
  for (const spec of SHOWCASE_COPIES) {
    if (rows.some((r) => r.lineage.name === spec.name)) continue;
    const createdBy = { provider: "showcase", subject: spec.party, kind: "person" as const, displayName: spec.party };
    const parentRow = spec.parent ? (await host.registry.rows(base)).find((r) => r.lineage.name === spec.parent) : undefined;
    if (spec.parent && !parentRow) throw new Error(`showcase copies: ${spec.name}'s parent ${spec.parent} is missing`);
    const parent = parentRow?.lineage ?? root;
    const parentRevision = parentRow ? (await (await host.open(lineageModelId(base, parentRow.lineage)))!.sequencer.head()).revision : head.revision;
    const { id: _pending, ...lineage } = forkLineage({
      id: "pending", parent, revision: parentRevision, parentHead: parentRevision,
      role: spec.role, name: spec.name, createdBy, createdAt: now(),
      owner: { party: spec.party },
    });
    const row = await host.registry.createCopy({ baseModelId: base, lineage, editScope: "named" });
    const modelId = lineageModelId(base, row.lineage);
    const served = await host.open(modelId);
    if (!served) throw new Error(`showcase copies: ${spec.name} did not open`);
    let revision: number = (await served.sequencer.head()).revision;
    for (const [i, command] of spec.edits.entries()) {
      const outcome = await served.sequencer.submit({
        idempotencyKey: `showcase-copy-${row.lineage.id}-${i}`,
        baseRevision: asRevision(revision),
        actor: { id: spec.party, name: spec.party, kind: "human" },
        clientSessionId: "showcase-seed",
        command,
      });
      if (outcome.status !== "committed") throw new Error(`showcase copies: ${spec.name} edit ${i + 1} was not saved (${outcome.error.message})`);
      revision = outcome.revision;
    }
    made.push({ name: spec.name, modelId, revision });
  }
  return made;
}
