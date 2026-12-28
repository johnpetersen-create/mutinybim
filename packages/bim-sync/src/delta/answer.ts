import { ForkHistoryError, deltaDigest, quantityDeltaFromReads, readForQuantityDelta, type BranchRef, type EndReader, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks, type ModelPackState } from "@permitzip/bim-kernel/packs";
import { idsChangedBetween, idsChangedMainVsBranch, type HistoryReader } from "../branches/history";
import { QUANTITY_DELTA_MAX_CHANGED, QUANTITY_DELTA_WORDS, quantityDeltaRequestSchema, type QuantityDeltaServerMessage } from "./messages";

/** What one session answers a delta read from (lane B's readers). */
export interface QuantityDeltaDeps {
  /** This session's model history (on a branch: `branchHistory`). */
  readonly history: HistoryReader;
  /** On a branch: Main's history. */
  readonly main?: HistoryReader;
  /** On a branch: its record. */
  readonly branch?: Pick<BranchRef, "baseRevision"> | null;
  /** This model's head elements, when the server has them in memory. Without them, elements that only read a changed one (a type's instances) are missed. */
  readonly headNow?: ModelState["elements"];
  /**
   * The model this session is on (its id, settings and records): its add-ons'
   * measure rules and classes measure the delta. Without it only the built-in
   * rules do, and an add-on's elements are measured as a plain kind or missed.
   */
  readonly model?: ModelPackState;
}

/** Answers one `quantity_delta` message, or null when `raw` isn't one. */
export async function answerQuantityDelta(raw: unknown, deps: QuantityDeltaDeps): Promise<QuantityDeltaServerMessage | null> {
  const parsed = quantityDeltaRequestSchema.safeParse(raw);
  if (!parsed.success) return null;
  const msg = parsed.data;
  const { requestId } = msg;
  const refuse = (reason: string): QuantityDeltaServerMessage => ({ type: "quantity_delta_refused", requestId, reason });
  try {
    const toRevision = msg.to === "head" ? await deps.history.headRevision() : msg.to;
    let fromRevision: number;
    let fromMain = false;
    let changed: string[];
    let read: EndReader;
    let laterChanged: readonly string[] = [];
    if (typeof msg.from === "number") {
      fromRevision = msg.from;
      if (fromRevision > toRevision) return refuse(QUANTITY_DELTA_WORDS.backwards);
      changed = await idsChangedBetween(deps.history, fromRevision, toRevision);
      read = (end, ids) => deps.history.elementsAt(end === "from" ? fromRevision : toRevision, ids);
      const head = await deps.history.headRevision();
      if (toRevision < head) laterChanged = await idsChangedBetween(deps.history, toRevision, head);
    } else {
      const main = deps.main;
      const branch = deps.branch;
      if (!main || !branch) return refuse(QUANTITY_DELTA_WORDS.notOnBranch);
      fromMain = true;
      fromRevision = msg.from.revision === "head" ? await main.headRevision() : msg.from.revision;
      changed = await idsChangedMainVsBranch(branch, deps.history, main, fromRevision);
      read = (end, ids) => (end === "from" ? main.elementsAt(fromRevision, ids) : deps.history.elementsAt(toRevision, ids));
    }
    if (changed.length > QUANTITY_DELTA_MAX_CHANGED) return refuse(QUANTITY_DELTA_WORDS.tooMany(changed.length));
    // Main vs a branch: an element either end holds unchanged on both sides is in the branch head (`headNow`).
    const reads = await readForQuantityDelta(changed, read, { headNow: deps.headNow, laterChanged });
    const measure = () => quantityDeltaFromReads(reads, changed, { system: msg.system, all: msg.all });
    // The pack scope is synchronous: entered here, after the last await.
    const deltas = deps.model ? withModelStatePacks(deps.model, measure) : measure();
    return { type: "quantity_delta_result", requestId, fromRevision, fromMain, toRevision, changedCount: changed.length, deltas, digest: deltaDigest(deltas) };
  } catch (err) {
    if (err instanceof ForkHistoryError) return refuse(err.message);
    console.error("[bim-sync] quantity delta failed", { requestId, err });
    return refuse(QUANTITY_DELTA_WORDS.failed);
  }
}
