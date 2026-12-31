// SPDX-License-Identifier: Apache-2.0
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { canonicalBytes, ifcOccurrenceKind, sha384Digest, type LinkedSurfaceElement, type LinkedSurfaceSource } from "@permitzip/bim-kernel";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import type { LinkedPointSample } from "@permitzip/bim-script";
import { CHILD_SHARES, execNodeWithin } from "../child-memory";
import { ShortOfMemoryError } from "../render/words";
import { MAX_ANSWER_BYTES } from "./answer";
import { LINKED_READS_BUSY, ReadersBusy } from "./busy";
import type { Column, Probe } from "./elevations";
import { revitSystems } from "./revit-systems";

type Index = { elements: LinkedSurfaceElement[]; skipped: number; columns?: Column[] };
/** Reads one version. `signal` ends when the run's time is up, and the read must then give back what it holds. */
export type Read = (id: string, bytes: number, adjustment: IfcReference["adjustment"], points?: readonly Probe[], signal?: AbortSignal) => Promise<Index>;
type WorkerElement = Omit<LinkedSurfaceElement, "name" | "kind"> & { name?: string; roof?: 1; owner?: number };
const named = (v: unknown): boolean => typeof v === "object" && v !== null && "globalId" in v && typeof v.globalId === "string" && "ifcClass" in v && typeof v.ifcClass === "string" && (!("roof" in v) || v.roof === 1) && (!("owner" in v) || typeof v.owner === "number");
const revitWords = z.array(z.object({ set: z.string(), name: z.string(), value: z.string(), cut: z.literal(true).optional() }));
/** What the worker prints. A slice's own schema checks each element's geometry before a script reads it. */
const workerAnswerSchema = z.object({
  elements: z.array(z.custom<WorkerElement>(named)),
  skipped: z.number(),
  /** What the elements' `owner` numbers stand for, each said once. */
  owners: z.array(z.object({
    typeClass: z.string().optional(), predefinedType: z.string().optional(),
    systems: z.array(z.object({ name: z.string().optional(), predefinedType: z.string().optional(), objectType: z.string().optional() })).optional(),
    revit: z.object({ own: revitWords, type: revitWords }).optional(),
  })).optional(),
  columns: z.array(z.custom<Column>((v) => typeof v === "object" && v !== null && "hits" in v && Array.isArray(v.hits))).optional(),
});
/** A registered link whose geometry isn't in `sources`. Its revision keeps a recheck of the registration whole. */
export interface UnreadLink { readonly linkId: string; readonly label: string; readonly revision: string }

/**
 * What one run may spend on links: reads started and their converted bytes, whatever their result, elements kept, and
 * time for all of them together. A caller gives up at about 60 s. A link past a limit is left out by name.
 */
const MAX_READS = 8, MAX_BYTES = 128 * 1024 ** 2, MAX_ELEMENTS = 50_000, MAX_MS = 30_000;
/** Links named in a note before it counts the rest. */
const NAMED = 4;
type Why = "not ready" | "failed" | "too large" | "no room" | "past the limit" | "unfinished" | "not reached";
const WHY: Record<Why, string> = {
  "not ready": "has no converted file to read",
  failed: "couldn't be read",
  "too large": "is too large to read",
  "no room": "was left out because this run reached its size limit",
  "past the limit": `is past the ${MAX_READS} links one run tries`,
  unfinished: "wasn't finished in time",
  "not reached": "wasn't reached in time",
};

/** "Structure" couldn't be read. Its clashes are unverified. */
function unreadNote(unread: readonly { readonly label: string; readonly why: Why }[]): string {
  const named = unread.slice(0, NAMED).map(({ label, why }) => `"${label}" ${WHY[why]}`);
  const more = unread.length > NAMED ? `, and ${unread.length - NAMED} more were not read` : "";
  return `Linked IFC not read: ${named.join(", ")}${more}. Clashes with ${unread.length === 1 ? "it" : "them"} are unverified.`;
}

const unavailable = { sources: [], note: "Linked IFC geometry unavailable or changed. Linked clashes are unverified." } as const;

/** `work`, or a rejection as soon as `signal` ends. `work` may never settle, so nothing may wait on it alone. */
function until<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => { reject(new Error("Out of time.")); };
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => { signal.removeEventListener("abort", stop); });
  });
}

/** Where a host keeps each linked version's Fragments file: the hosted app's managed files, or the local demo's folder. */
export interface FragmentFiles {
  open(id: string, bytes: number): Promise<{ readonly body: ReadableStream<Uint8Array> | NodeReadableStream<Uint8Array> | null } | null | undefined>;
}

/**
 * Index one linked version's Fragments in its own process, at the link's placement, as the viewer draws it.
 * The hosted app and the local dev server both read links through this one reader.
 */
export function fragmentReader(files: FragmentFiles): Read {
  const worker = fileURLToPath(new URL("./surface-worker.ts", import.meta.url));
  let active = 0;
  return async (id, bytes, { x, y, z, rotationDeg }, points, signal = AbortSignal.timeout(MAX_MS)) => {
    if (active >= 2) throw new ReadersBusy();
    active++;
    try {
      const folder = await mkdtemp(join(tmpdir(), "mutiny-reference-"));
      try {
        const opening = files.open(id, bytes);
        const file = await until(signal, opening).catch((err: unknown) => {
          // A file that opens after its run ended is closed again.
          void opening.then((late) => late?.body?.cancel()).catch(() => {});
          throw err;
        });
        if (!file?.body) throw new Error("Missing reference.");
        const input = join(folder, "model.frag");
        await pipeline(Readable.fromWeb(file.body as NodeReadableStream<Uint8Array>), createWriteStream(input, { flags: "wx" }), { signal });
        if ((await stat(input)).size !== bytes) throw new Error("Incomplete reference.");
        const probes = join(folder, "probes.json");
        if (points) await writeFile(probes, JSON.stringify(points), { flag: "wx", mode: 0o600 });
        const { stdout } = await execNodeWithin({ ...CHILD_SHARES.linkedSurfaces, signal },
          ["--max-old-space-size=1024", "--import", "tsx", worker, input, ...[x, y, z, rotationDeg].map(String), ...(points ? [probes] : [])], {
            maxBuffer: MAX_ANSWER_BYTES, env: { PATH: process.env.PATH, TMPDIR: folder },
          }).catch((err: unknown) => { throw err instanceof ShortOfMemoryError ? new ReadersBusy() : err; });
        // Keep the fragment worker independent of the full model runtime.
        const raw = workerAnswerSchema.parse(JSON.parse(stdout));
        const owners = raw.owners?.map(({ revit, ...said }) => {
          const named = revit ? revitSystems(revit.own, revit.type) : [];
          return { ...said, ...(named.length > 0 ? { revitSystems: named } : {}) };
        });
        return {
          skipped: raw.skipped, ...(raw.columns ? { columns: raw.columns } : {}),
          // A file that names an occurrence keeps that name. The class stands in only where it gives none.
          elements: raw.elements.map(({ roof, owner, ...el }) => ({
            ...el, ...(owner === undefined ? {} : owners?.[owner]), name: el.name || el.ifcClass, kind: ifcOccurrenceKind({ ifcClass: el.ifcClass, predefinedType: roof ? "ROOF" : null }),
          })),
        };
      } finally { await rm(folder, { recursive: true, force: true }); }
    } finally { active--; }
  };
}

/** One canonical entry in the complete Main IFC registration manifest pin. */
export interface LinkedRegistrationManifestEntry {
  readonly linkId: string;
  readonly sourceVersionId: string;
  readonly placement: IfcReference["adjustment"];
  readonly revision: string;
}

/** A link's revision: its model, its id, the version it shows and where it is placed. */
export function sourceRevision(model: string, ref: IfcReference): string {
  return createHash("sha256").update(JSON.stringify([model, ref.id, ref.currentVersionId, ref.adjustment])).digest("hex");
}

/**
 * Canonical CNSA 2.0 `sha384:` manifest pin digest for the complete Main IFC link set,
 * bound deterministically to the model (project), link count, and every link's id, active
 * source version, canonical placement, and revision. Sorted deterministically so reordered
 * link sets match while partial, added, removed, re-versioned, or moved sets never match.
 */
export function linkedRegistrationManifestDigest(model: string, refs: readonly IfcReference[]): string {
  const links: LinkedRegistrationManifestEntry[] = refs
    .map((ref) => ({
      linkId: ref.id,
      sourceVersionId: ref.currentVersionId,
      placement: {
        x: ref.adjustment.x,
        y: ref.adjustment.y,
        z: ref.adjustment.z,
        rotationDeg: ref.adjustment.rotationDeg,
      },
      revision: sourceRevision(model, ref),
    }))
    .sort((a, b) => a.linkId.localeCompare(b.linkId) || a.revision.localeCompare(b.revision));
  return sha384Digest(canonicalBytes({
    kind: "mutiny.linked-ifc-manifest/v1",
    model,
    count: links.length,
    links,
  }));
}

/** The revision of every linked file registered on `model`, to pin a read made for one of its copies. */
export function registeredRevisions(model: string, refs: readonly IfcReference[]): readonly string[] {
  return refs.map(ref => sourceRevision(model, ref));
}

/** Match the entire current registration before opening any fragment or plan source. */
export function matchesRegistration(model: string, refs: readonly IfcReference[], expected: readonly string[]): boolean {
  return expected.length > 0 && expected.length === refs.length && new Set(expected).size === expected.length &&
    refs.every(ref => expected.includes(sourceRevision(model, ref)));
}

/**
 * No ambient project key, shared selection or persistent geometry cache.
 * `expected` guards a read made for a working copy of `model`: an array pins the whole
 * registration, and "current" reads it as it stands. Both answer with `verify`, which the
 * caller runs again after the script and before an approved edit saves.
 *
 * `list` names every registered link, loaded or not, and throws when it can't read them all: an empty list is the
 * host's word that there are none (`registrationEmpty`), which a travel check may answer "clear" on.
 *
 * One link that can't be read leaves the others standing: `sources` holds what was read, and `unread` and the note name
 * the rest. A busy server is no link's fault, so it answers the whole read. A pinned read stands for the whole registration, so there one unread link still reads nothing.
 */
export function hostedSurfaces(list: (model: string) => Promise<readonly IfcReference[]>, read: Read) {
  return async (model: string, allowed: () => Promise<boolean>, points?: readonly Probe[], expected?: readonly string[] | "current"): Promise<{
    sources: readonly LinkedSurfaceSource[]; note: string | null; samples?: readonly LinkedPointSample[]; verify?: () => Promise<boolean>;
    manifestDigest?: string; currentRevisions?: readonly string[]; registrationEmpty?: true; unread?: readonly UnreadLink[];
  }> => {
    const time = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!/^[a-z0-9-]{1,100}$/.test(model) || !await allowed()) return unavailable;
      if (points && (!points.length || points.length > 32 || !points.every(p => Number.isFinite(p.xMm) && Number.isFinite(p.yMm)))) return unavailable;
      const samples = points?.map<LinkedPointSample>(({ xMm, yMm }) => ({ xMm, yMm, status: "no_hit", hits: [] }));
      const refs = await list(model);
      const snapshot = JSON.stringify(refs);
      const manifestDigest = linkedRegistrationManifestDigest(model, refs);
      // The caller can pin an entire current registration. Never use a pin as
      // an object key or let it select a subset of the obstacles.
      // Access can change during the list. Recheck before returning even a stale pin's replacement revisions.
      if (expected && expected !== "current" && !matchesRegistration(model, refs, expected)) {
        if (!await allowed()) return unavailable;
        return { ...unavailable, currentRevisions: registeredRevisions(model, refs) };
      }
      const verify = async () => {
        try {
          if (!await allowed()) return false;
          const now = await list(model);
          return linkedRegistrationManifestDigest(model, now) === manifestDigest &&
            snapshot === JSON.stringify(now) &&
            await allowed();
        } catch { return false; }
      };
      const sources: LinkedSurfaceSource[] = [];
      const missed: (UnreadLink & { readonly why: Why })[] = [];
      timer = setTimeout(() => { time.abort(); }, MAX_MS);
      let reads = 0, bytes = 0, count = 0, skipped = 0, faceCount = 0;
      let fitted = false;
      for (const ref of refs) {
        const revision = sourceRevision(model, ref);
        const miss = (why: Why) => { missed.push({ linkId: ref.id, label: ref.label.slice(0, 400), revision, why }); };
        const version = ref.versions.find(v => v.id === ref.currentVersionId);
        if (!version) { miss("not ready"); continue; }
        if (version.fragBytes > MAX_BYTES) { miss("too large"); continue; }
        if (reads >= MAX_READS) { miss("past the limit"); continue; }
        if (bytes + version.fragBytes > MAX_BYTES || count >= MAX_ELEMENTS) { miss("no room"); continue; }
        if (!time.signal.aborted && !await allowed()) return unavailable;
        // Checking access takes time too.
        if (time.signal.aborted) { miss("not reached"); continue; }
        reads++;
        bytes += version.fragBytes;
        let index: Index;
        try { index = await until(time.signal, read(version.id, version.fragBytes, ref.adjustment, points, time.signal)); }
        catch (err) {
          if (err instanceof ReadersBusy) return { sources: [], note: LINKED_READS_BUSY };
          miss(time.signal.aborted ? "unfinished" : "failed");
          continue;
        }
        if (index.elements.length > MAX_ELEMENTS) { miss("too large"); continue; }
        if (count + index.elements.length > MAX_ELEMENTS) { miss("no room"); continue; }
        count += index.elements.length;
        skipped += index.skipped;
        const discipline = ref.disciplines[0];
        samples?.forEach((sample, i) => {
          const column = index.columns?.[i];
          if (!column || column.partial || index.skipped) sample.status = "partial";
          for (const hit of column?.hits ?? []) {
            if (sample.hits.length >= 16) { sample.status = "partial"; break; }
            sample.hits.push({ ...hit, modelId: ref.id, revision });
            if (sample.status !== "partial") sample.status = sample.hits.length > 1 || hit.zMm.length > 2 ? "ambiguous" : "hit";
          }
        });
        // Share one budget across all hosted references, retaining every obstacle.
        const elements = index.elements.map(element => {
          if (element.straight) fitted = true;
          if (!element.trianglesMm) return element;
          const n = element.trianglesMm.length / 9;
          if (faceCount + n > 2048) {
            const { trianglesMm: _omitted, ...bounds } = element;
            return bounds;
          }
          faceCount += n;
          return element;
        });
        sources.push({
          modelId: ref.id, linkId: ref.id, versionId: version.id, versionIds: ref.versions.map((v) => v.id), label: ref.label.slice(0, 400), elements,
          discipline: discipline === "architecture" || discipline === "structure" || discipline === "mep" ? discipline : "other",
          revision,
          ...(index.skipped ? { partlyRead: true as const } : {}),
        });
      }
      const unread = missed.map(({ why: _why, ...link }) => link);
      const gap = missed.length ? unreadNote(missed) : null;
      // Pins name the whole registration, so part of it answers none of it.
      if (gap && (!sources.length || (expected && expected !== "current"))) return await verify() ? { sources: [], unread, note: gap } : unavailable;
      // The unread link may be right over a sampled point.
      if (gap) samples?.forEach(sample => { sample.status = "partial"; });
      const guard = { ...(expected ? { verify, manifestDigest } : {}), ...(gap ? { unread } : {}) };
      const say = (words: string) => gap ? `${gap} ${words}` : words;
      // An empty registration is evidence too. On a copy it must stay empty through approval.
      if (!refs.length) return await allowed() ? { sources, ...guard, note: null, registrationEmpty: true } : unavailable;
      if (!await verify()) return unavailable;
      const serviceNote = "Clash checks can use fitted axes and outside sizes for straight service runs. Verify precise clearances separately.";
      if (faceCount) return { sources, ...guard, ...(samples ? { samples } : {}), note: say(
        `Linked IFC: ${count} indexed, ${skipped} skipped. ${faceCount} roof/slab faces available for straight-run hard clashes, static clearance zones and stated host elevations. ${fitted ? serviceNote : "Other clash checks use bounds."} Verify openings and partial samples.`) };
      if (samples) return { sources, ...guard, samples, note: say(
        `Only linkedPointSamples reads mesh elevations. ${fitted ? serviceNote : "Linked clash checks and surfacesAt use bounds."} Verify partial or ambiguous samples.`) };
      if (fitted) return { sources, ...guard, note: say(`Linked IFC: ${count} indexed, ${skipped} skipped. ${serviceNote}`) };
      return { sources, ...guard, note: say(`Linked IFC review uses viewer geometry bounds only. ${count} indexed, ${skipped} skipped. Check precise clearances separately.`) };
    } catch { return unavailable; }
    finally { clearTimeout(timer); }
  };
}
