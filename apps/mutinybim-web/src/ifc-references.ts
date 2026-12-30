// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { ifcChange, ifcReference, type IfcReference } from "@permitzip/bim-script/model-files";
import { hostedPlans } from "./ifc-plan-backgrounds";
import { CHILD_SHARES, execNodeWithin } from "@permitzip/bim-mcp";
import { fragmentReader, hostedSurfaces, registeredRevisions } from "@permitzip/bim-mcp/linked-ifc";
import type { WebRest } from "./db-supabase";
import type { ManagedFiles } from "./managed-files";
import type { HostedUploads, Upload } from "./uploads";

const row = z.object({ revision: z.int(), data: ifcReference });
const derived = "ifc-derived";
export type IfcChangeOutcome =
  | { readonly ok: true; readonly referenceId: string; readonly versionId: string | null }
  | { readonly ok: false; readonly reason: "invalid" | "stale" | "busy" | "converting" | "convert" | "denied" | "limit" | "save_failed" };
type ConvertOutcome =
  | { readonly ok: true; readonly file: { id: string; fileId: string; fragBytes: number; originalFileName: string; bytes: number; createdAt: string } }
  | { readonly ok: false; readonly reason: "invalid" | "busy" | "converting" | "convert" | "denied" | "save_failed" };
export function placement({ x, y, z, rotationDeg }: IfcReference["adjustment"]) {
  if (!x && !y && !z && !rotationDeg) return null;
  const angle = rotationDeg * Math.PI / 180;
  const c = Math.cos(angle), s = Math.sin(angle);
  return [[c, -s, 0, x], [s, c, 0, y], [0, 0, 1, z], [0, 0, 0, 1]];
}

/** Update file appends a version to the same placed reference. */
export function withIfcVersion(previous: IfcReference | undefined, id: string,
  input: Extract<z.infer<typeof ifcChange>, { action: "link" }>, file: IfcReference["versions"][number]): IfcReference {
  return { ...(previous ?? {
    id, label: input.label, disciplines: input.disciplines ?? [input.discipline], contributor: input.contributor ?? null,
    adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, adjustedAt: null,
  }), currentVersionId: file.id, versions: [file, ...(previous?.versions ?? [])] };
}

/** A durable, unsigned path to the upload, pinned to the version shown in the panel. */
function sourceDownload(model: string, ref: IfcReference) {
  const version = ref.versions.find(v => v.id === ref.currentVersionId);
  if (!version) return {};
  const query = new URLSearchParams({ referenceId: ref.id, versionId: version.id });
  return { sourceIfcDownloadPath: `/api/models/${encodeURIComponent(model)}/uploads/${version.fileId}?download&${query}` };
}

export function ifcReferences(db: WebRest, uploads: HostedUploads, fragments: ManagedFiles) {
  let activeConversion: { readonly model: string; readonly fileId: string } | null = null;
  // A link has no row until its file is converted, so an empty list read while one is being added isn't the whole answer.
  // Only this process knows: while two overlap in a deploy, the other can still read no links until the row is saved.
  const adding: string[] = [];
  // Track only reads currently in flight. A change can begin and complete during a list request.
  const reading = new Map<string, Set<{ changed: boolean }>>();
  function whileAdding<Rest extends unknown[], T>(work: (model: string, ...rest: Rest) => Promise<T>) {
    return async (model: string, ...rest: Rest) => {
      adding.push(model);
      for (const read of reading.get(model) ?? []) read.changed = true;
      try {
        return await work(model, ...rest);
      } finally {
        adding.splice(adding.indexOf(model), 1);
      }
    };
  }
  async function everyLink(model: string) {
    const read = { changed: adding.includes(model) };
    const reads = reading.get(model) ?? new Set<{ changed: boolean }>();
    reads.add(read);
    reading.set(model, reads);
    try {
      const links = await list(model);
      if (read.changed && !links.length) throw new Error("A link to this model changed during this read.");
      return links;
    } finally {
      reads.delete(read);
      if (!reads.size) reading.delete(model);
    }
  }
  async function list(model: string) {
    // Not `selectRows`: it reads a malformed reply as no rows, and no rows here means no links.
    const { data } = await db.request("/rest/v1/web_ifc_references?" + new URLSearchParams({ model_id: "eq." + model, order: "id" }));
    return row.array().parse(data).map(r => ({ ...r.data, referenceRevision: r.revision }));
  }
  async function convert(model: string, fileId: string, allowed: () => Promise<boolean>, confirmSharedModel?: boolean): Promise<ConvertOutcome> {
    const item = await uploads.find(model, fileId, "edit");
    if (!item || item.category !== "ifc" || item.size_bytes > 150 * 1024 ** 2) return { ok: false, reason: "invalid" };
    if (item.audience === "editors" && confirmSharedModel !== true) return { ok: false, reason: "invalid" };
    if (!await allowed()) return { ok: false, reason: "denied" };
    if (activeConversion) {
      return { ok: false, reason: activeConversion.model === model && activeConversion.fileId === fileId ? "converting" : "busy" };
    }
    activeConversion = { model, fileId };
    try {
      const folder = await mkdtemp(join(tmpdir(), "mutiny-ifc-"));
      try {
        const source = await uploads.open(item);
        if (!source) return { ok: false, reason: "invalid" };
        const input = join(folder, "source.ifc"), output = join(folder, "model.frag");
        await pipeline(Readable.fromWeb(source.body as NodeReadableStream<Uint8Array>), createWriteStream(input, { flags: "wx" }));
        if ((await stat(input)).size !== item.size_bytes) return { ok: false, reason: "invalid" };
        if (!await allowed()) return { ok: false, reason: "denied" };
        // Reuse the standalone converter, never its single-user HTTP server.
        const worker = createRequire(join(process.cwd(), "package.json")).resolve("@permitzip/bim-devserver/src/linked-convert.ts");
        try {
          await execNodeWithin(CHILD_SHARES.ifcConversion, ["--max-old-space-size=2048", "--import", "tsx", worker, input, output], {
            timeout: 600000, maxBuffer: 65536, env: { PATH: process.env.PATH, TMPDIR: folder },
          });
        } catch {
          return { ok: false, reason: "convert" };
        }
        const size = (await stat(output)).size;
        if (!size || size > 512 * 1024 ** 2) return { ok: false, reason: "convert" };
        if (!await allowed()) return { ok: false, reason: "denied" };
        const id = randomUUID();
        // Aborted or competing writes are reaped. Publication consumes the cleanup row atomically.
        await db.request("/rest/v1/storage_cleanup", { method: "POST", body: {
          id, storage_backend_id: derived, after_time: new Date(Date.now() + 3600000).toISOString(),
        } });
        if (!await fragments.put(id, size, createReadStream(output), allowed)) {
          return { ok: false, reason: await allowed() ? "save_failed" : "denied" };
        }
        return { ok: true, file: { id, fileId, fragBytes: size, originalFileName: item.name, bytes: item.size_bytes, createdAt: new Date().toISOString() } };
      } finally {
        await rm(folder, { recursive: true, force: true });
      }
    } finally { activeConversion = null; }
  }
  const applyChange = whileAdding(async (model: string, user: string, name: string, body: unknown, allowed: () => Promise<boolean>,
    expected?: Pick<IfcReference, "id" | "currentVersionId" | "adjustment"> & { referenceRevision: number }): Promise<IfcChangeOutcome> => {
    const parsed = ifcChange.safeParse(body);
    if (!parsed.success) return { ok: false, reason: "invalid" };
    const input = parsed.data;
    const existing = input.referenceId ? await db.selectOne("web_ifc_references", {
      model_id: "eq." + model, id: "eq." + input.referenceId,
    }) : null;
    if (input.referenceId && !existing) return { ok: false, reason: "invalid" };
    const previous = existing ? row.parse(existing) : null;
    const id = input.referenceId ?? randomUUID();
    // The normal save compares p_revision atomically. Also pin what a person
    // saw before approval, including changes made while the prompt was open.
    if (expected && (input.action !== "update" || !previous || id !== expected.id || previous.data.id !== id ||
      previous.revision !== expected.referenceRevision || previous.data.currentVersionId !== expected.currentVersionId ||
      JSON.stringify(previous.data.adjustment) !== JSON.stringify(expected.adjustment))) return { ok: false, reason: "stale" };
    let data: IfcReference | null = null;
    let version: string | null = null;
    if (input.action === "link") {
      const versions = previous?.data.versions ?? [];
      if (versions.length >= 50) return { ok: false, reason: "limit" };
      const converted = await convert(model, input.fileId, allowed, input.confirmSharedModel);
      if (!converted.ok) return converted;
      version = converted.file.id;
      const suppliedBy = { name, organization: input.suppliedByName || null };
      data = withIfcVersion(previous?.data, id, input, { ...converted.file, number: versions.length + 1, suppliedBy });
    } else if (input.action === "update") {
      if (!previous) return { ok: false, reason: "invalid" };
      const { currentVersionId, adjustment } = input.patch;
      if (currentVersionId && !previous.data.versions.some(v => v.id === currentVersionId)) return { ok: false, reason: "invalid" };
      data = { ...previous.data, ...input.patch, adjustedAt: adjustment ? new Date().toISOString() : previous.data.adjustedAt };
    }
    if (!await allowed()) return { ok: false, reason: "denied" };
    const saved = await db.rpc("web_save_ifc", { p_user: user, p_model: model, p_id: id, p_revision: previous?.revision ?? 0,
      p_data: data, p_version: version });
    return saved === true
      ? { ok: true, referenceId: id, versionId: data?.currentVersionId ?? null }
      : { ok: false, reason: "save_failed" };
  });
  return {
    // Unloaded and incomplete links still count. A malformed response cannot prove absence.
    async registrationEmpty(model: string) {
      const query = new URLSearchParams({ model_id: "eq." + model, select: "id", limit: "1" });
      const { data } = await db.request(`/rest/v1/web_ifc_references?${query}`);
      return Array.isArray(data) && data.length === 0;
    },
    /** The registration as it stands, without opening a file. */
    revisions: async (model: string) => registeredRevisions(model, await list(model)),
    plans: hostedPlans(list, uploads, placement),
    surfaces: hostedSurfaces(everyLink, fragmentReader(fragments)),
    async panel(model: string, canEdit: boolean) {
      const refs = await list(model);
      const references = await Promise.all(refs.map(async r => {
        const version = r.versions.find(v => v.id === r.currentVersionId);
        const allowDownload = canEdit || (version ? !!(await uploads.find(model, version.fileId, "view")) : false);
        return {
          ...r, ...(allowDownload ? sourceDownload(model, r) : {}), discipline: r.disciplines[0], source: "ifc_upload", isProjectModel: false, docsItem: null,
          versions: r.versions.map(v => ({
            ...v, status: "ready", source: "ifc_upload", error: null, placementBasis: "file_origin", reviewState: "accepted",
            alignment: "automatic", alignmentNote: null, alignmentRemedy: null, readyAt: v.createdAt,
          })),
        };
      }));
      return { canEdit, revitModel: null, autodeskExport: null, docsImports: [], references };
    },
    async isCurrentSource(model: string, item: Upload, query: URLSearchParams) {
      const reference = z.tuple([z.uuid()]).safeParse(query.getAll("referenceId"));
      const version = z.tuple([z.uuid()]).safeParse(query.getAll("versionId"));
      if (!reference.success || !version.success || item.category !== "ifc" || item.model_id !== model || !item.committed) return false;
      const stored = await db.selectOne("web_ifc_references", { model_id: "eq." + model, id: "eq." + reference.data[0] });
      if (!stored) return false;
      const ref = row.parse(stored).data;
      return ref.id === reference.data[0] && ref.currentVersionId === version.data[0]
        && ref.versions.some(v => v.id === ref.currentVersionId && v.fileId === item.id && v.bytes === item.size_bytes);
    },
    async session(model: string) {
      return (await list(model)).flatMap(r => {
        const version = r.versions.find(v => v.id === r.currentVersionId);
        return version ? [{ id: r.id, label: r.label, discipline: r.disciplines[0] === "mep" ? "mep" : "architecture",
          bytes: version.fragBytes, url: "/api/models/" + model + "/uploads/ifc/" + version.id,
          ifcPlacement: placement(r.adjustment), source: "linked" }] : [];
      });
    },
    async open(model: string, id: string) {
      const version = (await list(model)).flatMap(r => r.versions).find(v => v.id === id);
      return version ? fragments.open(id, version.fragBytes) : null;
    },
    conversionStatus(model: string): { readonly busy: boolean; readonly fileId: string | null } {
      if (!activeConversion) return { busy: false, fileId: null };
      return { busy: true, fileId: activeConversion.model === model ? activeConversion.fileId : null };
    },
    changeOutcome: applyChange,
    async change(model: string, user: string, name: string, body: unknown, allowed: () => Promise<boolean>,
      expected?: Pick<IfcReference, "id" | "currentVersionId" | "adjustment"> & { referenceRevision: number }) {
      const outcome = await applyChange(model, user, name, body, allowed, expected);
      return outcome.ok ? outcome : null;
    },
    async reap() {
      const expired = z.uuid().array().parse(await db.rpc("web_reap_uploads", { p_backend: derived }));
      for (const id of expired) {
        await fragments.remove(id);
        await db.request("/rest/v1/storage_cleanup?id=eq." + id, { method: "DELETE" });
      }
    },
  };
}
