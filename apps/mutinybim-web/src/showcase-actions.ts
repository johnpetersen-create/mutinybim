// SPDX-License-Identifier: Apache-2.0
import type { ShowcaseRequest } from "@permitzip/bim-script";
import type { UserRow, WebStore } from "./db";
import { mainDrawing, type ModelFileStore } from "./model-file-store";
import type { ModelMeshFiles } from "./model-mesh-files";
import { canRepresent, draftFields, drawing, freezeWalk, showcaseEmbed, type Release, type Showcases } from "./showcases";
import type { WebModels } from "./web-storage";

export class ReleaseRefusal extends Error {
  constructor(readonly status: number, readonly words: string) { super(words); }
}

interface Host {
  origin: string;
  db: WebStore;
  models: Pick<WebModels, "head" | "confirmSavedRevision">;
  revisionOf: (base: string, model: string) => Promise<number | null>;
  fileStore: Pick<ModelFileStore, "describe">;
  meshFiles: ModelMeshFiles;
  releases: Showcases;
  allowSave: (user: string) => boolean;
}

/** The signed-in owner manages releases of Main. Scripts supply intent only.
 * The web form and the assistant use the same source, authority and storage. */
export function showcaseActions({ origin, db, models, revisionOf, fileStore, meshFiles, releases, allowSave }: Host) {
  async function owner(user: UserRow, model: string) {
    const access = await db.accessTo(user.id, model);
    if (!access || access.model.id !== model || access.model.is_template) {
      throw new ReleaseRefusal(404, "This model is unavailable.");
    }
    if (access.access !== "owner") {
      throw new ReleaseRefusal(403, "Only the model owner can manage releases on Main.");
    }
    return access.model;
  }

  async function options(user: UserRow, modelId: string) {
    const model = await owner(user, modelId);
    const revision = await revisionOf(modelId, modelId);
    if (revision === null) throw new ReleaseRefusal(404, "This model is unavailable.");
    const files = [];
    for (const file of await db.files.of(modelId)) {
      if (drawing(file, modelId, revision) && await mainDrawing(fileStore, file)) files.push(file);
    }
    const groups = (await db.organizations.read(user.id, modelId)).groups.filter(canRepresent);
    return { model, revision, files, groups, items: releases.mine(modelId, user.id) };
  }

  // Enumerate fields deliberately: no account IDs, file digests or scene data.
  function describe(item: Release) {
    const { id, revision, title, description, organization, company, slug, file, fileName, omissions, link } = item;
    const url = link ? origin + "/showcase/" + link : null;
    return { id, requestId: item.requestId ?? null, revision, title, description, organization, company, slug, file, fileName, omissions,
      link, listed: !!item.listed, portfolio: !!item.portfolio, previewUrl: origin + "/showcase-preview/" + id,
      url, embed: url ? showcaseEmbed(url) : null };
  }

  async function run(user: UserRow, model: string, revision: number, request: ShowcaseRequest,
    apply: boolean, recheck: () => Promise<void>): Promise<Record<string, unknown>> {
    const { action } = request;
    const stale = new ReleaseRefusal(409, "The snapshot or access changed. Reload releases and check again.");
    if (action === "status") {
      const info = await options(user, model);
      const confirmed = !!(await db.userById(user.id))?.email_confirmed_at;
      const companies = new Map(info.groups.map(group => [group.id, group.name]));
      await recheck();
      return { action, revision: info.revision, moreFiles: info.files.length > 100, moreOrganizations: info.groups.length > 100,
        organizations: info.groups.slice(0, 100).map(({ id, name }) => ({ id, name })),
        files: info.files.slice(0, 100).map(({ id, name, created_at }) => ({ id, name, createdAt: created_at })),
        releases: releases.mine(model, user.id).map(item => ({ ...describe(item),
          available: !!item.link && confirmed && (!item.organization || companies.get(item.organization) === item.company),
        })) };
    }
    await owner(user, model);
    const mine = () => releases.mine(model, user.id);
    if (action === "save") {
      const { requestId, title, description = "", organization = "", slug = "", file: fileId = "" } = request;
      const input = draftFields.safeParse({ title, description, organization, slug, file: fileId, revision });
      if (!input.success) throw new ReleaseRefusal(400, "Check the release title, description and project slug.");
      const fields = input.data;
      const verify = async () => {
        if (!(await db.userById(user.id))?.email_confirmed_at) throw new ReleaseRefusal(403, "Confirm your email first.");
        const group = organization ? (await db.organizations.read(user.id, model)).groups.find(g =>
          g.id === organization && canRepresent(g)) : null;
        if (organization && !group) throw stale;
        const file = fileId ? await db.files.byId(fileId) : null;
        if (fileId && (!file || !drawing(file, model, revision) || !await mainDrawing(fileStore, file))) throw stale;
        return { ...fields, company: group?.name ?? "", fileName: file?.name ?? "", fileHash: file?.sha256 ?? "" };
      };
      const details = await verify();
      const prior = () => {
        const item = mine().find(r => r.requestId === requestId);
        if (item) {
          const saved: Readonly<Record<string, unknown>> = item;
          if (Object.entries(details).some(([key, value]) => saved[key] !== value)) throw stale;
        }
        return item;
      };
      if (prior()) {
        await recheck();
        const existing = prior();
        if (!existing) throw stale;
        return { action, ...describe(existing) };
      }
      if (!apply) {
        if (await revisionOf(model, model) !== revision) throw stale;
        await recheck();
        return { action, requestId, ...fields, company: details.company, fileName: details.fileName };
      }
      if (!allowSave(user.id)) throw new ReleaseRefusal(429, "Wait a minute before saving another snapshot.");
      const source = await models.head(model);
      if (source.revision !== revision) throw stale;
      const walk = await freezeWalk(source, meshFiles);
      if (!walk) throw new ReleaseRefusal(422, "Some shapes are missing or this walk exceeds the snapshot size limit.");
      if (!await models.confirmSavedRevision(model, revision)) throw stale;
      await owner(user, model);
      const checked = await verify();
      if (checked.company !== details.company || checked.fileHash !== details.fileHash || checked.fileName !== details.fileName) throw stale;
      if ((await models.head(model)).revision !== revision) throw stale;
      await recheck();
      // Another call may have saved this request while the walk was being built.
      // Look up and insert synchronously on the single web authority.
      const item = prior() || releases.save(model, user.id, { ...details, requestId, omissions: walk.omissions }, walk);
      if (!item) throw new ReleaseRefusal(409, "Snapshot storage is full. Remove an old snapshot and try again.");
      return { action, ...describe(item) };
    }
    const item = mine().find(r => r.id === request.id);
    if (!item) throw stale;
    if (action === "publish") {
      const { listed, portfolio } = request;
      if (request.consent !== true || (portfolio && !item.organization) || !await releases.authorized(item)) throw stale;
      await recheck();
      const current = mine().find(r => r.id === request.id);
      if (!current) throw stale;
      if (current.link) {
        if (listed !== !!current.listed || portfolio !== !!current.portfolio) throw stale;
        return { action, ...describe(current) };
      }
      if (!apply) return { action, ...describe(current), listed, portfolio };
      const published = releases.publish(current, listed, portfolio);
      if (!published) throw stale;
      return { action, ...describe(published) };
    }
    // A lost company grant must never prevent the owner from retiring a link.
    if (!item.link || item.link !== request.link) throw stale;
    await recheck();
    if (!releases.current(item)) throw stale;
    if (!apply) return { action, ...describe(item) };
    const privateItem = releases.withdraw(item);
    if (!privateItem) throw stale;
    return { action, ...describe(privateItem) };
  }

  return { options, owner, run };
}
