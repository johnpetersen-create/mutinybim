/**
 * Linked models for the local demo (issue #33): a person links an IFC file
 * from their computer, the dev server keeps it in one local folder, converts
 * it to Fragments for the 3D view and serves it back to the editor. One
 * person, one computer: the editor's `linkedModels` and `references` ports
 * (`packages/bim-editor/demo/local-linked-models.ts`) call these routes.
 *
 * What it trusts: nothing from the page names a file. Every file lives under
 * `dir/files/` with a name the server made (a random UUID), the page only
 * ever sends those ids, and each is checked against the pattern before it
 * touches a path. Uploads stop at 150 MB, must start like an IFC file, and
 * the file's text is never sent back to the page or written into a message.
 * Unlinking keeps a model's files (the editor promises that linking it again
 * is quick); delete the folder to free the space.
 */
import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { createReadStream, createWriteStream, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isRegistryIdShape } from "@permitzip/bim-kernel";
import { z } from "zod";

export const LINKED_ROUTE = "/api/local/linked-models/";
/** The same limit the hosted conversion has (`MAX_CONVERT_BYTES` in the editor's linked contract). */
export const MAX_LINKED_IFC_BYTES = 150 * 1024 * 1024;
/** A conversion that takes longer than this is stopped (the 49 MB sample takes well under a minute). */
const CONVERT_TIMEOUT_MS = 10 * 60 * 1000;
const CONVERT_HEAP_MB = 3072;

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const loopback = (ip: string | undefined) => ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";

type VersionStatus = "awaiting_upload" | "queued" | "converting" | "ready" | "failed";

interface StoredVersion {
  readonly id: string;
  readonly number: number;
  status: VersionStatus;
  error: string | null;
  readonly originalFileName: string;
  readonly declaredBytes: number;
  bytes: number | null;
  sha256: string | null;
  fragBytes: number | null;
  readonly createdAt: string;
  readyAt: string | null;
  readonly suppliedBy: { readonly name: string; readonly organization: string | null };
}

interface Adjustment {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly rotationDeg: number;
}

interface StoredReference {
  readonly id: string;
  readonly projectId: string;
  label: string;
  disciplines: readonly string[];
  contributor: { organization: string | null; contact: string | null } | null;
  currentVersionId: string | null;
  /** Newest first. */
  versions: StoredVersion[];
  adjustment: Adjustment;
  adjustedAt: string | null;
  /** Unlinked: gone from the project, its files kept (the editor promises linking again is quick). */
  unlinkedAt?: string;
}

interface Manifest {
  readonly version: 1;
  references: StoredReference[];
}

/** Converts `ifcPath` to `fragPath`; stoppable. Swapped out in tests. */
export type LinkedConverter = (input: { readonly ifcPath: string; readonly fragPath: string }) => {
  readonly result: Promise<{ readonly fragBytes: number }>;
  cancel(): void;
};

export class ConvertFailed extends Error {}

const CONVERT_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "linked-convert.ts");

/** Run `linked-convert.ts` in its own process with its own heap limit and a time limit. */
export const childProcessConverter: LinkedConverter = ({ ifcPath, fragPath }) => {
  const child = spawn(process.execPath, [`--max-old-space-size=${CONVERT_HEAP_MB}`, "--import", "tsx", CONVERT_SCRIPT, ifcPath, fragPath], {
    cwd: path.resolve(path.dirname(CONVERT_SCRIPT), "../../.."),
    // Only what node needs: the converter reads no settings of the dev server.
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", TMPDIR: process.env.TMPDIR ?? "" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  let stopped: string | null = null;
  child.stdout.on("data", (d: Buffer) => { if (out.length < 4096) out += d.toString("utf8"); });
  child.stderr.on("data", (d: Buffer) => console.error("[bim-devserver/linked] converter:", d.toString("utf8").slice(0, 2000).trimEnd()));
  const timer = setTimeout(() => {
    stopped = "Converting this file took longer than 10 minutes, so it was stopped. Export a smaller part of the model, then link it.";
    child.kill("SIGKILL");
  }, CONVERT_TIMEOUT_MS);
  const result = new Promise<{ fragBytes: number }>((resolve, reject) => {
    child.once("error", (err) => reject(err));
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      if (stopped) return reject(new ConvertFailed(stopped));
      const last = out.trim().split("\n").pop() ?? "";
      let answer: unknown = null;
      try { answer = JSON.parse(last); } catch { /* reported below */ }
      if (code === 0 && typeof answer === "object" && answer !== null && "ok" in answer && answer.ok === true && "fragBytes" in answer && typeof answer.fragBytes === "number") {
        return resolve({ fragBytes: answer.fragBytes });
      }
      if (signal === "SIGKILL" || /heap|memory/i.test(out)) return reject(new ConvertFailed("This file is too large to convert on this computer (it ran out of memory). Export a smaller part of the model, then link it."));
      reject(new ConvertFailed("This file couldn't be read as an IFC model. Export it again as IFC, then link it again."));
    });
  });
  return { result, cancel: () => { stopped = "Stopped."; child.kill("SIGKILL"); } };
};

const text = (max: number) => z.string().trim().min(1).max(max);
const discipline = z.string().max(100).refine(isRegistryIdShape, "Pick what the model shows from the list.");
const projectIdSchema = z.string().min(1).max(200);
const contributorSchema = z.object({ organization: z.string().trim().max(200).optional(), contact: z.string().trim().max(200).optional() }).strict();
const startSchema = z.object({
  projectId: projectIdSchema,
  byName: z.string().trim().max(60).optional(),
  request: z.object({
    fileName: z.string().min(1).max(255),
    bytes: z.number().int(),
    label: text(200),
    discipline,
    disciplines: z.array(discipline).min(1).max(16).optional(),
    contributor: contributorSchema.optional(),
    suppliedByName: z.string().trim().max(200).optional(),
    referenceId: z.string().regex(ID_RE).optional(),
  }),
}).strict();
const versionSchema = z.object({ projectId: projectIdSchema, versionId: z.string().regex(ID_RE) }).strict();
const metres = z.number().finite().min(-100_000).max(100_000);
const updateSchema = z.object({
  projectId: projectIdSchema,
  referenceId: z.string().regex(ID_RE),
  patch: z.object({
    currentVersionId: z.string().regex(ID_RE).optional(),
    adjustment: z.object({ x: metres, y: metres, z: metres, rotationDeg: z.number().finite().gt(-360).lt(360) }).strict().optional(),
    disciplines: z.array(discipline).min(1).max(16).optional(),
    contributor: contributorSchema.optional(),
  }).strict(),
}).strict();
const unlinkSchema = z.object({ projectId: projectIdSchema, referenceId: z.string().regex(ID_RE) }).strict();

/** Only the file's own name, with no folders and nothing a terminal or page would act on. */
function displayFileName(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? "";
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || "model.ifc";
}

const ZERO: Adjustment = { x: 0, y: 0, z: 0, rotationDeg: 0 };

/**
 * Where the 3D view puts the file: turned about its own origin, then moved
 * (IFC axes, metres, row-major, as the viewer's `ifcPlacement` reads it).
 * Null when the person hasn't moved it.
 */
export function placementRows(a: Adjustment): number[][] | null {
  if (a.x === 0 && a.y === 0 && a.z === 0 && a.rotationDeg === 0) return null;
  const r = (a.rotationDeg * Math.PI) / 180;
  const c = Math.cos(r);
  const s = Math.sin(r);
  return [[c, -s, 0, a.x], [s, c, 0, a.y], [0, 0, 1, a.z], [0, 0, 0, 1]];
}

/** Whether these bytes open like an IFC (STEP) file: optional byte-order mark and blank space, then `ISO-10303-21;`. */
export function looksLikeIfc(head: Buffer): boolean {
  const s = head.toString("latin1").replace(/^ï»¿/, "");
  return /^\s*ISO-10303-21;/.test(s);
}

export interface LocalLinkedModelsOptions {
  /** The folder this server keeps linked files in. Created when missing. */
  readonly dir: string;
  /** Whether this server serves the project a page asks about. */
  readonly servesProject: (projectId: string) => boolean;
  readonly convert?: LinkedConverter;
}

function send(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-content-type-options": "nosniff" }).end(JSON.stringify(body));
  return true;
}

async function requestJson(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += (chunk as Buffer).length;
    if (bytes > 64 * 1024) {
      req.resume();
      return null;
    }
    chunks.push(chunk as Buffer);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { return null; }
}

/** The local linked models: the store, its conversion queue and its routes. */
export class LocalLinkedModels {
  private readonly filesDir: string;
  private readonly manifestFile: string;
  private manifest: Manifest = { version: 1, references: [] };
  private saving: Promise<void> = Promise.resolve();
  private queue: string[] = [];
  private pumping: Promise<void> = Promise.resolve();
  private running: { readonly versionId: string; cancel(): void } | null = null;
  private readonly convert: LinkedConverter;
  private readonly ready: Promise<void>;

  constructor(private readonly options: LocalLinkedModelsOptions) {
    this.filesDir = path.join(options.dir, "files");
    this.manifestFile = path.join(options.dir, "linked-models.json");
    this.convert = options.convert ?? childProcessConverter;
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    await mkdir(this.filesDir, { recursive: true });
    if (!existsSync(this.manifestFile)) return;
    try {
      const raw = JSON.parse(await readFile(this.manifestFile, "utf8")) as Manifest;
      if (raw?.version !== 1 || !Array.isArray(raw.references)) throw new Error("unknown manifest shape");
      this.manifest = raw;
    } catch (err) {
      console.error("[bim-devserver/linked] the linked models list could not be read; starting with none", { file: this.manifestFile, err });
      this.manifest = { version: 1, references: [] };
      return;
    }
    // A conversion that was running when the server stopped did not finish.
    let changed = false;
    for (const ref of this.manifest.references) {
      for (const v of ref.versions) {
        if (v.status === "queued" || v.status === "converting") {
          v.status = "failed";
          v.error = "The local server stopped while this converted. Press Try again.";
          changed = true;
        }
      }
    }
    if (changed) await this.save();
  }

  /** Settles once no conversion is running and every save of the list is on disk. */
  async idle(): Promise<void> {
    await this.ready;
    await this.pumping;
    await this.saving;
  }

  private save(): Promise<void> {
    const body = JSON.stringify(this.manifest, null, 2);
    const next = this.saving.then(async () => {
      const tmp = `${this.manifestFile}.${randomUUID()}.tmp`;
      await writeFile(tmp, body, "utf8");
      await rename(tmp, this.manifestFile);
    });
    this.saving = next.catch((err: unknown) => console.error("[bim-devserver/linked] saving the linked models list failed", err));
    return next;
  }

  private ifcPath(versionId: string): string {
    if (!ID_RE.test(versionId)) throw new Error("not a version id");
    return path.join(this.filesDir, `${versionId}.ifc`);
  }

  private fragPath(versionId: string): string {
    if (!ID_RE.test(versionId)) throw new Error("not a version id");
    return path.join(this.filesDir, `${versionId}.frag`);
  }

  private references(projectId: string): StoredReference[] {
    return this.manifest.references.filter((r) => r.projectId === projectId && !r.unlinkedAt);
  }

  private findVersion(projectId: string, versionId: string): { ref: StoredReference; version: StoredVersion } | null {
    for (const ref of this.references(projectId)) {
      const version = ref.versions.find((v) => v.id === versionId);
      if (version) return { ref, version };
    }
    return null;
  }

  /** The panel's list (`LinkedModelsResponse`). */
  async list(projectId: string) {
    await this.ready;
    return {
      canEdit: true,
      revitModel: null,
      autodeskExport: null,
      docsImports: [],
      references: this.references(projectId).map((r) => ({
        id: r.id,
        label: r.label,
        discipline: r.disciplines[0] ?? "other",
        disciplines: r.disciplines,
        contributor: r.contributor,
        source: "ifc_upload",
        isProjectModel: false,
        currentVersionId: r.currentVersionId,
        adjustment: r.adjustment,
        adjustedAt: r.adjustedAt,
        docsItem: null,
        versions: r.versions.map((v) => ({
          id: v.id,
          number: v.number,
          status: v.status,
          error: v.error,
          source: "ifc_upload",
          originalFileName: v.originalFileName,
          suppliedBy: v.suppliedBy,
          bytes: v.bytes,
          createdAt: v.createdAt,
          placementBasis: v.status === "ready" ? "file_origin" : null,
          reviewState: "accepted",
          alignment: v.status === "ready" ? "automatic" : "pending",
          alignmentNote: null,
          alignmentRemedy: null,
          readyAt: v.readyAt,
        })),
      })),
    };
  }

  /** What the editor's session loads in 3D (`EditorReferenceInfo[]`): each model's shown, converted version. */
  async sessionReferences(projectId: string) {
    await this.ready;
    return this.references(projectId).flatMap((r) => {
      const v = r.versions.find((x) => x.id === r.currentVersionId && x.status === "ready");
      if (!v || v.fragBytes === null) return [];
      return [{
        id: r.id,
        label: r.label,
        discipline: r.disciplines[0] === "mep" ? "mep" : "architecture",
        bytes: v.fragBytes,
        url: `${LINKED_ROUTE}file/${v.id}.frag`,
        ifcPlacement: placementRows(r.adjustment),
        source: "linked",
      }];
    });
  }

  async startUpload(input: z.infer<typeof startSchema>): Promise<{ status: number; body: unknown }> {
    await this.ready;
    const { projectId, request } = input;
    const fileName = displayFileName(request.fileName);
    if (!/\.ifc$/i.test(fileName)) return { status: 400, body: { error: "Choose an IFC file (.ifc)." } };
    if (request.bytes <= 0) return { status: 400, body: { error: "That file is empty." } };
    if (request.bytes > MAX_LINKED_IFC_BYTES) return { status: 413, body: { error: `This file is too large to link here (the limit is 150 MB). Export a smaller part of the model, such as one building or phase.` } };
    const disciplines = request.disciplines && request.disciplines.length > 0 ? [request.discipline, ...request.disciplines.filter((d) => d !== request.discipline)] : [request.discipline];
    const supplier = request.suppliedByName?.trim() || null;
    const version: StoredVersion = {
      id: randomUUID(),
      number: 1,
      status: "awaiting_upload",
      error: null,
      originalFileName: fileName,
      declaredBytes: request.bytes,
      bytes: null,
      sha256: null,
      fragBytes: null,
      createdAt: new Date().toISOString(),
      readyAt: null,
      suppliedBy: { name: input.byName?.trim() || "You", organization: supplier },
    };
    let ref: StoredReference;
    if (request.referenceId) {
      const existing = this.references(projectId).find((r) => r.id === request.referenceId);
      if (!existing) return { status: 404, body: { error: "That linked model isn't here any more. Reload the page." } };
      ref = existing;
      ref.versions.unshift({ ...version, number: (ref.versions[0]?.number ?? 0) + 1 });
    } else {
      const contributor = request.contributor && (request.contributor.organization || request.contributor.contact)
        ? { organization: request.contributor.organization || null, contact: request.contributor.contact || null } : null;
      ref = { id: randomUUID(), projectId, label: request.label, disciplines, contributor, currentVersionId: null, versions: [version], adjustment: ZERO, adjustedAt: null };
      this.manifest.references.push(ref);
    }
    await this.save();
    console.log("[bim-devserver/linked] upload started", { referenceId: ref.id, versionId: version.id, bytes: request.bytes });
    return { status: 200, body: { referenceId: ref.id, versionId: version.id, sourcePath: `upload/${version.id}` } };
  }

  /** Write the uploaded bytes to the version's own file, once. */
  async receive(req: IncomingMessage, versionId: string): Promise<{ status: number; body: unknown }> {
    await this.ready;
    const found = this.manifest.references.flatMap((ref) => ref.versions.map((version) => ({ ref, version }))).find((x) => x.version.id === versionId);
    if (!found || found.version.status !== "awaiting_upload" || found.version.bytes !== null) {
      req.resume();
      return { status: 409, body: { error: "This upload isn't waiting for a file. Start linking the model again." } };
    }
    const declared = Number(req.headers["content-length"] ?? "-1");
    if (declared > MAX_LINKED_IFC_BYTES || (declared >= 0 && declared !== found.version.declaredBytes)) {
      req.resume();
      return { status: 413, body: { error: "This file isn't the size that was announced, or is over 150 MB." } };
    }
    const target = this.ifcPath(versionId);
    const part = `${target}.part`;
    const hash = createHash("sha256");
    let bytes = 0;
    let head = Buffer.alloc(0);
    const out = createWriteStream(part, { flags: "wx" });
    try {
      for await (const chunk of req.iterator({ destroyOnReturn: false })) {
        const b = chunk as Buffer;
        bytes += b.length;
        if (bytes > MAX_LINKED_IFC_BYTES || bytes > found.version.declaredBytes) {
          req.resume();
          throw new ConvertFailed("This file is larger than was announced, or over 150 MB.");
        }
        if (head.length < 1024) head = Buffer.concat([head, b.subarray(0, 1024 - head.length)]);
        hash.update(b);
        if (!out.write(b)) await new Promise<void>((resolve) => out.once("drain", resolve));
      }
      await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
      if (bytes === 0) throw new ConvertFailed("That file is empty.");
      if (bytes !== found.version.declaredBytes) throw new ConvertFailed("The upload stopped before the whole file arrived. Try again.");
      if (!looksLikeIfc(head)) throw new ConvertFailed("This isn't an IFC file (it doesn't start like one). Export the model as IFC, then link it.");
      await rename(part, target);
    } catch (err) {
      out.destroy();
      await rm(part, { force: true });
      const message = err instanceof ConvertFailed ? err.message : "The file couldn't be saved on this computer. Try again.";
      if (!(err instanceof ConvertFailed)) console.error("[bim-devserver/linked] saving an upload failed", { versionId, err });
      found.version.status = "failed";
      found.version.error = message;
      await this.save();
      return { status: 400, body: { error: message } };
    }
    found.version.bytes = bytes;
    found.version.sha256 = hash.digest("hex");
    await this.save();
    return { status: 200, body: { ok: true } };
  }

  async queueConvert(projectId: string, versionId: string): Promise<{ status: number; body: unknown }> {
    await this.ready;
    const found = this.findVersion(projectId, versionId);
    if (!found) return { status: 404, body: { error: "That linked model version isn't here any more. Reload the page." } };
    const { version } = found;
    if (version.status === "queued" || version.status === "converting") return { status: 200, body: { ok: true } };
    if (version.status === "ready") return { status: 200, body: { ok: true } };
    if (version.bytes === null || !existsSync(this.ifcPath(versionId))) {
      return { status: 409, body: { error: version.error ?? "The file didn't finish uploading. Link the model again." } };
    }
    version.status = "queued";
    version.error = null;
    await this.save();
    this.queue.push(versionId);
    this.pumping = this.pumping.then(() => this.pump());
    return { status: 200, body: { ok: true } };
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    const versionId = this.queue.shift();
    if (!versionId) return;
    const found = this.manifest.references.flatMap((ref) => ref.versions.map((version) => ({ ref, version }))).find((x) => x.version.id === versionId);
    if (!found || found.version.status !== "queued") return this.pump();
    const { ref, version } = found;
    version.status = "converting";
    await this.save();
    const fragPath = this.fragPath(versionId);
    await rm(fragPath, { force: true });
    const t0 = Date.now();
    // The same file converted before (linked earlier, or unlinked and linked again): reuse that conversion.
    const same = version.sha256 === null ? undefined : this.manifest.references.flatMap((r) => r.versions)
      .find((v) => v !== version && v.sha256 === version.sha256 && v.status === "ready" && existsSync(this.fragPath(v.id)));
    const job = same
      ? { result: copyFile(this.fragPath(same.id), fragPath).then(() => ({ fragBytes: same.fragBytes ?? 0 })), cancel: () => undefined }
      : this.convert({ ifcPath: this.ifcPath(versionId), fragPath });
    this.running = { versionId, cancel: job.cancel };
    try {
      const { fragBytes } = await job.result;
      const size = (await stat(fragPath)).size;
      if (size !== fragBytes || size === 0) throw new ConvertFailed("The converted model came out empty. Export the model again as IFC, then link it.");
      version.status = "ready";
      version.fragBytes = size;
      version.readyAt = new Date().toISOString();
      // A newly ready version is shown, the way a new upload replaces the old one.
      if (this.manifest.references.includes(ref)) ref.currentVersionId = version.id;
      console.log("[bim-devserver/linked] converted", { referenceId: ref.id, versionId, ifcBytes: version.bytes, fragBytes: size, ms: Date.now() - t0, reused: same?.id ?? null });
    } catch (err) {
      version.status = "failed";
      version.error = err instanceof ConvertFailed ? err.message : "This file couldn't be converted. Try again.";
      if (!(err instanceof ConvertFailed)) console.error("[bim-devserver/linked] the conversion failed", { versionId, err });
      else console.log("[bim-devserver/linked] conversion refused", { versionId, reason: version.error });
      await rm(fragPath, { force: true });
    } finally {
      this.running = null;
    }
    await this.save();
    return this.pump();
  }

  async update(input: z.infer<typeof updateSchema>): Promise<{ status: number; body: unknown }> {
    await this.ready;
    const ref = this.references(input.projectId).find((r) => r.id === input.referenceId);
    if (!ref) return { status: 404, body: { error: "That linked model isn't here any more. Reload the page." } };
    const { patch } = input;
    if (patch.currentVersionId !== undefined) {
      const v = ref.versions.find((x) => x.id === patch.currentVersionId);
      if (!v || v.status !== "ready") return { status: 409, body: { error: "Only a converted version can be shown." } };
      ref.currentVersionId = v.id;
    }
    if (patch.adjustment) {
      ref.adjustment = patch.adjustment;
      ref.adjustedAt = new Date().toISOString();
    }
    if (patch.disciplines) ref.disciplines = [...new Set(patch.disciplines)];
    if (patch.contributor) ref.contributor = { organization: patch.contributor.organization || null, contact: patch.contributor.contact || null };
    await this.save();
    return { status: 200, body: { ok: true } };
  }

  async unlink(projectId: string, referenceId: string): Promise<{ status: number; body: unknown }> {
    await this.ready;
    const ref = this.references(projectId).find((r) => r.id === referenceId);
    if (!ref) return { status: 404, body: { error: "That linked model isn't here any more. Reload the page." } };
    // Gone from the project; its files stay in the folder, so linking the same file again needs no new conversion.
    ref.unlinkedAt = new Date().toISOString();
    for (const v of ref.versions) {
      if (this.running?.versionId === v.id) this.running.cancel();
      this.queue = this.queue.filter((id) => id !== v.id);
    }
    await this.save();
    console.log("[bim-devserver/linked] unlinked", { referenceId });
    return { status: 200, body: { ok: true } };
  }

  /** The converted file of a version this project shows, or null. */
  async fragFile(versionId: string): Promise<string | null> {
    await this.ready;
    if (!ID_RE.test(versionId)) return null;
    const known = this.manifest.references.some((r) => !r.unlinkedAt && r.versions.some((v) => v.id === versionId && v.status === "ready"));
    if (!known) return null;
    const file = this.fragPath(versionId);
    return existsSync(file) ? file : null;
  }

  /** The routes; false when the address isn't one of them. */
  handler() {
    return async (req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> => {
      if (!url.pathname.startsWith(LINKED_ROUTE)) return false;
      if (!loopback(req.socket.remoteAddress) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
        || (req.headers.origin && req.headers.origin !== url.origin) || req.headers["sec-fetch-site"] === "cross-site") {
        req.resume();
        return send(res, 403, { error: "Open the editor on this computer to use its linked models." });
      }
      const action = url.pathname.slice(LINKED_ROUTE.length);
      const projectOk = (id: string) => this.options.servesProject(id);
      if (req.method === "GET" && (action === "list" || action === "references")) {
        const projectId = url.searchParams.get("projectId") ?? "";
        if (!projectIdSchema.safeParse(projectId).success || !projectOk(projectId)) return send(res, 404, { error: "This local server doesn't serve that project." });
        return send(res, 200, action === "list" ? await this.list(projectId) : { references: await this.sessionReferences(projectId) });
      }
      const frag = action.match(/^file\/([0-9a-f-]{36})\.frag$/);
      if (req.method === "GET" && frag?.[1]) {
        const file = await this.fragFile(frag[1]);
        if (!file) return send(res, 404, { error: "This linked model file was not found." });
        const size = (await stat(file)).size;
        res.writeHead(200, { "content-type": "application/octet-stream", "content-length": String(size), "cache-control": "no-store", "x-content-type-options": "nosniff" });
        createReadStream(file).pipe(res);
        return true;
      }
      const upload = action.match(/^upload\/([0-9a-f-]{36})$/);
      if (upload?.[1]) {
        if (req.method !== "PUT" || !ID_RE.test(upload[1])) {
          req.resume();
          return send(res, 405, { error: "Upload the file with PUT." });
        }
        const r = await this.receive(req, upload[1]);
        return send(res, r.status, r.body);
      }
      if (req.method !== "POST" || req.headers["content-type"]?.split(";")[0]?.trim() !== "application/json") {
        req.resume();
        return send(res, req.method === "GET" ? 404 : 405, { error: "No such linked models action." });
      }
      const body = await requestJson(req);
      if (body === null) return send(res, 400, { error: "That request wasn't readable. Reload the page and try again." });
      const parse = <T>(schema: z.ZodType<T>): T | null => {
        const p = schema.safeParse(body);
        return p.success ? p.data : null;
      };
      if (action === "start-upload") {
        const input = parse(startSchema);
        if (!input) return send(res, 400, { error: "That request is missing what linking needs (the file's name, size, a label and what it shows)." });
        if (!projectOk(input.projectId)) return send(res, 404, { error: "This local server doesn't serve that project." });
        const r = await this.startUpload(input);
        return send(res, r.status, r.body);
      }
      if (action === "convert") {
        const input = parse(versionSchema);
        if (!input || !projectOk(input.projectId)) return send(res, 400, { error: "That request is missing the version to convert." });
        const r = await this.queueConvert(input.projectId, input.versionId);
        return send(res, r.status, r.body);
      }
      if (action === "update") {
        const input = parse(updateSchema);
        if (!input || !projectOk(input.projectId)) return send(res, 400, { error: "That change can't be saved: check the numbers (metres, and a turn under 360 degrees)." });
        const r = await this.update(input);
        return send(res, r.status, r.body);
      }
      if (action === "unlink") {
        const input = parse(unlinkSchema);
        if (!input || !projectOk(input.projectId)) return send(res, 400, { error: "That request is missing the linked model to unlink." });
        const r = await this.unlink(input.projectId, input.referenceId);
        return send(res, r.status, r.body);
      }
      return send(res, 404, { error: "No such linked models action." });
    };
  }
}
