import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { access, open, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type { SourceAliasRequest, SourceCandidateStatus } from "@permitzip/bim-kernel";
import { PlainError } from "./options";

const HASH = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9._-]{1,80}$/;
const MAX_SOURCE_BYTES = 64 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;

export interface SourcePin {
  readonly path: string;
  readonly sha256: string;
}

export interface Candidate {
  readonly id: string;
  readonly root: string;
  readonly readOnly: boolean;
}

export interface Mount {
  readonly id: string;
  readonly sentinel: SourcePin;
  readonly files: readonly (SourcePin & { readonly id: string })[];
  readonly candidates: readonly Candidate[];
}

export interface Manifest {
  readonly projectId: string;
  readonly store: string;
  readonly mounts: readonly Mount[];
  readonly requests: readonly SourceAliasRequest[];
}

export class SourceIntakeError extends PlainError {}

export class SourceReadBudgetError extends SourceIntakeError {
  constructor() {
    super("Not checked: the local source review read limit was reached. Nothing was recorded. Review fewer or smaller files.");
  }
}

export interface SourceReadLimits {
  readonly bytes: number;
  readonly files: number;
}

const REVIEW_READ_LIMITS = { bytes: 512 * 1024 * 1024, files: 2048 };

/** One shared limit for the whole review. Count attempts before opening, and bytes before allocating. */
export class SourceReadBudget {
  private bytes: number;
  private files: number;

  constructor(limits: SourceReadLimits = REVIEW_READ_LIMITS) {
    this.bytes = limits.bytes;
    this.files = limits.files;
  }

  reserve(bytes: number, files: number): void {
    if (this.bytes < bytes || this.files < files) throw new SourceReadBudgetError();
    this.bytes -= bytes;
    this.files -= files;
  }
}

const message = (text: string): never => { throw new SourceIntakeError(text); };
export const osCode = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
export const hashBytes = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return message("Expected an object in the source intake manifest.");
  return value as Record<string, unknown>;
}

function rows(value: unknown, limit: number, label: string): readonly unknown[] {
  if (!Array.isArray(value) || value.length > limit) return message(`Give at most ${limit} ${label} in a list.`);
  return value;
}

function id(value: unknown): string {
  if (typeof value !== "string" || !ID.test(value)) return message("Each project, mount, candidate, file and request needs an opaque ID made of letters, digits, dot, dash or underscore.");
  return value;
}

function text(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 1024 || /[\p{Cc}]/u.test(value)) return message("Give a file, folder or destination name without control characters.");
  return value;
}

function pin(value: unknown): SourcePin {
  const raw = record(value);
  const file = text(raw.path);
  if (file.split("/").some((part) => !part || part === "." || part === ".." || /[<>:"|?*\\]/.test(part) || /[ .]$/.test(part))) {
    return message("A pinned file needs a relative path using forward slashes inside its declared root.");
  }
  if (typeof raw.sha256 !== "string" || !HASH.test(raw.sha256)) return message("A source or sentinel pin needs a 64-digit lowercase SHA-256.");
  return { path: file, sha256: raw.sha256 };
}

export async function readManifest(file: string, budget?: SourceReadBudget): Promise<Manifest> {
  const base = path.dirname(path.resolve(file));
  let raw: unknown;
  try { raw = JSON.parse((await readBounded(file, MAX_MANIFEST_BYTES, budget)).toString("utf8")); }
  catch (error) {
    if (error instanceof SourceReadBudgetError) throw error;
    return message("The local source intake manifest is not readable as JSON, or exceeds 1 MiB.");
  }
  const input = record(raw);
  return {
    projectId: id(input.projectId), store: path.resolve(base, text(input.store)),
    mounts: rows(input.mounts, 32, "mounts").map((mount) => {
      const m = record(mount);
      return {
        id: id(m.id), sentinel: pin(m.sentinel),
        files: rows(m.files, 100, "file pins per mount").map((file) => ({ id: id(record(file).id), ...pin(file) })),
        candidates: rows(m.candidates, 8, "roots per mount").map((candidate) => {
          const c = record(candidate);
          if (c.readOnly !== undefined && typeof c.readOnly !== "boolean") return message("readOnly is true or false.");
          return { id: id(c.id), root: path.resolve(base, text(c.root)), readOnly: c.readOnly === true };
        }),
      };
    }),
    requests: rows(input.requests, 150, "requests").map((request) => {
      const r = record(request);
      if (r.transfer !== "copy" && r.transfer !== "link") return message("A request must choose copy or link.");
      return { id: id(r.id), mountId: id(r.mountId), fileId: id(r.fileId), destination: text(r.destination), transfer: r.transfer };
    }),
  };
}

export function withinOrSame(root: string, value: string): boolean {
  const relative = path.relative(root, value);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

/** Cap the read even if the file grows between stat and read; never open a write handle. */
export async function readBounded(file: string, limit = MAX_SOURCE_BYTES, budget?: SourceReadBudget): Promise<Buffer> {
  budget?.reserve(0, 1);
  if (!(await stat(file)).isFile()) return message("A pinned source is not a regular file.");
  const handle = await open(file, "r");
  try {
    const info = await handle.stat();
    if (info.size > limit && budget) throw new SourceReadBudgetError();
    if (!info.isFile() || info.size > limit) return message("A pinned source is not a regular file, or is above the local read limit.");
    // One extra byte detects a file that grew after the size check.
    budget?.reserve(info.size + 1, 0);
    const buffer = Buffer.alloc(info.size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total !== info.size) return message("A source changed while it was being read.");
    return buffer.subarray(0, total);
  } finally { await handle.close(); }
}

export async function readPin(root: string, file: SourcePin, budget?: SourceReadBudget): Promise<Buffer> {
  const physical = await realpath(path.join(root, ...file.path.split("/")));
  if (!withinOrSame(root, physical)) return message("A pinned file is outside its declared root.");
  const bytes = await readBounded(physical, undefined, budget);
  if (hashBytes(bytes) !== file.sha256) return message("A source does not match its saved hash.");
  return bytes;
}

export type CandidateProbe = { readonly status: SourceCandidateStatus; readonly root?: string };

export async function probeCandidate(mount: Mount, candidate: Candidate, store: string, budget?: SourceReadBudget): Promise<CandidateProbe> {
  let root: string;
  try {
    root = await realpath(candidate.root);
    if (!(await stat(root)).isDirectory()) return { status: "wrong" };
  } catch { return { status: "disconnected" }; }
  if (withinOrSame(root, store) || withinOrSame(store, root)) return { status: "wrong" };
  try {
    for (const pin of [mount.sentinel, ...mount.files]) await readPin(root, pin, budget);
  } catch (error) {
    if (error instanceof SourceReadBudgetError) return { status: "not-checked" };
    const code = osCode(error);
    return { status: code === "ENOENT" || code === "ENOTDIR" ? "missing" : code ? "disconnected" : "wrong" };
  }
  if (candidate.readOnly) return { status: "read-only", root };
  try { await access(root, constants.W_OK); return { status: "available", root }; }
  catch { return { status: "read-only", root }; }
}
