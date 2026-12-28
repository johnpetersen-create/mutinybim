import type { ChangeOrder } from "../change-orders/types";
import { constructionStages } from "../construction/members";
import { QUESTION_ANSWER_KIND, type QuestionAnswerElement } from "../questions/records";
import { elementsOfKind } from "../store";
import { divergencesIn, submittalsIn } from "../submittals/records";
import type { BimElement, ModelState } from "../types";
import type { Validity } from "../validity";
import { sheetsShowingElements, type SheetElementMatch } from "./coordination-trace";
import type { DocumentEvidenceAnchor } from "./document-evidence";
import {
  evidenceOfRecord,
  ISSUED_ARTIFACT_KIND,
  issuedArtifactsIn,
  linksOfRecord,
  privateNotesFor,
  publicNoteOf,
  type PartyPrivateNote,
  type RecordKind,
  type RecordLink,
} from "./record-bedrock";
import { recordValidityOf } from "../validity/record-reliance";
import { isDeterminationRecord, isRequirementStateRecord, isRuleRecordElement } from "./records";

/**
 * Unified Storybook & Project Decision Timeline (cross-trade, multi-firm, lineage-safe).
 *
 * Brings together every governed record kind in one chronological, party-safe,
 * bidirectionally linked stream — without breaking the commercial firewall:
 * - Engineering / Model-side records: `determination`, `requirement_state`,
 *   `question` (RFI), `submittal`, `divergence`, `construction_stage` (when
 *   linked/annotated), and `issued_artifact` (PE-sealed drawing sets, calcs,
 *   engineering reports).
 * - Optional host-supplied `changeOrders`: rendered explicitly with
 *   `commercial: true` and one-way citations back to triggering model records.
 *
 * Uses `elementsOfKind` only (zero full-model scans) and fail-closed party
 * note filtering (`readerPartyId`).
 */

export interface ResolvedRecordLink {
  readonly direction: "outgoing" | "incoming" | "shared_elements";
  readonly relation: string;
  readonly targetKind: RecordKind;
  readonly targetId: string;
  readonly targetTitle: string;
  readonly targetStatus?: string;
  readonly lineageId?: string;
  readonly note?: string;
}

export interface UnifiedStorybookEntry {
  readonly id: string;
  readonly kind: RecordKind;
  /** True ONLY for host Change Orders so UI & agents never blur engineering records with commercial orders. */
  readonly commercial: boolean;
  readonly numberOrKey: string;
  readonly title: string;
  readonly summary: string;
  readonly status: string;
  readonly author: string;
  readonly timestamp: string | null;
  readonly sortTimeMs: number;
  readonly lineageId?: string;
  readonly discipline?: string;
  readonly elementIds: readonly string[];
  readonly sheets: readonly SheetElementMatch[];
  readonly publicNote?: string;
  /** Fail-closed: empty unless `options.readerPartyId` matches the note's owning firm/party. */
  readonly privateNotes: readonly PartyPrivateNote[];
  readonly evidence: readonly DocumentEvidenceAnchor[];
  readonly links: readonly ResolvedRecordLink[];
  /** Incremental temporal validity (`Reliance`): `holds` vs `may_not_hold` when geometry or codes changed. */
  readonly validity?: Validity;
  readonly libraryTemplateRef?: { readonly id: string; readonly revision: number; readonly contentHash?: string };
  readonly artifactType?: "drawing_set" | "calculation" | "engineering_report";
  readonly contentDigest?: string;
  readonly licenceRef?: string;
}

export interface UnifiedStorybookOptions {
  /** Party/firm id for fail-closed `privateNotes` filtering (omit for strictly public external view). */
  readonly readerPartyId?: string | null;
  /** Include legacy unowned `privateNote` when `readerPartyId` is present. */
  readonly includeLegacyUnownedPrivateNotes?: boolean;
  /** Optional record-kind filter. */
  readonly kinds?: readonly RecordKind[];
  /** Optional element filter (keeps records touching any of these element ids). */
  readonly elementIds?: readonly string[];
  /** Include superseded determinations (default `true` for full history). */
  readonly includeSuperseded?: boolean;
  /** Include all 4D stages even without notes/links (default `false` so timeline stays high-signal). */
  readonly includeAllStages?: boolean;
  /** Optional host-managed Change Orders to weave into the view with one-way commercial citations. */
  readonly changeOrders?: readonly ChangeOrder[];
  /** Max entries returned (default `100`). */
  readonly limit?: number;
}

export interface UnifiedStorybookResult {
  readonly readerPartyId: string | null;
  readonly total: number;
  readonly countsByKind: Readonly<Record<string, number>>;
  readonly staleCount: number;
  readonly entries: readonly UnifiedStorybookEntry[];
}

function parseTimeMs(iso: string | null | undefined): number {
  if (!iso) return 0;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

function uniqueStrings(list: readonly (string | undefined)[]): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const s of list) {
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  return out;
}

interface RawNode {
  readonly id: string;
  readonly kind: RecordKind;
  readonly commercial: boolean;
  readonly numberOrKey: string;
  readonly title: string;
  readonly summary: string;
  readonly status: string;
  readonly author: string;
  readonly timestamp: string | null;
  readonly lineageId?: string;
  readonly discipline?: string;
  readonly elementIds: readonly string[];
  readonly publicNote?: string;
  readonly privateNotes: readonly PartyPrivateNote[];
  readonly evidence: readonly DocumentEvidenceAnchor[];
  readonly explicitLinks: readonly RecordLink[];
  readonly validity?: Validity;
  readonly libraryTemplateRef?: { readonly id: string; readonly revision: number; readonly contentHash?: string };
  readonly artifactType?: "drawing_set" | "calculation" | "engineering_report";
  readonly contentDigest?: string;
  readonly licenceRef?: string;
}

function safeValidity(model: ModelState, el: BimElement): Validity | undefined {
  try {
    return recordValidityOf(model, el.id) ?? undefined;
  } catch {
    return undefined;
  }
}

export function unifiedStorybook(model: ModelState, options: UnifiedStorybookOptions = {}): UnifiedStorybookResult {
  const readerPartyId = options.readerPartyId?.trim() || null;
  const includeLegacy = options.includeLegacyUnownedPrivateNotes === true;
  const includeSuperseded = options.includeSuperseded ?? true;
  const nodes: RawNode[] = [];
  const nodeById = new Map<string, RawNode>();

  const register = (n: RawNode) => {
    nodes.push(n);
    nodeById.set(n.id, n);
  };

  // 1. Determinations
  const dets = elementsOfKind(model.elements, "determination").filter(isDeterminationRecord);
  const supersededBy = new Map<string, string>();
  for (const d of dets) {
    if (d.determination.supersedes) supersededBy.set(d.determination.supersedes, d.id);
  }
  for (const d of dets) {
    const body = d.determination;
    const isSup = body.status === "superseded" || supersededBy.has(d.id);
    if (!includeSuperseded && isSup) continue;
    const elIds = uniqueStrings([body.subject.id, ...(body.inputs ?? []).map((i) => i.elementId)]);
    const explicitLinks: RecordLink[] = [...linksOfRecord(d)];
    if (body.supersedes) {
      explicitLinks.push({ target: { kind: "determination", id: body.supersedes }, relation: "supersedes", note: "Replaces earlier decision" });
    }
    register({
      id: d.id,
      kind: "determination",
      commercial: false,
      numberOrKey: body.key,
      title: body.title?.trim() || body.key.replace(/[._-]+/g, " "),
      summary: `${String(body.value)}${body.unit ? ` ${body.unit}` : ""} — ${body.reasoning}`,
      status: isSup ? "superseded" : body.status,
      author: body.decidedBy,
      timestamp: body.decidedAt ?? null,
      elementIds: elIds,
      publicNote: publicNoteOf(d),
      privateNotes: privateNotesFor(body, readerPartyId, { includeLegacyUnowned: includeLegacy }),
      evidence: evidenceOfRecord(d),
      explicitLinks,
      validity: body.reliance ? safeValidity(model, d) : undefined,
      libraryTemplateRef: body.libraryTemplateRef,
    });
  }

  // 2. Requirement States
  for (const r of elementsOfKind(model.elements, "requirement_state")) {
    if (!isRequirementStateRecord(r)) continue;
    const st = r.state;
    register({
      id: r.id,
      kind: "requirement_state",
      commercial: false,
      numberOrKey: st.requirementId,
      title: `Requirement ${st.status}: ${st.requirementId}`,
      summary: st.reason ?? `${st.status}${st.value !== undefined ? ` (${String(st.value)}${st.unit ? ` ${st.unit}` : ""})` : ""}`,
      status: st.status,
      author: st.by ?? "Reviewer",
      timestamp: st.at ?? null,
      elementIds: [],
      publicNote: publicNoteOf(r),
      privateNotes: privateNotesFor(st, readerPartyId, { includeLegacyUnowned: includeLegacy }),
      evidence: evidenceOfRecord(r),
      explicitLinks: linksOfRecord(r),
    });
  }

  // 2b. Local Code References & Project Code Studies (`rule` records)
  for (const r of elementsOfKind(model.elements, "rule")) {
    if (!isRuleRecordElement(r)) continue;
    const rule = r.rule;
    const citationLabel = `${rule.citation.instrument} ${rule.citation.edition} §${rule.citation.section}`;
    const anchorIds = uniqueStrings((rule.appliesAt?.anchors ?? []).map((a) => (a.id ? a.id : undefined)));
    register({
      id: r.id,
      kind: "rule",
      commercial: false,
      numberOrKey: citationLabel,
      title: rule.title,
      summary: rule.summary,
      status: rule.verification.status,
      author: rule.verification.by ?? rule.sourceRef?.provider ?? "Local Code Study",
      timestamp: rule.verification.at ?? rule.correctedAt ?? null,
      discipline: rule.discipline,
      elementIds: anchorIds,
      publicNote: publicNoteOf(r),
      privateNotes: privateNotesFor(rule, readerPartyId, { includeLegacyUnowned: includeLegacy }),
      evidence: evidenceOfRecord(r),
      explicitLinks: linksOfRecord(r),
    });
  }

  // 3. Questions / RFIs + fold in `question_answer` outcome links & reliance!
  const answersByQuestion = new Map<string, QuestionAnswerElement[]>();
  for (const qa of elementsOfKind(model.elements, QUESTION_ANSWER_KIND)) {
    if (!qa.answer?.questionId) continue;
    const list = answersByQuestion.get(qa.answer.questionId) ?? [];
    list.push(qa);
    answersByQuestion.set(qa.answer.questionId, list);
  }
  for (const q of elementsOfKind(model.elements, "question")) {
    const answers = answersByQuestion.get(q.id) ?? [];
    const explicitLinks: RecordLink[] = [...linksOfRecord(q)];
    let latestValidity: Validity | undefined;
    let latestAt: string | null = null;
    for (const ans of answers) {
      if (ans.answer.at && (!latestAt || ans.answer.at > latestAt)) latestAt = ans.answer.at;
      if (ans.answer.reliance) latestValidity = safeValidity(model, ans) ?? latestValidity;
      for (const ol of ans.answer.links ?? []) {
        if (ol.kind === "determination") {
          explicitLinks.push({ target: { kind: "determination", id: ol.ref }, relation: "resolves", note: `RFI answer outcome: ${ans.answer.outcome}` });
        }
      }
    }
    register({
      id: q.id,
      kind: "question",
      commercial: false,
      numberOrKey: q.number,
      title: `${q.number} — ${q.text.slice(0, 96)}${q.text.length > 96 ? "…" : ""}`,
      summary: q.answer ? `${q.text} — Answer: ${q.answer}` : q.text,
      status: q.status,
      author: q.askedBy ?? q.askOf,
      timestamp: latestAt,
      elementIds: uniqueStrings(q.anchor.elementIds),
      publicNote: publicNoteOf(q),
      privateNotes: privateNotesFor(q, readerPartyId, { includeLegacyUnowned: includeLegacy }),
      evidence: evidenceOfRecord(q),
      explicitLinks,
      validity: latestValidity,
    });
  }

  // 4. Submittals
  for (const s of submittalsIn(model.elements)) {
    const b = s.submittal;
    const elIds = uniqueStrings([
      ...(b.offeredFor.elementIds ?? []),
      ...b.items.flatMap((it) => it.offeredFor?.elementIds ?? []),
    ]);
    register({
      id: s.id,
      kind: "submittal",
      commercial: false,
      numberOrKey: `Rev ${b.revision}`,
      title: b.title,
      summary: b.review.notes ?? `${b.items.length} item(s) — ${b.review.state.replace(/_/g, " ")}`,
      status: b.review.state,
      author: b.review.reviewer ?? b.submittedBy ?? "Contractor",
      timestamp: b.review.at ?? null,
      lineageId: b.lineageId,
      elementIds: elIds,
      publicNote: publicNoteOf(s),
      privateNotes: privateNotesFor(b, readerPartyId, { includeLegacyUnowned: includeLegacy }),
      evidence: evidenceOfRecord(s),
      explicitLinks: linksOfRecord(s),
      validity: b.reliance ? safeValidity(model, s) : undefined,
    });
  }

  // 5. Divergences
  for (const dv of divergencesIn(model.elements)) {
    const b = dv.divergence;
    const explicitLinks: RecordLink[] = [...linksOfRecord(dv)];
    if (b.approvedProduct.submittalId) {
      explicitLinks.push({
        target: { kind: "submittal", id: b.approvedProduct.submittalId },
        relation: "diverges_from",
        note: `Approved substitution: ${b.approvedProduct.label}`,
      });
    }
    register({
      id: dv.id,
      kind: "divergence",
      commercial: false,
      numberOrKey: "Substitution",
      title: b.approvedProduct.label,
      summary: b.notes,
      status: "approved",
      author: b.approvedBy,
      timestamp: b.at,
      elementIds: uniqueStrings(b.designBasis.elementIds ?? []),
      publicNote: publicNoteOf(dv),
      privateNotes: privateNotesFor(b, readerPartyId, { includeLegacyUnowned: includeLegacy }),
      evidence: evidenceOfRecord(dv),
      explicitLinks,
      validity: b.reliance ? safeValidity(model, dv) : undefined,
    });
  }

  // 6. 4D Construction Stages (annotated/linked or all when requested)
  for (const st of constructionStages(model.elements)) {
    const b = st.stage;
    const ev = evidenceOfRecord(st);
    const links = linksOfRecord(st);
    const pNote = publicNoteOf(st);
    const priv = privateNotesFor(b, readerPartyId, { includeLegacyUnowned: includeLegacy });
    if (!options.includeAllStages && !pNote && priv.length === 0 && ev.length === 0 && links.length === 0) continue;
    register({
      id: st.id,
      kind: "construction_stage",
      commercial: false,
      numberOrKey: b.kind === "milestone" ? "Milestone" : `Stage ${b.order + 1}`,
      title: b.name,
      summary: `${b.plannedStart ?? "Unscheduled"}${b.plannedFinish && b.plannedFinish !== b.plannedStart ? ` → ${b.plannedFinish}` : ""}${b.percentComplete !== undefined ? ` (${b.percentComplete}%)` : ""}`,
      status: b.percentComplete === 100 ? "complete" : b.percentComplete && b.percentComplete > 0 ? "in_progress" : "planned",
      author: "Schedule",
      timestamp: b.plannedStart ?? null,
      elementIds: [],
      publicNote: pNote,
      privateNotes: priv,
      evidence: ev,
      explicitLinks: links,
      validity: b.reliance ? safeValidity(model, st) : undefined,
    });
  }

  // 7. Issued Record Deliverables (PE Sign-Off on Drawings, Calcs, Reports)
  for (const ia of issuedArtifactsIn(model)) {
    const a = ia.artifact;
    const explicitLinks: RecordLink[] = [...linksOfRecord(ia)];
    register({
      id: ia.id,
      kind: ISSUED_ARTIFACT_KIND,
      commercial: false,
      numberOrKey: a.issueNumber,
      title: a.title,
      summary: `${a.artifactType.replace(/_/g, " ")} sealed on ${a.lineageId}@r${a.revision} (${a.contentDigest.slice(0, 18)}…)`,
      status: "sealed",
      author: a.licenceRef ? `${a.sealedBy} (${a.licenceRef})` : a.sealedBy,
      timestamp: a.sealedAt,
      lineageId: a.lineageId,
      discipline: a.discipline,
      elementIds: uniqueStrings([...(a.sheetIds ?? []), ...(a.elementIds ?? [])]),
      publicNote: publicNoteOf(ia),
      privateNotes: privateNotesFor(a, readerPartyId, { includeLegacyUnowned: includeLegacy }),
      evidence: evidenceOfRecord(ia),
      explicitLinks,
      validity: a.reliance ? safeValidity(model, ia) : undefined,
      artifactType: a.artifactType,
      contentDigest: a.contentDigest,
      licenceRef: a.licenceRef,
    });
  }

  // 8. Optional Host Change Orders (strictly marked `commercial: true`, one-way citations only!)
  for (const co of options.changeOrders ?? []) {
    const targetWords =
      co.target.kind === "version_range"
        ? `Rev ${co.target.fromRevision} → ${co.target.toRevision}`
        : `Branch ${co.target.branchId}@r${co.target.branchHead}`;
    register({
      id: co.id,
      kind: "change_order",
      commercial: true,
      numberOrKey: "Change Order",
      title: co.title,
      summary: `${targetWords} · Addressee: ${co.addressee.label}${co.description ? ` — ${co.description}` : ""}`,
      status: co.status,
      author: co.openedBy,
      timestamp: co.openedAt,
      lineageId: co.target.kind === "branch" ? co.target.branchId : undefined,
      elementIds: [],
      publicNote: co.publicNote,
      privateNotes: privateNotesFor(co, readerPartyId, { includeLegacyUnowned: includeLegacy }),
      evidence: co.evidence ?? [],
      explicitLinks: co.citations ?? [],
    });
  }

  // Build reverse index (incoming links + shared-element overlap links)
  const incomingById = new Map<string, ResolvedRecordLink[]>();
  const byElement = new Map<string, RawNode[]>();
  for (const n of nodes) {
    for (const eid of n.elementIds) {
      const list = byElement.get(eid) ?? [];
      list.push(n);
      byElement.set(eid, list);
    }
    for (const l of n.explicitLinks) {
      const list = incomingById.get(l.target.id) ?? [];
      list.push({
        direction: "incoming",
        relation: l.relation,
        targetKind: n.kind,
        targetId: n.id,
        targetTitle: n.title,
        targetStatus: n.status,
        lineageId: n.lineageId,
        note: l.note,
      });
      incomingById.set(l.target.id, list);
    }
  }

  const kindFilter = options.kinds && options.kinds.length > 0 ? new Set<string>(options.kinds) : null;
  const elFilter = options.elementIds && options.elementIds.length > 0 ? new Set<string>(options.elementIds) : null;

  const entries: UnifiedStorybookEntry[] = [];
  const countsByKind: Record<string, number> = {};
  let staleCount = 0;

  for (const n of nodes) {
    if (kindFilter && !kindFilter.has(n.kind)) continue;
    if (elFilter && !n.elementIds.some((id) => elFilter.has(id))) continue;

    const resolvedLinks: ResolvedRecordLink[] = [];
    const seenLink = new Set<string>();
    const addLink = (rl: ResolvedRecordLink) => {
      const k = `${rl.direction}|${rl.relation}|${rl.targetKind}|${rl.targetId}`;
      if (seenLink.has(k) || rl.targetId === n.id) return;
      seenLink.add(k);
      resolvedLinks.push(rl);
    };

    for (const l of n.explicitLinks) {
      const target = nodeById.get(l.target.id);
      addLink({
        direction: "outgoing",
        relation: l.relation,
        targetKind: l.target.kind,
        targetId: l.target.id,
        targetTitle: target?.title ?? l.target.id,
        targetStatus: target?.status,
        lineageId: l.target.lineageId ?? target?.lineageId,
        note: l.note,
      });
    }
    for (const inc of incomingById.get(n.id) ?? []) addLink(inc);

    // Cross-record shared-element links (when two records govern the exact same model element)
    for (const eid of n.elementIds) {
      for (const peer of byElement.get(eid) ?? []) {
        if (peer.id === n.id || peer.commercial || n.commercial) continue;
        if (seenLink.has(`outgoing|relates_to|${peer.kind}|${peer.id}`)) continue;
        const alreadyExplicit = resolvedLinks.some((r) => r.targetId === peer.id);
        if (alreadyExplicit) continue;
        addLink({
          direction: "shared_elements",
          relation: "shared_element",
          targetKind: peer.kind,
          targetId: peer.id,
          targetTitle: peer.title,
          targetStatus: peer.status,
          lineageId: peer.lineageId,
        });
      }
    }

    const sheets = n.elementIds.length > 0 ? sheetsShowingElements(model, n.elementIds) : [];
    countsByKind[n.kind] = (countsByKind[n.kind] ?? 0) + 1;
    if (n.validity?.state === "may_not_hold") staleCount += 1;

    entries.push({
      id: n.id,
      kind: n.kind,
      commercial: n.commercial,
      numberOrKey: n.numberOrKey,
      title: n.title,
      summary: n.summary,
      status: n.status,
      author: n.author,
      timestamp: n.timestamp,
      sortTimeMs: parseTimeMs(n.timestamp),
      ...(n.lineageId ? { lineageId: n.lineageId } : {}),
      ...(n.discipline ? { discipline: n.discipline } : {}),
      elementIds: n.elementIds,
      sheets,
      ...(n.publicNote ? { publicNote: n.publicNote } : {}),
      privateNotes: n.privateNotes,
      evidence: n.evidence,
      links: resolvedLinks,
      ...(n.validity ? { validity: n.validity } : {}),
      ...(n.libraryTemplateRef ? { libraryTemplateRef: n.libraryTemplateRef } : {}),
      ...(n.artifactType ? { artifactType: n.artifactType } : {}),
      ...(n.contentDigest ? { contentDigest: n.contentDigest } : {}),
      ...(n.licenceRef ? { licenceRef: n.licenceRef } : {}),
    });
  }

  entries.sort((a, b) => b.sortTimeMs - a.sortTimeMs || a.kind.localeCompare(b.kind) || a.id.localeCompare(b.id));
  const limit = Math.max(1, options.limit ?? 100);
  return {
    readerPartyId,
    total: entries.length,
    countsByKind,
    staleCount,
    entries: entries.slice(0, limit),
  };
}
