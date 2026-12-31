import type { PublishedComparison } from '@permitzip/bim-editor/editor/proposals/published-comparison';
import { parseReviewComparison } from './review-comparison';

/** A read-only note published for exactly one model or working copy revision. */
export interface ModelReview {
  /** Opaque, scoped to this publication and the current sign-in. Never display. */
  readonly detailKey?: string;
  readonly title: string;
  readonly firm: string;
  readonly summary: string;
  readonly revision: number;
}

export interface ModelReviewTarget {
  readonly userId: string;
  /** Non-secret ID of this browser sign-in, never the cookie or a token hash. */
  readonly sessionId: string;
  readonly modelId: string;
  /** Bare copy ID, or null for Main. */
  readonly branch: string | null;
  readonly revision: number;
}

/** A review provider may withhold the entire result without revealing why. */
export class ReviewAccessDenied extends Error {}

/** The host checks model access. The provider checks which reviews this person may read. */
export interface ModelReviewProvider {
  (target: ModelReviewTarget, contextVersion?: string): Promise<readonly ModelReview[]>;
  /** A single subscription for the whole authorized list, including cards without marks. */
  listWatch?: {
    read(target: ModelReviewTarget, contextVersion: string): Promise<ReviewList>;
    watch(target: ModelReviewTarget, contextVersion: string, listKey: string, signal: AbortSignal): Promise<Response>;
  };
  /** The provider must independently check the same publication as detail on every pulse. */
  watch?(target: ModelReviewTarget, contextVersion: string, detailKey: string, signal: AbortSignal): Promise<Response>;
  detail?(target: ModelReviewTarget, contextVersion: string, detailKey: string): Promise<ReviewDetail>;
  /**
   * Optional for hosts with live detail access. Reauthorize each operation on
   * the exact sign-in, firm, copy, revision and shared sheet. Bind a short-lived
   * confirmation to that scope and the previewed proposal. Only an explicit
   * submit may consume it, atomically with an idempotent response.
   * Await current() after any waits and before committing. Roll back unless
   * it returns true. This checks the original sign-in, model access, copy
   * and revision. The provider must still check firm and sheet permissions.
   */
  alternative?(
    target: ModelReviewTarget, input: ReviewAlternativeRequest, current: () => Promise<boolean>,
  ): Promise<ReviewAlternativeResponse>;
  /**
   * Optional for hosts that can publish a recorded review. Independently
   * authorize the current firm, review, recipients and exact preview. Before
   * committing, await current() as for alternative and roll back on refusal.
   */
  publication?(
    target: ModelReviewTarget, input: ReviewPublicationRequest, current: () => Promise<boolean>,
  ): Promise<ReviewPublicationResponse>;
  context?(target: ModelReviewTarget, selection?: ReviewSelection): Promise<ReviewContext>;
}

export class ReviewContextChanged extends Error {}

export interface ReviewSelection { readonly key: string; readonly version: string }
export interface ReviewContext {
  readonly version: string;
  readonly selected: string | null;
  readonly choices: readonly { readonly key: string; readonly name: string }[];
}

function opaque(value: unknown): string {
  if (typeof value !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(value)) throw new Error("Invalid review reference");
  return value;
}

export function parseReviewSelection(value: unknown): ReviewSelection {
  if (!value || typeof value !== "object" || !("key" in value) || !("version" in value) || Object.keys(value).length !== 2) {
    throw new Error("Choose a firm again");
  }
  return { key: opaque(value.key), version: opaque(value.version) };
}

function displayLabel(name: string): string {
  return name.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();
}

export function parseReviewContext(value: unknown): ReviewContext {
  if (!value || typeof value !== "object" || !("version" in value) || !("selected" in value) ||
      !("choices" in value) || !Array.isArray(value.choices) || value.choices.length > 200) throw new Error("Invalid review context");
  const keys = new Set<string>();
  const names = new Set<string>();
  const choices = Array.from(value.choices, (item: unknown) => {
    if (!item || typeof item !== "object" || !("key" in item) || !("name" in item)) throw new Error("Invalid firm");
    const key = opaque(item.key);
    const name = text(item.name, 160);
    const label = displayLabel(name);
    if (keys.has(key) || names.has(label)) throw new Error("Ambiguous firm");
    keys.add(key);
    names.add(label);
    return { key, name };
  });
  const selected = value.selected === null ? null : opaque(value.selected);
  if (selected !== null && !keys.has(selected)) throw new Error("Unknown firm");
  return { version: opaque(value.version), selected, choices };
}

function text(value: unknown, limit: number): string {
  if (typeof value !== "string" || value.length > limit || /[\p{Cc}\p{Cf}]/u.test(value)) {
    throw new Error("Invalid review text");
  }
  const visible = value.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim();
  if (!visible || /[a-f0-9]{8}(?:-?[a-f0-9]{4}){3}-?[a-f0-9]{12}/i.test(visible)) {
    throw new Error("Invalid review text");
  }
  return value.trim();
}

/** Shared by the browser and server. Never forward extra provider fields. */
export function parseModelReviews(value: unknown, withDetails = false): readonly ModelReview[] {
  if (!Array.isArray(value) || value.length > 50) throw new Error("Invalid review list");
  const keys = new Set<string>();
  return Array.from(value, (item: unknown) => {
    if (!item || typeof item !== "object" || !("title" in item) || !("firm" in item) ||
        !("summary" in item) || !("revision" in item) || typeof item.revision !== "number" ||
        !Number.isSafeInteger(item.revision) || item.revision < 0) throw new Error("Invalid review");
    const detailKey = withDetails && "detailKey" in item ? opaque(item.detailKey) : undefined;
    if (detailKey && keys.has(detailKey)) throw new Error("Ambiguous review");
    if (detailKey) keys.add(detailKey);
    return {
      ...(detailKey && { detailKey }),
      title: text(item.title, 160), firm: text(item.firm, 160), summary: text(item.summary, 2000),
      revision: item.revision,
    };
  });
}

export interface ReviewList {
  readonly reviews: readonly ModelReview[];
  readonly listKey?: string;
}

function listReference(value: unknown): string {
  const key = opaque(value);
  if (key.length !== 43) throw new Error("Invalid review list reference");
  return key;
}

export function parseReviewList(value: unknown): ReviewList {
  if (!value || typeof value !== "object" || !("reviews" in value)) throw new Error("Invalid review list");
  const reviews = parseModelReviews(value.reviews, true);
  if (!reviews.length) return { reviews };
  if (!("listKey" in value)) throw new Error("Missing review list reference");
  return { reviews, listKey: listReference(value.listKey) };
}

export interface ReviewListRequest {
  readonly listKey: string;
  readonly revision: number;
  readonly version: string;
}

export function parseReviewListRequest(value: unknown): ReviewListRequest {
  if (!value || typeof value !== "object" || !("listKey" in value) || !("revision" in value) ||
      !("version" in value) || Object.keys(value).length !== 3 || typeof value.revision !== "number" ||
      !Number.isSafeInteger(value.revision) || value.revision < 0) throw new Error("Invalid list request");
  return { listKey: listReference(value.listKey), revision: value.revision, version: opaque(value.version) };
}

export interface ReviewDetailRequest {
  readonly detailKey: string;
  readonly revision: number;
  readonly version: string;
}

export function parseReviewDetailRequest(value: unknown): ReviewDetailRequest {
  if (!value || typeof value !== "object" || !("detailKey" in value) || !("revision" in value) ||
      !("version" in value) || Object.keys(value).length !== 3 || typeof value.revision !== "number" ||
      !Number.isSafeInteger(value.revision) || value.revision < 0) throw new Error("Invalid review request");
  return { detailKey: opaque(value.detailKey), revision: value.revision, version: opaque(value.version) };
}

export interface ReviewDetail {
  /** Optional author-selected geometry. The provider must authorize it as part of this exact watched publication. */
  readonly comparison?: PublishedComparison;
  readonly detailKey: string;
  readonly revision: number;
  readonly sheet: { readonly name: string; readonly referenceSheetId?: string; readonly width: number; readonly height: number };
  readonly markups: readonly {
    readonly shape: "line" | "rect";
    readonly x1: number; readonly y1: number; readonly x2: number; readonly y2: number;
  }[];
}

function grid(value: unknown, maximum: number, minimum = 0): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error("Invalid markup coordinate");
  }
  return value;
}

/** Accept only bounded page geometry. Never forward files, URLs, styles or source markup. */
export function parseReviewDetail(value: unknown, expected: Pick<ReviewDetail, "detailKey" | "revision">): ReviewDetail {
  if (!value || typeof value !== "object" || !("detailKey" in value) || !("revision" in value) ||
      value.detailKey !== expected.detailKey || value.revision !== expected.revision) throw new ReviewContextChanged();
  if (!("sheet" in value) || !value.sheet || typeof value.sheet !== "object" || !("name" in value.sheet) ||
      !("width" in value.sheet) || !("height" in value.sheet) || !("markups" in value)) throw new Error("Invalid sheet");
  const width = grid(value.sheet.width, 1000, 1);
  const height = grid(value.sheet.height, 1000, 1);
  const markups = parseMarks(value.markups, width, height, false);
  // A reference names a sheet on the connected model only. Never accept a host image or URL.
  const reference = "referenceSheetId" in value.sheet ? { referenceSheetId: opaque(value.sheet.referenceSheetId) } : {};
  return { detailKey: value.detailKey, revision: value.revision, sheet: { name: text(value.sheet.name, 160), width, height, ...reference }, markups,
    ...("comparison" in value && value.comparison !== undefined ? { comparison: parseReviewComparison(value.comparison) } : {}) };
}

function parseMarks(value: unknown, width: number, height: number, strict: boolean): ReviewDetail["markups"] {
  if (!Array.isArray(value) || !value.length || value.length > 32) throw new Error("Invalid markups");
  return Array.from(value, (mark: unknown): ReviewDetail["markups"][number] => {
    if (!mark || typeof mark !== "object" || !("shape" in mark) || (mark.shape !== "line" && mark.shape !== "rect") ||
        !("x1" in mark) || !("y1" in mark) || !("x2" in mark) || !("y2" in mark)) throw new Error("Invalid markup");
    if (strict && Object.keys(mark).length !== 5) throw new Error("Unexpected markup field");
    const x1 = grid(mark.x1, width), y1 = grid(mark.y1, height), x2 = grid(mark.x2, width), y2 = grid(mark.y2, height);
    if (mark.shape === "rect" ? x1 === x2 || y1 === y2 : x1 === x2 && y1 === y2) throw new Error("Empty markup");
    return { shape: mark.shape, x1, y1, x2, y2 };
  });
}

export interface ReviewProposal {
  readonly summary: string;
  readonly markups: ReviewDetail["markups"];
}

export type ReviewAlternativeRequest = ReviewDetailRequest & (
  | { readonly method: "read" }
  | { readonly method: "preview"; readonly proposal: ReviewProposal }
  | { readonly method: "submit"; readonly proposal: ReviewProposal; readonly confirmation: string }
);

export type ReviewAlternativeResponse =
  | { readonly alternative: ReviewProposal | null }
  | { readonly proposal: ReviewProposal; readonly confirmation: string };

export function parseReviewProposal(value: unknown, sheet: Pick<ReviewDetail["sheet"], "width" | "height">): ReviewProposal {
  if (!value || typeof value !== "object" || !("summary" in value) || !("markups" in value) ||
      Object.keys(value).length !== 2) throw new Error("Invalid proposal");
  return {
    summary: text(value.summary, 2000),
    markups: parseMarks(value.markups, grid(sheet.width, 1000, 1), grid(sheet.height, 1000, 1), true),
  };
}

function confirmation(value: unknown): string {
  const key = opaque(value);
  if (key.length !== 43) throw new Error("Invalid confirmation");
  return key;
}

export function parseReviewAlternativeRequest(value: unknown): ReviewAlternativeRequest {
  if (!value || typeof value !== "object" || !("detailKey" in value) || !("revision" in value) ||
      !("version" in value) || !("method" in value)) throw new Error("Invalid response request");
  const { detailKey, revision, version, method } = value;
  const request = parseReviewDetailRequest({ detailKey, revision, version });
  const fields = Object.keys(value).length;
  if (method === "read" && fields === 4) return { ...request, method };
  if ("proposal" in value) {
    // Check the global grid before lookup and the actual sheet before dispatch.
    const proposal = parseReviewProposal(value.proposal, { width: 1000, height: 1000 });
    if (method === "preview" && fields === 5) return { ...request, method, proposal };
    if (method === "submit" && fields === 6 && "confirmation" in value) {
      return { ...request, method, proposal, confirmation: confirmation(value.confirmation) };
    }
  }
  throw new Error("Invalid response request");
}

/** Do not confirm a changed proposal or treat a missing receipt as success. */
export function parseReviewAlternativeResponse(
  value: unknown, input: ReviewAlternativeRequest, sheet: ReviewDetail["sheet"],
): ReviewAlternativeResponse {
  if (!value || typeof value !== "object") throw new Error("Missing response");
  if (input.method === "read" && "alternative" in value) {
    return { alternative: value.alternative === null ? null : parseReviewProposal(value.alternative, sheet) };
  }
  const expected = input.method !== "read" && parseReviewProposal(input.proposal, sheet);
  if (input.method === "preview" && "proposal" in value && "confirmation" in value) {
    const proposal = parseReviewProposal(value.proposal, sheet);
    if (JSON.stringify(proposal) !== JSON.stringify(expected)) throw new ReviewContextChanged();
    return { proposal, confirmation: confirmation(value.confirmation) };
  }
  if (input.method === "submit" && "alternative" in value) {
    const alternative = parseReviewProposal(value.alternative, sheet);
    if (JSON.stringify(alternative) !== JSON.stringify(expected)) throw new ReviewContextChanged();
    return { alternative };
  }
  throw new Error("Invalid response");
}

export type ReviewPublicationRequest =
  | { readonly method: "list"; readonly version: string }
  | { readonly method: "preview"; readonly version: string; readonly key: string; readonly revision: number; readonly previewComparison?: true }
  | { readonly method: "publish"; readonly version: string; readonly key: string; readonly revision: number; readonly confirmation: string; readonly includeComparison?: true };

export interface ReviewPublicationChoice {
  readonly key: string;
  readonly project: string;
  readonly title: string;
  readonly revision: number;
  readonly summary: string;
}

export type ReviewPublicationResponse =
  | { readonly choices: readonly ReviewPublicationChoice[] }
  | { readonly choice: ReviewPublicationChoice; readonly detail: ReviewDetail;
      readonly audience: readonly { readonly name: string; readonly invited: boolean }[]; readonly confirmation: string }
  | { readonly published: true };

export function parseReviewPublicationRequest(value: unknown): ReviewPublicationRequest {
  if (!value || typeof value !== "object" || !("method" in value) || !("version" in value)) throw new Error("Invalid publication");
  const version = opaque(value.version);
  const fields = Object.keys(value).length;
  if (value.method === "list" && fields === 2) return { method: "list", version };
  if ("key" in value && "revision" in value) {
    const key = confirmation(value.key);
    const revision = grid(value.revision, Number.MAX_SAFE_INTEGER);
    const previewComparison = "previewComparison" in value && value.previewComparison === true;
    if (value.method === "preview" && (fields === 4 || fields === 5 && previewComparison)) return { method: "preview", version, key, revision,
      ...(previewComparison ? { previewComparison: true as const } : {}) };
    const includeComparison = "includeComparison" in value && value.includeComparison === true;
    if (value.method === "publish" && (fields === 5 || fields === 6 && includeComparison) && "confirmation" in value) {
      return { method: "publish", version, key, revision, confirmation: confirmation(value.confirmation),
        ...(includeComparison ? { includeComparison: true as const } : {}) };
    }
  }
  throw new Error("Invalid publication");
}

function publicationChoice(value: unknown): ReviewPublicationChoice {
  if (!value || typeof value !== "object" || !("key" in value) || !("project" in value) || !("title" in value) ||
      !("revision" in value) || !("summary" in value)) throw new Error("Invalid recorded review");
  return {
    key: confirmation(value.key), project: text(value.project, 160), title: text(value.title, 160),
    revision: grid(value.revision, Number.MAX_SAFE_INTEGER), summary: text(value.summary, 2000),
  };
}

/** Keep the exact visible review and named audience. Never forward internal provider fields. */
export function parseReviewPublicationResponse(value: unknown, input: ReviewPublicationRequest): ReviewPublicationResponse {
  if (!value || typeof value !== "object") throw new Error("Missing publication");
  if (input.method === "list" && "choices" in value && Array.isArray(value.choices) && value.choices.length <= 12) {
    const keys = new Set<string>();
    const labels = new Set<string>();
    const choices = Array.from(value.choices, publicationChoice);
    for (const choice of choices) {
      const label = JSON.stringify([displayLabel(choice.project), displayLabel(choice.title), choice.revision, displayLabel(choice.summary)]);
      if (keys.has(choice.key) || labels.has(label)) throw new Error("Ambiguous review");
      keys.add(choice.key);
      labels.add(label);
    }
    return { choices };
  }
  if (input.method === "preview" && "choice" in value && "detail" in value && "confirmation" in value &&
      "audience" in value && Array.isArray(value.audience) && value.audience.length > 0 && value.audience.length <= 50) {
    const choice = publicationChoice(value.choice);
    if (choice.key !== input.key || choice.revision !== input.revision) throw new ReviewContextChanged();
    const detail = parseReviewDetail(value.detail, { detailKey: input.key, revision: input.revision });
    // A sheet-only caller cannot inspect native changes. Negotiate the existing
    // native preview explicitly; publication still requires separate consent.
    if (detail.comparison && input.previewComparison !== true) throw new ReviewContextChanged();
    const names = new Set<string>();
    const audience = Array.from(value.audience, (recipient: unknown) => {
      if (!recipient || typeof recipient !== "object" || !("name" in recipient) ||
          !("invited" in recipient) || typeof recipient.invited !== "boolean") throw new Error("Invalid recipient");
      const name = text(recipient.name, 160);
      const label = displayLabel(name);
      if (names.has(label)) throw new Error("Ambiguous recipient");
      names.add(label);
      return { name, invited: recipient.invited };
    });
    return { choice, detail, audience, confirmation: confirmation(value.confirmation) };
  }
  if (input.method === "publish" && "published" in value && value.published === true) return { published: true };
  throw new Error("Invalid publication");
}
