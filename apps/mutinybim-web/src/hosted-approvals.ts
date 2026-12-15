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
export interface HostedApprovalDetail extends HostedApprovalCard {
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
export interface HostedApprovalProvider {
  list(target: HostedApprovalTarget): Promise<readonly HostedApprovalCard[]>;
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
function requireDistinctLabels(items: readonly { label: string }[]): void {
  const labels = new Set<string>();
  for (const item of items) {
    const label = item.label.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").replace(/\s+/gu, " ").trim().toLowerCase();
    if (!label || labels.has(label)) throw new Error("Ambiguous checkpoint label");
    labels.add(label);
  }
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
  return { ...base, facts, actions, ...(model ? { model } : {}), ...(item.outcome === undefined ? {} : { outcome: text(item.outcome, 2000) }) };
}
export function parseHostedApprovalSubmission(form: URLSearchParams): HostedApprovalSubmission {
  const allowed = new Set(["action", "operationId", "confirmation", "selection"]);
  for (const key of form.keys()) if (!allowed.has(key) || form.getAll(key).length !== 1) throw new Error("Invalid checkpoint submission");
  return { action: identifier(form.get("action")), operationId: operation(form.get("operationId")), confirmation: text(form.get("confirmation"), 16384), ...(form.has("selection") ? { selection: text(form.get("selection"), 8192) } : {}) };
}
