// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { copyPlainData } from "../plain-data";
import { CONTENT_DIGEST_RE } from "../authorship/canonical";

/**
 * Contract milestones (#2347, first slice): which advance, delivery,
 * commissioning and acceptance milestones have their documents and a cited
 * accepted review. A document check, not a payment tool: it never creates an
 * invoice, marks a milestone complete or works out an amount.
 *
 * - **The plan** names a contract scope and, per milestone, its trigger, its
 *   share of the same scope in basis points, the decision that set it and the
 *   document slots it needs.
 * - **The register** lists the documents received per slot, each pinned by
 *   its digest, with an optional cited accept or reject review.
 * - **Observed digests** are optional. When a script supplies one for a
 *   document, review or decision and it differs from the pinned digest, the
 *   milestone reads `evidence_changed`.
 *
 * Status, first match wins: `evidence_changed`, `rejected`,
 * `documents_missing`, `awaiting_decision`, `accepted_evidence_recorded`.
 */

const label = z.string().min(1).max(240).refine((value) => value === value.trim() && !/\p{Cc}/u.test(value), "Use trimmed text without control characters");
const digest = z.string().regex(CONTENT_DIGEST_RE, "Pin a document by sha256, sha384 or sha512 digest");
// Newer evidence producers can add metadata. Return only the published
// citation and review fields, never unrelated fields from the register.
const cited = z.looseObject({ id: label, revision: label, digest, sourceLine: label.optional() })
  .transform(({ id, revision, digest, sourceLine }) => ({ id, revision, digest, ...(sourceLine === undefined ? {} : { sourceLine }) }));
const MAX_MILESTONES = 60;
const MAX_SLOTS = 12;
const MAX_ENTRIES = MAX_MILESTONES * MAX_SLOTS;
const MAX_OBSERVATIONS = 1 + MAX_MILESTONES + 2 * MAX_ENTRIES;
const date = z.iso.date();

export const MILESTONE_TRIGGERS = ["advance", "delivery", "commissioning", "acceptance"] as const;
export type MilestoneTrigger = (typeof MILESTONE_TRIGGERS)[number];

const milestoneSchema = z.looseObject({
  id: label,
  trigger: z.enum(MILESTONE_TRIGGERS),
  shareBasisPoints: z.number().int().min(0).max(10_000),
  decision: cited,
  documents: z.array(label).min(1).max(MAX_SLOTS),
});
const planSchema = z.looseObject({
  scopeId: label,
  contract: cited,
  milestones: z.array(milestoneSchema).min(1).max(MAX_MILESTONES),
});
const entrySchema = z.looseObject({
  milestoneId: label,
  slot: label,
  document: cited,
  receivedOn: date,
  review: z.looseObject({ decision: z.enum(["accepted", "rejected"]), on: date, source: cited })
    .transform(({ decision, on, source }) => ({ decision, on, source })).optional(),
});
const registerSchema = z.looseObject({ entries: z.array(entrySchema).max(MAX_ENTRIES) });
const observedSchema = z.array(z.looseObject({ id: label, revision: label, digest })).max(MAX_OBSERVATIONS);
// Unlike saved evidence records, the invocation has a closed set of options.
// A typo here would silently skip the evidence comparison.
const optionsSchema = z.strictObject({ observed: observedSchema.optional() });

export type MilestonePlan = z.input<typeof planSchema>;
export type MilestoneRegister = z.input<typeof registerSchema>;
export type MilestoneObservedDocument = z.input<typeof observedSchema>[number];
type Cited = z.output<typeof cited>;

export type MilestoneStatus = "evidence_changed" | "rejected" | "documents_missing" | "awaiting_decision" | "accepted_evidence_recorded";
export type MilestoneSlotStatus = "missing" | "received" | "accepted" | "rejected" | "changed";

export interface MilestoneSlotRow {
  readonly slot: string;
  readonly status: MilestoneSlotStatus;
  readonly document: Cited | null;
  readonly receivedOn: string | null;
  readonly review: { readonly decision: "accepted" | "rejected"; readonly on: string; readonly source: Cited } | null;
  /** What changed, when a supplied digest differs from the pinned one. */
  readonly changed: readonly string[];
}

export interface MilestoneRow {
  readonly id: string;
  readonly trigger: MilestoneTrigger;
  readonly shareBasisPoints: number;
  readonly decision: Cited;
  readonly status: MilestoneStatus;
  readonly documents: readonly MilestoneSlotRow[];
  readonly missing: readonly string[];
  readonly words: string;
  readonly invoiceCreated: false;
  readonly milestoneMarkedComplete: false;
  readonly amountWorkedOut: false;
}

export interface MilestoneReview {
  readonly scopeId: string;
  readonly contract: Cited;
  readonly rows: readonly MilestoneRow[];
  readonly shares: { readonly totalBasisPoints: number; readonly overScope: boolean; readonly words: string };
  readonly totals: { readonly milestones: number } & { readonly [status in MilestoneStatus]: number };
  /** Ids of supplied observations that name no document, review or decision in the plan or register. */
  readonly observedNotCited: readonly string[];
  readonly limits: readonly string[];
}

const STATUS_WORDS: Readonly<Record<MilestoneStatus, string>> = {
  evidence_changed: "A document no longer matches the digest it was recorded with",
  rejected: "A document was rejected",
  documents_missing: "Documents missing",
  awaiting_decision: "All documents received; a review is still to come",
  accepted_evidence_recorded: "Every document has an accepted review on record",
};

const docKey = (c: { id: string; revision: string }) => JSON.stringify([c.id, c.revision]);
const pct = (bp: number) => `${(bp / 100).toFixed(bp % 100 === 0 ? 0 : 2)} %`;

function parsed<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (!r.success) {
    const issue = r.error.issues[0];
    throw new Error(`The ${what} is not valid${issue ? ` at ${issue.path.join(".") || "its root"}: ${issue.message}` : ""}`);
  }
  return r.data;
}

/** Which contract milestones have their documents and an accepted review on record. Reads only. */
export function reviewContractMilestones(planInput: MilestonePlan, registerInput: MilestoneRegister, opts: { readonly observed?: readonly MilestoneObservedDocument[] } = {}): MilestoneReview {
  const plan = parsed(planSchema, planInput, "milestone plan");
  const register = parsed(registerSchema, registerInput, "document register");
  const options = copyPlainData(opts, () => { throw new Error("Give milestone options as a plain record with an optional observed list"); });
  const { observed = [] } = parsed(optionsSchema, options, "milestone options");

  const byId = new Map<string, z.output<typeof milestoneSchema>>();
  for (const m of plan.milestones) {
    if (byId.has(m.id)) throw new Error(`Two milestones are both ${m.id}`);
    if (new Set(m.documents).size !== m.documents.length) throw new Error(`Milestone ${m.id} names a document slot twice`);
    byId.set(m.id, m);
  }
  const seenDigest = new Map<string, string>();
  for (const o of observed) {
    if (seenDigest.has(docKey(o))) throw new Error(`Document ${o.id} revision ${o.revision} is observed twice`);
    seenDigest.set(docKey(o), o.digest);
  }
  const recorded = new Map<string, string>();
  const changedFrom = (c: Cited, what: string): string[] => {
    const key = docKey(c);
    const previous = recorded.get(key);
    if (previous !== undefined && previous !== c.digest) throw new Error(`Conflicting digests for ${c.id} revision ${c.revision}`);
    recorded.set(key, c.digest);
    const seen = seenDigest.get(key);
    return seen !== undefined && seen !== c.digest ? [`${what} ${c.id} revision ${c.revision} reads ${seen}, recorded as ${c.digest}`] : [];
  };

  const slots = new Map<string, z.output<typeof entrySchema>>();
  for (const e of register.entries) {
    const m = byId.get(e.milestoneId);
    if (!m) throw new Error(`The register names milestone ${e.milestoneId}, which the plan doesn't have`);
    if (!m.documents.includes(e.slot)) throw new Error(`Milestone ${e.milestoneId} needs no document called ${e.slot}`);
    const k = JSON.stringify([e.milestoneId, e.slot]);
    if (slots.has(k)) throw new Error(`The register lists ${e.slot} for ${e.milestoneId} twice`);
    if (e.review && e.review.on < e.receivedOn) throw new Error(`The review of ${e.slot} for ${e.milestoneId} is dated before the document was received`);
    slots.set(k, e);
  }

  const contractChanged = changedFrom(plan.contract, "Contract");
  const rows: MilestoneRow[] = plan.milestones.map((m) => {
    const decisionChanged = changedFrom(m.decision, "Decision");
    const documents: MilestoneSlotRow[] = m.documents.map((slot) => {
      const e = slots.get(JSON.stringify([m.id, slot]));
      if (!e) return { slot, status: "missing", document: null, receivedOn: null, review: null, changed: [] };
      const changed = [...changedFrom(e.document, "Document"), ...(e.review ? changedFrom(e.review.source, "Review") : [])];
      const status: MilestoneSlotStatus = changed.length > 0 ? "changed" : !e.review ? "received" : e.review.decision;
      return { slot, status, document: e.document, receivedOn: e.receivedOn, review: e.review ?? null, changed };
    });
    const missing = documents.filter((d) => d.status === "missing").map((d) => d.slot);
    const changed = [...contractChanged, ...decisionChanged, ...documents.flatMap((d) => d.changed)];
    const status: MilestoneStatus = changed.length > 0 ? "evidence_changed"
      : documents.some((d) => d.status === "rejected") ? "rejected"
      : missing.length > 0 ? "documents_missing"
      : documents.some((d) => d.status === "received") ? "awaiting_decision"
      : "accepted_evidence_recorded";
    const detail = status === "evidence_changed" ? changed.join("; ")
      : status === "rejected" ? `Rejected: ${documents.filter((d) => d.status === "rejected").map((d) => d.slot).join(", ")}`
      : status === "documents_missing" ? `Missing: ${missing.join(", ")}`
      : status === "awaiting_decision" ? `No review yet: ${documents.filter((d) => d.status === "received").map((d) => d.slot).join(", ")}`
      : `Accepted: ${documents.map((d) => d.slot).join(", ")}`;
    return {
      id: m.id, trigger: m.trigger, shareBasisPoints: m.shareBasisPoints, decision: m.decision, status, documents, missing,
      words: `${STATUS_WORDS[status]}. ${detail}. No invoice was created, no milestone was marked complete and no amount was worked out.`,
      invoiceCreated: false, milestoneMarkedComplete: false, amountWorkedOut: false,
    };
  });

  const totalBasisPoints = plan.milestones.reduce((sum, m) => sum + m.shareBasisPoints, 0);
  const overScope = totalBasisPoints > 10_000;
  const count = (s: MilestoneStatus) => rows.filter((r) => r.status === s).length;
  return {
    scopeId: plan.scopeId,
    contract: plan.contract,
    rows,
    shares: { totalBasisPoints, overScope, words: overScope ? `The shares add up to ${pct(totalBasisPoints)} of ${plan.scopeId}, more than the whole scope` : `The shares add up to ${pct(totalBasisPoints)} of ${plan.scopeId}` },
    totals: {
      milestones: rows.length,
      evidence_changed: count("evidence_changed"),
      rejected: count("rejected"),
      documents_missing: count("documents_missing"),
      awaiting_decision: count("awaiting_decision"),
      accepted_evidence_recorded: count("accepted_evidence_recorded"),
    },
    observedNotCited: observed.filter((o) => !recorded.has(docKey(o))).map((o) => `${o.id} revision ${o.revision}`),
    limits: [
      "A document check, not a payment tool: no invoice is created, no milestone is marked complete and no amount is worked out.",
      "A cited decision or review is a record someone made. This read does not check a signature or approve anything.",
      "Digests are compared only where a script supplies an observed digest for the same document and revision.",
    ],
  };
}
