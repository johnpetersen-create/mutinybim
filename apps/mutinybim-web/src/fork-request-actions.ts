// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { modelAccessRequestSchema, type ModelAccessRequest } from "@permitzip/bim-script";
import type { Db, ModelRow, UserRow } from "./db";
import type { ForkPin, ForkRequest } from "./fork-permissions";
import { ModelAccessRefusal } from "./model-access-actions";

type Decision = Extract<ModelAccessRequest, { action: "requestFork" | "cancelForkRequest" | "approveForkRequest" | "declineForkRequest" }>;

export function forkRequestForm(form: URLSearchParams): Decision {
  const action = form.get("action");
  const raw = form.get("source_revision") ?? "";
  const parsed = modelAccessRequestSchema.safeParse({ action, revision: Number(raw),
    ...(action === "requestFork" ? { grantId: form.get("grant_id") } : { requestId: form.get("request_id") }) });
  if (parsed.success && /^\d+$/.test(raw) && isForkDecision(parsed.data)) return parsed.data;
  throw new ModelAccessRefusal(400, "Check the fork request and revision on Share.");
}

export function isForkDecision(request: ModelAccessRequest): request is Decision {
  return request.action === "requestFork" || request.action === "cancelForkRequest" ||
    request.action === "approveForkRequest" || request.action === "declineForkRequest";
}

export async function forkRequestsFor(db: Db, userId: string) {
  return await db.forks?.requests?.list(userId).catch(() => {
    console.error("[mutinybim-web] fork requests unavailable");
    return null;
  }) ?? null;
}

export function describeRequest(request?: ForkRequest) {
  return request ? { requestId: request.id, state: request.state, revision: request.revision } : null;
}

/** Only an accepted personal share can carry a request. Never expose the roster
 * to a requester, even when the same model is also shared by an organization. */
export async function recipientForkStatus(db: Db, userId: string, model: ModelRow, rows: readonly ForkRequest[] | null) {
  if (!rows) return null;
  const share = (await db.sharesOf(model.id)).find(s => s.user_id === userId);
  if (!share) return null;
  const grantId = share.grant_id;
  return { grantId, forkRequest: describeRequest(rows.find(row => row.modelId === model.id && row.ownerId === model.owner_id &&
    row.recipientId === userId && row.grantId === grantId)) };
}

/** Browser forms and approved account scripts meet here. Storage checks the same
 * recipient, owner, grant and pending request together at the write boundary. */
export async function decideForkRequest(db: Db, user: UserRow, model: ModelRow, request: Decision,
  pins: readonly ForkPin[], head: () => Promise<number>, apply: boolean, recheck: () => Promise<void>, previous?: string | null, managing = false) {
  const { action, revision } = request;
  const sending = action === "requestFork";
  const approving = action === "approveForkRequest";
  const answering = approving || action === "declineForkRequest";
  if (!user.email_confirmed_at || answering !== (user.id === model.owner_id || managing))
    throw new ModelAccessRefusal(403, "Only the shared recipient can ask or cancel. Only the owner can answer.");
  const rows = await forkRequestsFor(db, managing ? model.owner_id : user.id);
  if (!rows || !db.forks?.requests) throw new ModelAccessRefusal(503, "Fork requests are unavailable. Check Share.");
  const current = rows.find(row => row.modelId === model.id && row.ownerId === model.owner_id &&
    (sending ? row.grantId === request.grantId : row.id === request.requestId));
  const grantId = sending ? request.grantId : current?.grantId;
  const recipientId = answering ? current?.recipientId : user.id;
  const stale = new ModelAccessRefusal(409, "The request or direct share changed. Check forkStatus or reopen Share.");
  if ((answering && recipientId === user.id) || !grantId || !recipientId || (!sending && (current?.state !== "pending" || current.revision !== revision))) throw stale;
  const share = (await db.sharesOf(model.id)).find(s => s.grant_id === grantId && s.user_id === recipientId);
  if (!share) throw stale;
  if (sending && current?.state === "pending" && current.revision === revision)
    throw new ModelAccessRefusal(409, "This revision already has a pending request.");
  if (sending || approving) {
    if (pins.some(pin => pin.grantId === grantId && pin.revision === revision))
      throw new ModelAccessRefusal(409, "This revision already has fork permission.");
    if (await head() !== revision) throw new ModelAccessRefusal(409, "Main changed. Ask for a fork of the latest revision.");
  }
  await recheck();
  if (managing && !(await db.companyModels.read(user.id, model.id))?.canManage) throw stale;
  const details = { ...request, modelId: model.id, name: model.name, recipientId, grantId,
    ...(answering && { email: share.email }), ...(sending && { previousRequest: current?.id ?? null }) };
  if (!apply) return details;
  const id = sending ? randomUUID() : request.requestId;
  const permissionId = approving ? randomUUID() : undefined;
  const operation = sending ? "request" : approving ? "approve" : answering ? "decline" : "cancel";
  const row = { id, modelId: model.id, ownerId: model.owner_id, recipientId, grantId, revision, state: "pending" as const };
  const saved = managing ? await db.companyModels.answerFork(user.id, row, permissionId ?? null)
    : await db.forks.requests.save(row, operation, previous ?? null, permissionId, user.id);
  if (!saved) throw stale;
  return { ...details, requestId: id, ...(permissionId && { permissionId }),
    state: sending ? "pending" : approving ? "approved" : answering ? "declined" : "cancelled" };
}
