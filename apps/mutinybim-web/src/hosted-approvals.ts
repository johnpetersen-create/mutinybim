import { z } from "zod";
import { BODY_LIMIT } from "./body-limit";

/** Optional human checkpoints supplied by a trusted host. No public approval rules live here. */
export interface HostedApprovalTarget { readonly userId: string; readonly sessionId: string }
export interface HostedApprovalCard { readonly id: string; readonly title: string; readonly summary: string }
export interface HostedApprovalSubmission {
  readonly action: string;
  readonly operationId: string;
  readonly confirmation?: string;
  readonly selection?: string;
}
/** Optional visual summary. Only an admitted editor receives element references. They never authorize form inputs. */
export interface HostedReview {
  readonly title: string;
  readonly reason: string;
  readonly location: string;
  readonly project: string;
  readonly firm: string;
  readonly effect: string;
  readonly status: string;
  readonly request?: { readonly note: string; readonly revision: string };
  readonly mainRevision: number;
  readonly sheet?: { readonly id: string; readonly number: string; readonly name: string };
  readonly groups: readonly { readonly label: string; readonly state?: string; readonly items: readonly {
    readonly id: string; readonly kind: "change" | "note"; readonly title: string; readonly reason?: string;
  }[] }[];
}
export interface HostedApprovalDetail extends HostedApprovalCard {
  readonly review?: HostedReview;
  readonly model?: { readonly id: string; readonly name: string; readonly branchId?: string; readonly revision: number };
  readonly facts: readonly { readonly label: string; readonly value: string }[];
  readonly actions: readonly {
    readonly key: string; readonly label: string; readonly operationId: string;
    /** Opaque, purpose-separated host selector, bound to this human and exact pending action. */
    readonly confirmation: string;
    readonly choices?: readonly { readonly key: string; readonly label: string }[];
  }[];
  readonly outcome?: string;
}
export interface HostedApprovalPage {
  readonly items: readonly HostedApprovalCard[];
  /** Public navigation token. Never put a credential or a permission in this URL. */
  readonly next?: string;
}
export interface HostedApprovalProvider {
  list(target: HostedApprovalTarget): Promise<readonly HostedApprovalCard[]>;
  /** If supplied, replaces list on Approvals. Reauthorize every page for target. */
  listPage?(target: HostedApprovalTarget, after?: string): Promise<HostedApprovalPage>;
  read(target: HostedApprovalTarget, id: string): Promise<HostedApprovalDetail | null>;
  /** Reauthorize the live session and exact action inside the decision transaction.
   * Replaying the same operation must not repeat a decision. Reject changed inputs. */
  act(target: HostedApprovalTarget, id: string, submission: HostedApprovalSubmission): Promise<HostedApprovalDetail | null>;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const id = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,159}$/;
function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid checkpoint");
  return value as Record<string, unknown>;
}
function text(value: unknown, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) throw new Error("Invalid checkpoint text");
  return value;
}
function identifier(value: unknown): string {
  const result = text(value, 160);
  if (!id.test(result)) throw new Error("Invalid checkpoint identifier");
  return result;
}
function operation(value: unknown): string {
  const result = text(value, 36);
  if (!uuid.test(result)) throw new Error("Invalid checkpoint operation");
  return result;
}
function array(value: unknown, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error("Invalid checkpoint list");
  return value;
}
function card(value: unknown): HostedApprovalCard {
  const item = object(value);
  return { id: operation(item.id), title: text(item.title, 160), summary: text(item.summary, 2000) };
}
export function parseHostedApprovalList(value: unknown): HostedApprovalCard[] {
  const items = array(value, 24).map(card);
  if (new Set(items.map(item => item.id)).size !== items.length) throw new Error("Duplicate checkpoint");
  return items;
}
const cursor = z.string().regex(/^[a-zA-Z0-9_-]{1,160}$/);
const pageSchema = z.looseObject({ items: z.array(z.unknown()).max(24), next: cursor.optional() });

export function approvalPosition(params: URLSearchParams) {
  return z.array(cursor).max(1).safeParse(params.getAll("after"));
}

export function parseHostedApprovalPage(value: unknown, after?: string): HostedApprovalPage {
  const page = pageSchema.safeParse(value);
  if (!page.success || (page.data.next && (page.data.next === after || !page.data.items.length))) {
    throw new Error("Invalid checkpoint page");
  }
  const items = parseHostedApprovalList(page.data.items);
  return page.data.next ? { items, next: page.data.next } : { items };
}

function requireDistinctLabels(items: readonly { label: string }[]): void {
  const labels = new Set<string>();
  for (const item of items) {
    const label = item.label.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();
    if (!label || labels.has(label)) throw new Error("Ambiguous checkpoint label");
    labels.add(label);
  }
}
function parseReview(value: unknown): HostedReview {
  const r = object(value);
  const request = r.request === undefined ? undefined : object(r.request);
  const sheet = r.sheet === undefined ? undefined : object(r.sheet);
  const groups = array(r.groups, 8).map(value => {
    const group = object(value);
    const items = array(group.items, 64).map(value => {
      const item = object(value);
      const kind = item.kind;
      if (kind !== "note" && kind !== "change") throw Error("Invalid review item");
      return { id: text(item.id, 160), kind, title: text(item.title, 2000),
        ...(item.reason === undefined ? {} : { reason: text(item.reason, 2000) }) } as const;
    });
    if (!items.length) throw Error("Empty review group");
    return { label: text(group.label, 160), items, ...(group.state === undefined ? {} : { state: text(group.state, 160) }) };
  });
  const count = groups.reduce((n, group) => n + group.items.length, 0);
  if (!count || count > 64 || !Number.isSafeInteger(r.mainRevision) || (r.mainRevision as number) < 0) throw Error("Invalid review scope");
  return {
    title: text(r.title, 2000), reason: text(r.reason, 2000), location: text(r.location, 4100),
    project: text(r.project, 2000), firm: text(r.firm, 2000),
    effect: text(r.effect, 2000), status: text(r.status, 160), mainRevision: r.mainRevision as number, groups,
    ...(request ? { request: { note: text(request.note, 2000), revision: text(request.revision, 2000) } } : {}),
    ...(sheet ? { sheet: { id: text(sheet.id, 160), number: text(sheet.number, 2000), name: text(sheet.name, 2000) } } : {}),
  };
}
export function parseHostedApprovalDetail(value: unknown, expectedId: string): HostedApprovalDetail {
  const item = object(value), base = card(item);
  if (base.id !== expectedId) throw new Error("Checkpoint changed");
  const facts = array(item.facts, 24).map(value => { const fact = object(value); return { label: text(fact.label, 100), value: text(fact.value, 2000) }; });
  const actions = array(item.actions, 8).map(value => {
    const action = object(value);
    const choices = action.choices === undefined ? undefined : array(action.choices, 24).map(value => {
      const choice = object(value); return { key: text(choice.key, 8192), label: text(choice.label, 400) };
    });
    if (choices && (choices.length === 0 || new Set(choices.map(choice => choice.key)).size !== choices.length)) throw new Error("Invalid checkpoint choices");
    if (choices) requireDistinctLabels(choices);
    const key = identifier(action.key), operationId = operation(action.operationId), confirmation = text(action.confirmation, 16384);
    // Form encoding is ASCII. Count the common fields once, then the largest possible selection.
    const fixed = new URLSearchParams({ action: key, operationId, confirmation }).toString().length;
    const selection = choices ? Math.max(...choices.map(choice => 1 + new URLSearchParams({ selection: choice.key }).toString().length)) : 0;
    if (fixed + selection > BODY_LIMIT) throw new Error("Checkpoint exceeds the encoded form limit");
    return { key, label: text(action.label, 100), operationId, confirmation, ...(choices ? { choices } : {}) };
  });
  if (new Set(actions.map(action => action.key)).size !== actions.length) throw new Error("Duplicate checkpoint action");
  requireDistinctLabels(actions);
  let model: HostedApprovalDetail["model"];
  if (item.model !== undefined) {
    const source = object(item.model);
    if (!Number.isSafeInteger(source.revision) || (source.revision as number) < 0) throw new Error("Invalid checkpoint revision");
    model = { id: identifier(source.id), name: text(source.name, 160), revision: source.revision as number, ...(source.branchId === undefined ? {} : { branchId: identifier(source.branchId) }) };
  }
  if (item.review !== undefined && !model?.branchId) throw Error("Missing working copy");
  return { ...base, facts, actions, ...(item.review === undefined ? {} : { review: parseReview(item.review) }), ...(model ? { model } : {}), ...(item.outcome === undefined ? {} : { outcome: text(item.outcome, 2000) }) };
}
export function parseHostedApprovalSubmission(form: URLSearchParams): HostedApprovalSubmission {
  const allowed = new Set(["action", "operationId", "confirmation", "selection"]);
  for (const key of form.keys()) if (!allowed.has(key) || form.getAll(key).length !== 1) throw new Error("Invalid checkpoint submission");
  return { action: identifier(form.get("action")), operationId: operation(form.get("operationId")), confirmation: text(form.get("confirmation"), 16384), ...(form.has("selection") ? { selection: text(form.get("selection"), 8192) } : {}) };
}
