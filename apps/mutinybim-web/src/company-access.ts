// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import type { ModelAccessRequest } from "@permitzip/bim-script";
import { isLinkedAlias } from "./linked-alias";
import { parseBranchModelId } from "@permitzip/bim-kernel";
import type { WebStore, ShareRole, UserRow } from "./db";
import type { Audience, Directory } from "./organizations";
import { reservationLimit } from "./config";
import { roleOf } from "./organization-permissions";
import { ModelAccessRefusal } from "./model-access-refusal";

type CreateChoice = { ownership?: "personal" | "company" | undefined; organization?: string | undefined; grant?: ShareRole | undefined };
type Limits = (owner: string, directory?: Directory) => number | null | Promise<number | null>;

export function defaultOwnership(groups: Directory["groups"]) {
  const memberships = groups.filter(g => g.role);
  const only = memberships.length === 1 ? memberships[0] : undefined;
  return only ? { ownership: "company", organization: only.id, company: only.name, grant: "edit" }
    : { ownership: memberships.length ? "choose" : "personal" };
}

/** Both entry points resolve the implied owner before asking for approval. An
 * explicit organization + grant pair retains its historical shared meaning. */
export function resolveAudience(groups: Directory["groups"], choice: CreateChoice): Audience | undefined {
  const { ownership, organization, grant } = choice;
  const legacy = ownership !== "company" && (organization !== undefined || grant !== undefined);
  if (legacy && (!organization || !grant)) throw new ModelAccessRefusal(400, "Choose an organization and its access together.");
  if (!legacy && ownership === "personal") return;
  const target = defaultOwnership(groups);
  if (!organization && !ownership && target.ownership === "personal") return;
  const team = organization ?? target.organization;
  if (!team) throw new ModelAccessRefusal(400, "Choose which company owns the model, or choose Personal.");
  if (!groups.some(g => g.role && g.id === team)) throw new ModelAccessRefusal(403, "Check your membership of this organization.");
  if (legacy && grant) return { organization_id: team, organization_role: grant };
  if (grant && grant !== "edit") throw new ModelAccessRefusal(400, "Members can edit company models.");
  return { organization_id: team, organization_role: "edit", company_owned: true };
}

export async function creationLimit(db: WebStore, limit: Limits, user: string, directory: Directory, audience?: Audience) {
  if (!audience?.company_owned) return reservationLimit(await limit(user, directory));
  const custodian = await db.companyModels.custodian(user, audience.organization_id);
  if (!custodian) throw new ModelAccessRefusal(409, "Company ownership is unavailable. Check membership and the server migration.");
  return reservationLimit(await limit(custodian, custodian === user ? directory : undefined));
}

/** List only models of the actor’s own organizations. A partner or direct
 * share can provide model access, but never organization administration. */
export async function companyInventory(db: WebStore, actor: string, directory: Directory) {
  const teams = new Set(directory.groups.filter(g => g.role).map(g => g.id));
  const bindings = teams.size ? await db.companyModels.list(actor) : new Map<string, import("./company-models").CompanyModel>();
  if (!bindings.size) return [];
  const [owned, shared] = await Promise.all([db.modelsOf(actor), db.sharedWith(actor)]);
  return [...owned, ...shared].flatMap(model => {
    const binding = bindings.get(model.id);
    return binding && teams.has(binding.team) ? [{
      modelId: model.id, name: model.name, organization: binding.team, canManage: binding.canManage,
    }] : [];
  }).sort((a,b) => a.name.localeCompare(b.name) || a.modelId.localeCompare(b.modelId));
}

export async function accessPanel(db: WebStore, user: UserRow, id: string) {
  const denied = new ModelAccessRefusal(403, "Choose an accessible Main model.");
  if (id === "new" || parseBranchModelId(id) || isLinkedAlias(id)) throw denied;
  const found = await db.accessTo(user.id, id);
  if (!found || found.model.id !== id || found.model.is_template) throw denied;
  const { model, access } = found;
  const [binding, directory, holder] = await Promise.all([
    db.companyModels.read(user.id, id), db.organizations.read(user.id, id), db.userById(model.owner_id),
  ]);
  const manager = binding ? binding.canManage : access === "owner";
  const member = binding && directory.groups.some(g => g.id === binding.team && g.role);
  const [partners, shares, creator, shared, offers, recoveryRows] = await Promise.all([
    binding?.canManage ? db.companyModels.partners(user.id, id) : [],
    manager || binding ? db.sharesOf(id) : [],
    member ? db.userById(binding.creatorId) : null,
    !binding && !manager ? db.sharedWith(user.id) : [],
    binding ? db.companyModels.offers(user.id, id) : [],
    directory.groups.some(g => g.role === "owner") ? db.companyModels.recoveries(user.id, id) : [],
  ]);
  const recoveries = await Promise.all(recoveryRows.map(async row => ({
    ...row, requesterName: row.requestedBy ? (await db.userById(row.requestedBy))?.display_name ?? null : null,
    reviewerName: row.decidedBy ? (await db.userById(row.decidedBy))?.display_name ?? null : null,
  })));
  const personal = manager ? shares : [];
  const directGrantId = shares.find(s => s.user_id === user.id)?.grant_id ?? null;
  const via = shared.find(m => m.id === id)?.team_names ?? [];
  const choices = directory.groups.filter(g => g.role || (!binding && manager && g.grant)).map(g => ({
    team: g.id, name: g.name, role: roleOf(g), grant: binding
      ? partners.find(p => p.team === g.id)?.grant ?? (binding.team === g.id ? "edit" as const : null)
      : g.grant,
  }));
  for (const partner of partners) if (!choices.some(g => g.team === partner.team)) choices.push({ ...partner, role: null });
  for (const { team, name } of offers) if (manager && !choices.some(g => g.team === team)) {
    choices.push({ team, name, role: null, grant: null });
  }
  const groups = choices.map(g => {
    const nomination = offers.find(o => o.team === g.team);
    const contact = personal.find(s => s.grant_id === nomination?.grantId);
    return { ...g, offered: !!nomination, offeredBy: contact?.email ?? null,
      canOffer: !!binding && !manager && !!directGrantId && g.team !== binding.team && (g.role === "admin" || g.role === "owner") };
  });
  const [latest, current, visible] = await Promise.all([
    db.accessTo(user.id, id), db.companyModels.read(user.id, id),
    recoveryRows.length ? db.companyModels.recoveries(user.id, id) : [],
  ]);
  if (recoveryRows.some(row => !visible.some(v => v.organization === row.organization &&
      v.requestId === row.requestId && v.state === row.state))) throw denied;
  if (!latest || latest.model.owner_id !== model.owner_id || latest.access !== access ||
      current?.team !== binding?.team || current?.canManage !== binding?.canManage) throw denied;
  return { access, modelId: id, name: model.name, owner: binding?.name ?? holder?.display_name ?? "Model owner",
    ownership: binding ? "company" as const : "personal" as const, organization: binding?.team ?? null,
    recoveries, via, directGrantId, creator: creator?.display_name, creatorId: creator?.id, canManage: manager, groups, personal, ownerId: model.owner_id };
}

export type AccessPanel = Awaited<ReturnType<typeof accessPanel>>;
/** Changing who represents an organization never changes membership, model
 * custody, capacity, or an individual project's ownership. Both front ends
 * submit the exact settings version they displayed. */
export async function ownerSettingsAction(db: WebStore, user: UserRow,
  request: Extract<ModelAccessRequest, { action: "ownerSettings" }>, apply: boolean, recheck: () => Promise<void>) {
  const group = (await db.organizations.read(user.id)).groups.find(g => g.id === request.organization);
  const stale = new ModelAccessRefusal(409, "Owner settings changed. Refresh Organizations or read status on new.");
  if (!user.email_confirmed_at || group?.role !== "owner" || !group.settingsVersion) {
    throw new ModelAccessRefusal(403, "A confirmed organization owner must update these settings.");
  }
  const primary = group.owners?.find(o => o.id === request.primaryOwnerId);
  if (!primary || group.settingsVersion !== request.previousVersion) throw stale;
  if (request.ownerRecovery && !group.ownerRecoveryAvailable) {
    throw new ModelAccessRefusal(403, "Direct recovery is unavailable for this organization.");
  }
  if (primary.id === group.primaryOwnerId && request.ownerRecovery === group.ownerRecovery) {
    throw new ModelAccessRefusal(409, "Choose a different primary owner or recovery policy.");
  }
  const details = { ...request, company: group.name, primaryOwner: primary.name, previousPrimary: group.primaryOwner,
    previousPrimaryId: group.primaryOwnerId, previousOwnerRecovery: group.ownerRecovery };
  await recheck();
  if (apply && !await db.organizations.setOwnerSettings(user.id, group.id, primary.id,
    request.ownerRecovery, request.previousVersion)) throw stale;
  return details;
}

type Recovery = Extract<ModelAccessRequest, { action: "recoverCompany" | "requestRecovery" | "decideRecovery" }>;
type Change = Recovery | Extract<ModelAccessRequest, {action:"recoveryStatus" | "companyStatus" | "adoptCompany" | "personalShare" | "companyShare" | "offerCompany"}>;

export async function companyAction(db: WebStore, user: UserRow, id: string, request: Change, apply: boolean,
  recheck: () => Promise<void>, limit: Limits, refresh: (id: string) => Promise<void>, previousRequest: string | null = null): Promise<Record<string, unknown>> {
  const panel = await accessPanel(db, user, id);
  const { modelId, name, ownership, owner, access, canManage } = panel;
  const details = { modelId, name, ownership, owner, access, canManage, owningOrganization: panel.organization, via: panel.via,
    ...(panel.creatorId && { creatorId: panel.creatorId, creator: panel.creator }) };
  const stale = new ModelAccessRefusal(409, "Access changed. Check companyStatus and preview again.");
  const denied = new ModelAccessRefusal(403, "Only the model owner or its company's owners and admins can change access.");
  await recheck();
  if (request.action === "recoveryStatus") return { action: request.action, modelId, name, recoveries: panel.recoveries };
  if (request.action === "recoverCompany" || request.action === "requestRecovery" || request.action === "decideRecovery") {
    return recoverCompany(db, user, panel, request, apply, recheck, limit, refresh, previousRequest);
  }
  if (request.action === "companyStatus") {
    const organizations = await Promise.all(panel.groups.map(async g => {
      const candidate = ownership === "personal" && canManage && !!g.role && g.grant === "edit";
      const eligibleForAdoption = candidate && !await db.companyModels.adoptionBlocked(user.id, id, g.team,
        await creationLimit(db, limit, user.id, await db.organizations.read(user.id),
          { company_owned: true, organization_id: g.team, organization_role: "edit" }));
      return { id: g.team, name: g.name, role: g.role, grant: g.grant ?? "none", eligibleForAdoption,
        canOffer: g.canOffer, offered: g.offered, offeredBy: g.offeredBy };
    }));
    await recheck();
    return { ...details, action: request.action, directGrantId: panel.directGrantId, recoveries: panel.recoveries, organizations, shares: panel.personal.map(s => ({ recipientId: s.user_id, grantId: s.grant_id, name: s.display_name,
      email: s.email, grant: s.role, canChange: s.user_id !== user.id })) };
  }
  if (request.action === "offerCompany") {
    const partner = panel.groups.find(g => g.team === request.organization);
    if (!partner?.canOffer || request.grantId !== panel.directGrantId || partner.offered === request.active) throw stale;
    if (apply && !await db.companyModels.offer(user.id, id, partner.team, request.grantId, request.active)) throw stale;
    return { ...details, ...request, company: partner.name };
  }
  if (!canManage) throw denied;
  if (request.action === "personalShare") {
    const person = panel.personal.find(s => s.grant_id === request.grantId && s.user_id === request.recipientId);
    if (user.id === request.recipientId || !person || person.role !== request.previous || request.previous === request.grant) throw stale;
    if (apply) {
      if (!await db.companyModels.personal(user.id, id, person.user_id, person.grant_id, request.previous,
        request.grant === "none" ? null : request.grant)) throw stale;
      await refresh(id);
    }
    return { ...details, ...request, email: person.email };
  }
  const group = panel.groups.find(g => g.team === request.organization);
  if (!group) throw denied;
  if (request.action === "adoptCompany") {
    if (ownership !== "personal" || !group.role || group.grant !== "edit") throw new ModelAccessRefusal(409,
      "The individual owner must first share this model with the company for editing.");
    const slots = await creationLimit(db, limit, user.id, await db.organizations.read(user.id),
      { company_owned: true, organization_id: group.team, organization_role: "edit" });
    await recheck();
    const allowed = apply ? await db.companyModels.adopt(user.id, id, group.team, slots)
      : !await db.companyModels.adoptionBlocked(user.id, id, group.team, slots);
    if (!allowed) throw new ModelAccessRefusal(409,
      "Could not move this model. Check company capacity, open invitations and transfers, delegated access, a personal share to the company owner, and fork requests, grants or history.");
    if (apply) await refresh(id);
    return { ...request, modelId, name, previousOwner: owner, company: group.name,
      ownership: "company", existingPersonalShares: panel.personal.length };
  }
  if (ownership !== "company" || panel.organization === group.team || (!group.role && !group.offered && request.grant !== "none" && !(group.grant === "edit" && request.grant === "view"))) throw denied;
  if ((group.grant ?? "none") !== request.previous || request.grant === request.previous) throw stale;
  if (apply) {
    if (!await db.companyModels.share(user.id, id, group.team, group.grant, request.grant === "none" ? null : request.grant)) throw stale;
    await refresh(id);
  }
  return { ...details, ...request, company: group.name, offeredBy: group.offeredBy };
}

/** An organization owner acts as themselves. The store verifies the chosen policy,
 * original edit grant and current transfer constraints again under lock. */
async function recoverCompany(db: WebStore, user: UserRow, panel: AccessPanel, request: Recovery, apply: boolean,
  recheck: () => Promise<void>, limit: Limits, refresh: (id: string) => Promise<void>, previousRequest: string | null = null) {
  const stale = new ModelAccessRefusal(409, "Recovery is unavailable or changed. Reopen Share or check recoveryStatus.");
  const row = panel.recoveries.find(r => r.organization === request.organization && r.modelId === panel.modelId);
  if (!row || !user.email_confirmed_at || panel.ownership !== "personal" || panel.ownerId !== row.ownerId || panel.access !== "edit") throw stale;
  if (request.action === "recoverCompany") {
    if (!row.canRecover || row.ownerId !== request.ownerId || row.settingsVersion !== request.settingsVersion ||
        (request.previousRequest ?? null) !== row.requestId || (row.state === "pending" && !row.canCancel)) throw stale;
  } else if (request.action === "requestRecovery") {
    if (!row.canRequest || request.ownerId !== row.ownerId) throw stale;
  } else if (row.state !== "pending" || row.requestId !== request.requestId ||
      !(request.decision === "cancel" ? row.canCancel : row.canDecide)) throw stale;
  const checkQuota = request.action !== "decideRecovery" || request.decision === "approve";
  const slots = checkQuota ? reservationLimit(await limit(row.custodianId)) : 0;
  // The eligibility predicate includes pending reservations against the storage custodian's quota.
  if (checkQuota && await db.companyModels.adoptionBlocked(row.ownerId, row.modelId, row.organization, slots)) {
    throw new ModelAccessRefusal(409, "Check the company’s available model slots and recovery eligibility.");
  }
  await recheck();
  const details = { ...request, modelId: row.modelId, name: row.name, company: row.company, ownerId: row.ownerId,
    ownerName: row.ownerName, custodianId: row.custodianId, previousState: row.state,
    ...(request.action !== "decideRecovery" ? { previousRequest: row.requestId, requestedBy: user.id, requesterName: user.display_name }
      : { reason: row.reason, requestedBy: row.requestedBy, requesterName: row.requesterName, expiresAt: row.expiresAt }) };
  if (!apply) return details;
  const requestId = request.action === "decideRecovery" ? request.requestId : randomUUID();
  if (request.action === "recoverCompany") {
    if (!await db.companyModels.recoverByOwner(user.id, row.modelId, row.organization, row.ownerId, requestId,
      request.reason, slots, request.previousRequest ?? null, request.settingsVersion)) throw stale;
    await refresh(row.modelId);
    return { ...details, requestId, state: "recovered", direct: true, ownership: "company" };
  }
  const start = request.action === "requestRecovery";
  const action = start ? "request" : request.decision;
  if (!await db.companyModels.recover(user.id, row.modelId, row.organization, row.ownerId, requestId,
    action, start ? request.reason : null, slots, start ? previousRequest : null)) throw stale;
  if (action === "approve") await refresh(row.modelId);
  return { ...details, requestId, state: { request: "pending", approve: "recovered", decline: "declined", cancel: "cancelled" }[action] };
}
