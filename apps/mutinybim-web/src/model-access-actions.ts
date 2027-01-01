// SPDX-License-Identifier: Apache-2.0
import { parseBranchModelId } from "@permitzip/bim-kernel";
import type { ModelAccessRequest } from "@permitzip/bim-script";
import type { ShareRole, UserRow, WebStore } from "./db";
import { normalizeInviteEmail } from "./model-invitations";
import { EMAIL_SHAPE } from "./mailer";
import { isLinkedAlias } from "./linked-alias";
import type { ModelCreator } from "./model-creation";
import { roleOf } from "./organization-permissions";
import { reservationLimit } from "./config";
import type { Directory, Organization } from "./organizations";
import { canRepresent } from "./showcases";

export class ModelAccessRefusal extends Error {
  constructor(readonly status: number, readonly words: string) { super(words); }
}

type ForkRequest = Extract<ModelAccessRequest, { action: "fork" | "allowFork" | "stopFork" | "forkStatus" }>;
export type ForkAction = (user: UserRow, model: string, request: ForkRequest,
  apply: boolean, recheck: () => Promise<void>, previousPermission?: string | null) => Promise<Record<string, unknown>>;

interface Host {
  fork?: ForkAction;
  invite?: (sender: UserRow, modelId: string, name: string, email: string, role: ShareRole) => Promise<string>;
  refreshMember?: (modelId: string, person: string) => Promise<unknown>;
  db: WebStore;
  creator: Pick<ModelCreator, "create">;
  modelLimit: (owner: string, directory?: Directory) => number | null | Promise<number | null>;
  refresh: (model: string) => Promise<void>;
  origin: string;
}

function audience(group: Organization | undefined, grant: ShareRole | "none") {
  return {
    company: group?.name ?? null,
    role: group ? roleOf(group) : null,
    grant,
    canRepresent: !!group && canRepresent({ ...group, grant: grant === "none" ? null : grant }),
  };
}

/** Use the same creation receipt and organization share transaction as My models.
 * "new" denotes account scope. It never stands for an arbitrary existing model. */
export function modelAccessActions({ db, creator, modelLimit, refresh, origin, fork, invite, refreshMember }: Host) {
  return async (user: UserRow, modelId: string, request: ModelAccessRequest,
    apply: boolean, recheck: () => Promise<void>, previousPermission?: string | null): Promise<Record<string, unknown>> => {
    const { action } = request;
    const unavailable = new ModelAccessRefusal(403, "Choose a Main model you own.");
    const membership = new ModelAccessRefusal(403, "Check your organization membership before granting access.");
    const stale = new ModelAccessRefusal(409, "Organization access changed. Check status and preview again.");
    const account = await db.userById(user.id);
    if (!account?.email_confirmed_at) throw new ModelAccessRefusal(403, "Confirm your email first.");

    async function owned(id: string) {
      if (id === "new" || parseBranchModelId(id) || isLinkedAlias(id)) throw unavailable;
      const access = await db.accessTo(user.id, id);
      if (access?.access !== "owner" || access.model.id !== id || access.model.is_template) throw unavailable;
      return access.model;
    }

    if (action === "inbox" || action === "answerInvite") {
      if (modelId !== "new") throw new ModelAccessRefusal(400, 'Use model_id "new" for the invitation inbox.');
      const cards = await db.invitations.inbox(account.email);
      const describe = (card: typeof cards[number]) => ({
        invitationId: card.id, modelId: card.model_id, name: card.model_name, inviter: card.inviter_name,
        expiresAt: card.expires_at, role: card.role,
      });
      await recheck();
      const current = await db.userById(user.id);
      if (!current?.email_confirmed_at || current.email !== account.email) throw unavailable;
      if (action === "inbox") return { action, invitations: cards.map(describe) };
      const card = cards.find(item => item.id === request.invitationId);
      const ended = new ModelAccessRefusal(410, "That invitation is unavailable. Check your inbox again.");
      if (!card || !refreshMember) throw ended;
      if (apply) {
        await recheck();
        const result = await db.invitations.respond(card.id, user.id, request.answer);
        if (result === "unavailable") throw ended;
        if (result === "accepted") await refreshMember(card.model_id, user.id);
      }
      return { ...request, ...describe(card) };
    }

    if (action === "invite") {
      if (!invite || modelId === "new" || parseBranchModelId(modelId) || isLinkedAlias(modelId)) throw unavailable;
      const found = await db.accessTo(user.id, modelId);
      if (!found || found.model.id !== modelId || found.model.is_template ||
        (found.access === "view" && request.role !== "view")) throw new ModelAccessRefusal(403, "Check your access and the requested role.");
      const email = normalizeInviteEmail(request.email);
      if (email === normalizeInviteEmail(account.email) || email.length > 254 || !EMAIL_SHAPE.test(email)) {
        throw new ModelAccessRefusal(400, "Enter one other person's email address.");
      }
      const details = { ...request, modelId, name: found.model.name, ownerId: found.model.owner_id, email, access: found.access };
      if (!apply) return details;
      await recheck();
      const invitationId = await invite(account, modelId, details.name, email, request.role);
      return { ...details, invitationId };
    }

    if (action === "outgoing" || action === "cancelInvite") {
      const model = await owned(modelId);
      const invitations = (await db.invitations.outgoing(modelId, user.id)).map(row => ({
        invitationId: row.id, email: row.email, role: row.role, expiresAt: row.expires_at,
      }));
      await owned(modelId);
      await recheck();
      if (action === "outgoing") return { action, modelId, name: model.name, invitations };
      const invitation = invitations.find(item => item.invitationId === request.invitationId);
      if (!invitation || (apply && !await db.invitations.cancel(invitation.invitationId, modelId, user.id))) {
        throw new ModelAccessRefusal(409, "This invitation is no longer pending. Check outgoing invitations.");
      }
      return { action, modelId, name: model.name, ...invitation };
    }

    if (action === "forkStatus" || action === "fork" || action === "allowFork" || action === "stopFork") {
      if (!fork || modelId === "new" || parseBranchModelId(modelId) || isLinkedAlias(modelId)) {
        throw new ModelAccessRefusal(403, "Choose a native Main model with fork support.");
      }
      return fork(user, modelId, request, apply, recheck, previousPermission);
    }

    if (action === "status") {
      const model = modelId === "new" ? null : await owned(modelId);
      const directory = await db.organizations.read(user.id, model?.id);
      const { groups } = directory;
      const slots = model ? {} : { modelLimit: await modelLimit(user.id, directory) };
      await recheck();
      return { action, modelId, ...slots, name: model?.name ?? null, moreOrganizations: groups.length > 100,
        organizations: groups.slice(0, 100).map(group => ({
          id: group.id, name: group.name, role: roleOf(group), grant: group.grant ?? "none", canRepresent: canRepresent(group),
        })) };
    }

    if (action === "create") {
      if (modelId !== "new") throw new ModelAccessRefusal(400, 'Use model_id "new" to create a model.');
      const { name, requestId, start, organization, grant } = request;
      if (!!organization !== !!grant) throw new ModelAccessRefusal(400, "Choose both an organization and a grant, or leave both out.");
      const conflict = new ModelAccessRefusal(409, "This request already named a different model or audience. Use a new request ID.");
      const abandoned = new ModelAccessRefusal(410, "The starter could not be saved. Use a new request ID.");
      const prior = await db.creationByKey(user.id, requestId);
      if (prior && (prior.name !== name || prior.starter !== start ||
        prior.audience?.organization_id !== organization || prior.audience?.organization_role !== grant)) throw conflict;
      if (prior?.state === "abandoned") throw abandoned;

      const details = { action, requestId, start, organization: organization ?? null, previous: "none", requestedGrant: grant ?? "none" };
      // An earlier creation must never restore a share removed after the save.
      async function ready(id: string) {
        const model = await owned(id);
        const group = organization ? (await db.organizations.read(user.id, id)).groups.find(g => g.id === organization) : undefined;
        await recheck();
        return { ...details, modelId: id, name: model.name, ready: true, url: origin + "/m/" + id + "?view=plan",
          ...audience(group, group?.grant ?? "none") };
      }
      if (prior?.state === "ready") return ready(prior.model_id);

      const directory = organization ? await db.organizations.read(user.id) : undefined;
      const group = directory?.groups.find(g => g.id === organization);
      if (organization && !group?.role) throw membership;
      const limit = apply ? reservationLimit(await modelLimit(user.id, directory)) : null;
      await recheck();
      if (limit === null) return { ...details, modelId, name, ready: false, ...audience(group, grant ?? "none") };
      const result = await creator.create(user.id, requestId, name, start, limit,
        organization && grant ? { organization_id: organization, organization_role: grant } : undefined);
      if (result === "quota") throw new ModelAccessRefusal(409, "Free a model slot before creating another model.");
      if (result === "conflict") throw conflict;
      if (result === "busy" || result.state === "reserved") throw new ModelAccessRefusal(503, "Creation is in progress. Retry with the same request ID.");
      if (result.state === "abandoned") throw abandoned;
      return ready(result.model_id);
    }

    const model = await owned(modelId);
    const { organization, previous, grant } = request;
    const group = (await db.organizations.read(user.id, modelId)).groups.find(g => g.id === organization);
    // The owner can remove a share even after leaving the organization.
    if (grant !== "none" && !group?.role) throw membership;
    if (!group || (group.grant ?? "none") !== previous || previous === grant) throw stale;
    await recheck();
    if (apply) {
      const changed = await db.organizations.change(user.id, {
        action: "share", model: modelId, team: organization,
        previous: previous === "none" ? null : previous,
        grant: grant === "none" ? null : grant,
      });
      if (!changed) throw stale;
      await refresh(modelId);
    }
    return { action, modelId, name: model.name, organization, previous, ...audience(group, grant) };
  };
}
