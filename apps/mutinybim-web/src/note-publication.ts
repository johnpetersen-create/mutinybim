// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { z } from "zod";
import { canonicalJson, elementsOfKind, isDeterminationRecord, type Changeset, type ModelState } from "@permitzip/bim-kernel";
import type { LandingOutcome, PendingApproval } from "./assistant-approvals";
import type { Db, UserRow } from "./db";
import type { ModelStore } from "./models";
import type { Sequencer } from "@permitzip/bim-sync";

/** Only Main's publication operations, not a particular branch-host implementation. */
export interface NotePublicationModels extends Pick<ModelStore, "saveNow"> {
  host(modelId: string): Promise<{
    readonly main: { readonly sequencer: Pick<Sequencer, "head" | "changesSince" | "submit"> };
  }>;
}

/** Read only Main. Branch publication needs its own exact audience and delivery review. */
export interface PublishableNote {
  readonly id: string;
  readonly title: string;
  readonly privateNote: string;
  readonly publicNote: string | null;
  readonly revision: number;
  readonly digest: string;
}

const publication = z.object({
  format: z.literal("mutiny-note-publication/v1"),
  noteId: z.string().min(1).max(200),
  revision: z.number().int().min(0),
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  publicNote: z.string().min(1).max(1000),
}).strict();

function noteDigest(model: ModelState, id: string, version: number, privateNote: string): string {
  return createHash("sha256").update(canonicalJson({ model: model.modelId, revision: model.revision, id, version, privateNote })).digest("hex");
}

/** Start at the current generation. An untagged restore, older write or copied record never inherits a guess. */
function authoredNotes(model: ModelState, history: readonly Changeset[], accountId: string): readonly PublishableNote[] {
  const remaining = new Set<string>();
  for (const el of elementsOfKind(model.elements, "determination")) {
    if (isDeterminationRecord(el) && el.determination.privateNote && el.determination.status !== "superseded") remaining.add(el.id);
  }
  const eligible: PublishableNote[] = [];
  for (let i = history.length - 1; i >= 0 && remaining.size > 0; i--) {
    const cs = history[i];
    if (!cs || cs.revision > model.revision) continue;
    for (const el of cs.elements) {
      if (!remaining.has(el.id)) continue;
      const saved = model.elements[el.id];
      if (!isDeterminationRecord(saved)) continue;
      const { determination: body } = saved;
      if (!body.privateNote) continue;
      if (!isDeterminationRecord(el) || el.determination.privateNote !== body.privateNote) {
        remaining.delete(el.id);
        continue;
      }
      const before = cs.before?.[el.id];
      // An unchanged private note keeps its generation through an ordinary whole-record edit.
      if (before && isDeterminationRecord(before) && before.determination.privateNote === body.privateNote) continue;
      remaining.delete(el.id);
      const origin = cs.privateNoteOrigin;
      if (before !== null || !origin || origin.accountId !== accountId || !Array.isArray(origin.ids) || !origin.ids.includes(el.id)) continue;
      eligible.push({
        id: el.id, title: body.title ?? body.key, privateNote: body.privateNote, publicNote: body.publicNote ?? null,
        revision: model.revision, digest: noteDigest(model, el.id, saved.version, body.privateNote),
      });
    }
  }
  return eligible;
}

/** Verified authorship is necessary, not a bypass of the current hosted audience. */
export class NotePublication {
  constructor(private readonly db: Db, private readonly models: NotePublicationModels) {}

  async notes(modelId: string, accountId: string): Promise<readonly PublishableNote[]> {
    const found = await this.db.accessTo(accountId, modelId);
    if (found?.access !== "owner") return [];
    const { main } = await this.models.host(modelId);
    const head = await main.sequencer.head();
    return authoredNotes(head, await main.sequencer.changesSince(0), accountId);
  }

  async land(item: PendingApproval, person: UserRow): Promise<LandingOutcome | null> {
    const parsed = publication.safeParse(item.landing);
    if (!parsed.success) return null;
    const no = (words: string): LandingOutcome => ({ applied: false, words });
    const checked = parsed.data;
    const modelId = item.modelId;
    if (item.userId !== person.id || !/^[a-z0-9-]{8,64}$/.test(modelId)) return no("The reviewed note is not in this model's Main. Nothing changed.");
    const note = (await this.notes(modelId, person.id)).find(({ id }) => id === checked.noteId);
    if (!note || note.revision !== checked.revision || note.digest !== checked.digest) return no("You no longer own this note on its reviewed revision. Nothing changed. Review it again.");
    const { main } = await this.models.host(modelId);
    if ((await this.db.accessTo(person.id, modelId))?.access !== "owner") return no("You no longer own this model. Nothing changed.");
    // Exact revision and note are rechecked inside the sequencer decision, not just at the page.
    const result = await main.sequencer.submit({
      idempotencyKey: `note-publication-${item.id}`,
      baseRevision: checked.revision,
      actor: { id: person.id, name: person.display_name.slice(0, 80), kind: "human" },
      command: { type: "publish_private_note", determinationId: note.id, publicNote: checked.publicNote },
    }, { privateNotePublication: { revision: note.revision, privateNote: note.privateNote, publicNote: checked.publicNote } });
    if (result.status !== "committed") return no("The reviewed note did not publish. Nothing changed. Review the current revision again.");
    try {
      await this.models.saveNow(modelId);
    } catch {
      return no("The reviewed wording may already be visible, but the server could not confirm it was saved. Check the persisted model before retrying.");
    }
    return { applied: true, words: `Published the reviewed wording on Main at Rev ${result.revision}.` };
  }
}
