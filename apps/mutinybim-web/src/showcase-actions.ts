// SPDX-License-Identifier: Apache-2.0
import type { ShowcaseRequest } from "@permitzip/bim-script";
import { encodePng } from "@permitzip/bim-mcp";
import { showcaseUploads, type CoverScope } from "./showcase-uploads";
import { eligibleRender, renderCover } from "./showcase-render";
import type { UserRow, WebStore } from "./db";
import { mainDrawing, type ModelFileStore } from "./model-file-store";
import type { ModelMeshFiles } from "./model-mesh-files";
import { canRepresent, draftFields, drawing, freezeWalk, showcaseEmbed, type Release, type Showcases } from "./showcases";
import type { WebModels } from "./web-storage";

export class ReleaseRefusal extends Error {
  constructor(readonly status: number, readonly words: string) { super(words); }
}

interface Host {
  bookings?: import("./bookings").Bookings;
  origin: string;
  db: WebStore;
  models: Pick<WebModels, "head" | "confirmSavedRevision">;
  revisionOf: (base: string, model: string) => Promise<number | null>;
  fileStore: Pick<ModelFileStore, "describe" | "open">;
  meshFiles: ModelMeshFiles;
  releases: Showcases;
  allowSave: (user: string) => boolean;
}

/** The signed-in owner manages releases of Main. Scripts supply intent only.
 * The web form and the assistant use the same source, authority and storage. */
export function showcaseActions({ bookings, origin, db, models, revisionOf, fileStore, meshFiles, releases, allowSave }: Host) {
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
    const items = releases.mine(modelId, user.id);
    const revisions = new Set(items.map(item => item.revision));
    const files = [];
    const covers = [];
    for (const file of await db.files.of(modelId)) {
      if (file.revision !== null && revisions.has(file.revision) &&
          await eligibleRender(fileStore, file, modelId, file.revision)) covers.push(file);
      if (drawing(file, modelId, revision) && await mainDrawing(fileStore, file)) files.push(file);
    }
    const groups = (await db.organizations.read(user.id, modelId)).groups.filter(canRepresent);
    return { model, revision, files, groups, items, covers };
  }

  // Enumerate fields deliberately: no account IDs, file digests or scene data.
  function describe(item: Release) {
    const { id, revision, title, description, organization, company, slug, file, fileName, omissions, link } = item;
    const url = link ? origin + "/showcase/" + link : null;
    return { id, requestId: item.requestId ?? null, revision, title, description, organization, company, slug, file, fileName, omissions,
      coverVersion: item.coverVersion ?? "original", hasPoster: !!item.hasPoster, customCover: !!item.customCover,
      link, listed: !!item.listed, portfolio: !!item.portfolio, previewUrl: origin + "/showcase-preview/" + id,
      url, embed: url ? showcaseEmbed(url) : null };
  }

  // Do not spread an owner release here. This view contains neither its
  // private form ID nor its request ID, file references or preview URL.
  function publicCover(item: Release) {
    if (!item.link) throw new ReleaseRefusal(409, "This listing was withdrawn.");
    const { link, title, company, revision } = item;
    return { id: link, link, title, company, revision, url: origin + "/showcase/" + link,
      hasPoster: !!item.hasPoster, customCover: !!item.customCover, coverVersion: item.coverVersion ?? "original" };
  }

  async function companyPage(user: UserRow, model: string) {
    const items = await releases.companyCovers(user.id, model);
    return items.map(publicCover);
  }

  const uploads = showcaseUploads();
  type Target = Pick<CoverScope, "id" | "link" | "coverVersion">;
  type Cover = Extract<ShowcaseRequest, { action: "cover" }>;
  type Upload = Omit<Cover, "source" | "file"> & { source: "upload"; pixels: Uint8Array };

  const previewUrl = (model: string, file: string) => origin + "/models/" + model + "/cover-preview/" + file;
  const unavailable = () => new ReleaseRefusal(404, "This cover is unavailable.");
  async function lookupCover(user: UserRow, model: string, target: Target, stale?: ReleaseRefusal) {
    const item = target.id === target.link
      ? (await releases.companyCovers(user.id, model)).find(r => r.link === target.link)
      : await releases.resolve(target.id, user.id);
    if (!item || item.model !== model) throw stale ?? unavailable();
    if (target.link !== item.link || target.coverVersion !== (item.coverVersion ?? "original")) {
      throw new ReleaseRefusal(409, "The cover, snapshot or access changed. Reload releases and check again.");
    }
    return item;
  }

  async function stageCover(user: UserRow, grantId: string, model: string, target?: Target, parts?: Record<string, string>) {
    if (!await db.assistantGrantExists(grantId)) throw unavailable();
    if (!target || !parts) {
      if (!(await releases.companyCovers(user.id, model)).length) await owner(user, model);
      return;
    }
    await lookupCover(user, model, target);
    const scope = { ...target, user: user.id, grantId, model };
    const file = await uploads.stage(scope, parts);
    if (!file) throw new ReleaseRefusal(422, "Check PNG format and size. If busy, retry after a preview expires.");
    try {
      await lookupCover(user, model, target);
      if (!await db.assistantGrantExists(grantId)) throw unavailable();
      const image = uploads.get(scope, file);
      if (!image) throw unavailable();
      return { file, renderPreview: previewUrl(model, file), image };
    } catch (error) {
      uploads.drop(file);
      throw error;
    }
  }

  async function previewCover(user: UserRow, model: string, file: string) {
    const row = uploads.preview(user.id, model, file);
    if (!row || !await db.assistantGrantExists(row.scope.grantId)) throw unavailable();
    await lookupCover(user, model, row.scope);
    const image = uploads.get(row.scope, file);
    if (!image) throw unavailable();
    return image;
  }

  async function cover(user: UserRow, model: string, request: Cover | Upload, apply: boolean, recheck: () => Promise<void>, grantId?: string, checkPermission?: () => void) {
    const delegated = request.id === request.link;
    if (delegated && request.source === "render") throw unavailable();
    const item = await lookupCover(user, model, request);
    const summary = (record: Release) => delegated ? { delegated: true, ...publicCover(record) } : describe(record);
    const stale = new ReleaseRefusal(409, "The cover, snapshot or access changed. Reload releases and check again.");
    if (item.link && request.consent !== true) throw stale;
    const staged = request.source === "upload" && !("pixels" in request) ? request.file : undefined;
    const stagedImage = () => {
      if (!staged || !grantId) throw unavailable();
      const { id, link, coverVersion } = request;
      const image = uploads.get({ user: user.id, model, grantId, id, link, coverVersion }, staged);
      if (!image) throw new ReleaseRefusal(409, "Cover upload expired or unavailable. Stage the image again.");
      return image;
    };
    const file = request.source === "render" && request.file ? await db.files.byId(request.file) : null;
    if (request.source === "render" && (!file || !await eligibleRender(fileStore, file, item.model, item.revision))) throw stale;
    const confirm = async () => {
      await recheck();
      // Only the second lookup in this request has a known prior target.
      // Keep new requests indistinguishable from an unavailable cover.
      const current = await lookupCover(user, model, request, stale);
      if (current.id !== item.id || current.link !== item.link || current.details !== item.details) throw stale;
    };
    if (!apply) {
      await confirm();
      if (request.source === "upload") stagedImage();
      return { action: "cover", ...summary(item), source: request.source, renderName: file?.name ?? "",
        renderPreview: staged ? previewUrl(model, staged) : file ? origin + "/models/" + item.model + "/releases/" + item.id + "/cover/" + file.id : null };
    }
    if (!allowSave(user.id)) throw new ReleaseRefusal(429, "Wait a minute before saving another cover.");
    let image: Uint8Array | undefined;
    if ("pixels" in request) {
      // Only fixed-size RGB pixels cross the boundary. No uploaded file, EXIF or embedded content.
      if (request.pixels.byteLength !== 960 * 540 * 3) throw new ReleaseRefusal(400, "Invalid cover size.");
      image = encodePng(request.pixels, 960, 540);
    } else if (request.source === "render" && file) {
      const rendered = await renderCover(fileStore, file, item.model, item.revision);
      if (!rendered) throw new ReleaseRefusal(422, "This render is unavailable. Choose a different image.");
      image = rendered;
    } else if (request.source === "auto") {
      image = await releases.automaticCover(item);
      if (!image && !item.customCover) throw new ReleaseRefusal(422, "Cannot generate this cover. Try again or choose an image.");
    }
    await confirm();
    // Read the exact staged pixels after the last await, including expiry.
    if (request.source === "upload" && !("pixels" in request)) image = stagedImage();
    checkPermission?.();
    const result = releases.setCover(item, image, request.source !== "auto");
    if (!result) throw new ReleaseRefusal(409, "Snapshot storage is full. Remove an old snapshot and try again.");
    if (staged) uploads.drop(staged);
    return { action: "cover", ...summary(result), source: request.source };
  }

  async function run(user: UserRow, model: string, revision: number, request: ShowcaseRequest,
    apply: boolean, recheck: () => Promise<void>, grantId?: string, checkPermission?: () => void): Promise<Record<string, unknown>> {
    const { action } = request;
    const stale = new ReleaseRefusal(409, "The snapshot or access changed. Reload releases and check again.");
    if (action === "cover") return cover(user, model, request, apply, async () => {
      if (request.source === "upload" && await revisionOf(model, model) !== revision) throw stale;
      await recheck();
    }, grantId, checkPermission);
    if (action === "status") {
      const access = await db.accessTo(user.id, model);
      if (access && access.access !== "owner") {
        await recheck();
        const listings = await companyPage(user, model);
        if (!listings.length) throw new ReleaseRefusal(403, "No public company covers available to manage on this model.");
        return { action, revision, delegated: true, releases: listings, files: [], covers: [], organizations: [] };
      }
      const info = await options(user, model);
      const confirmed = !!(await db.userById(user.id))?.email_confirmed_at;
      const companies = new Map(info.groups.map(group => [group.id, group.name]));
      await recheck();
      return { action, revision: info.revision, moreFiles: info.files.length > 100, moreOrganizations: info.groups.length > 100,
        organizations: info.groups.slice(0, 100).map(({ id, name }) => ({ id, name })),
        covers: info.covers.slice(0, 100).map(({ id, name, revision }) => ({ id, name, revision })),
        moreCovers: info.covers.length > 100,
        files: info.files.slice(0, 100).map(({ id, name, created_at }) => ({ id, name, createdAt: created_at })),
        releases: releases.mine(model, user.id).map(item => ({ ...describe(item),
          available: !!item.link && confirmed && (!item.organization || companies.get(item.organization) === item.company),
        })) };
    }
    await owner(user, model);
    if (request.action === "meetingLink" || request.action === "revokeMeetingLink") {
      if (!bookings || await revisionOf(model,model) !== revision) throw stale;
      const preview = await bookings.proposal(user.id,model,request);
      await recheck();
      if (!apply) return { ...preview, revision };
      if (!allowSave(user.id)) throw new ReleaseRefusal(429,"Wait a minute and try again.");
      return bookings.apply(user.id,model,request,recheck);
    }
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

  return { options, owner, run, cover, companyPage, stageCover, previewCover };
}
