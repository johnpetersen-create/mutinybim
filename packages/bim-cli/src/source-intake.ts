import { randomUUID } from "node:crypto";
import { link, lstat, mkdir, readdir, realpath, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { canonicalize, reviewSourceIntake, sha256HexOf, sourceAliasKey, type SourceIntakeReview } from "@permitzip/bim-kernel/received-files";
import { hashBytes, osCode, probeCandidate, readBounded, readManifest, readPin, SourceIntakeError,
  SourceReadBudget, SourceReadBudgetError, withinOrSame, type Manifest, type Mount, type SourceReadLimits } from "./source-intake-probe";

type Binding = Pick<Mount, "id" | "sentinel" | "files"> & { readonly root: string; readonly candidateId: string };
type Alias = {
  readonly id: string;
  readonly mountId: string;
  readonly fileId: string;
  readonly destination: string;
  readonly transfer: "copy" | "link";
  readonly sha256: string;
  /** Private evidence. This field is never included in the prepared report or history listing. */
  readonly original: { readonly root: string; readonly path: string };
};
type EntryBody = {
  readonly kind: "apply" | "undo";
  readonly ordinal: number;
  readonly parent: string | null;
  readonly projectId: string;
  readonly approvedPlan: string;
  readonly bindings: readonly Binding[];
  readonly additions: readonly Alias[];
  readonly removals: readonly string[];
  readonly reverses?: string;
};
const pin = { path: z.string(), sha256: z.string() };
const entryBodySchema: z.ZodType<EntryBody> = z.looseObject({
  kind: z.enum(["apply", "undo"]),
  ordinal: z.number(),
  parent: z.string().nullable(),
  projectId: z.string(),
  approvedPlan: z.string(),
  bindings: z.array(z.looseObject({
    id: z.string(), root: z.string(), candidateId: z.string(),
    sentinel: z.looseObject(pin), files: z.array(z.looseObject({ id: z.string(), ...pin })),
  })),
  additions: z.array(z.looseObject({
    id: z.string(), mountId: z.string(), fileId: z.string(), destination: z.string(), transfer: z.enum(["copy", "link"]), sha256: z.string(),
    original: z.looseObject({ root: z.string(), path: z.string() }),
  })),
  removals: z.array(z.string()),
  reverses: z.string().exactOptional(),
});
/** The fields the fingerprint and order checks read, before the rest of a receipt is trusted. */
const receiptSchema = z.looseObject({ receipt: z.unknown(), projectId: z.unknown(), ordinal: z.unknown(), parent: z.unknown() });
type Entry = EntryBody & { readonly receipt: string };
type ActiveAlias = { readonly row: Alias; readonly receipt: string };
interface Ledger {
  readonly head: string | null;
  readonly entries: readonly Entry[];
  readonly aliases: Map<string, ActiveAlias>;
  readonly bindings: Map<string, Binding>;
}

const fail = (text: string): never => { throw new SourceIntakeError(text); };
const digest = (kind: string, value: unknown) => `sha256:${sha256HexOf(canonicalize([kind, value]))}`;
const sequenceName = (ordinal: number) => `${String(ordinal).padStart(6, "0")}.json`;
const MAX_COPY_BATCH_BYTES = 256 * 1024 * 1024;
const MAX_RECEIPT_BYTES = 4 * 1024 * 1024;
const MAX_LEDGER_ENTRIES = 10_000;

async function optionalInfo(file: string) {
  try { return await lstat(file); }
  catch (error) { if (osCode(error) === "ENOENT") return undefined; throw error; }
}

async function subdirectory(store: string, name: "receipts" | "objects", create = false): Promise<string | undefined> {
  const child = path.join(store, name);
  if (create) {
    try { await mkdir(child, { mode: 0o700 }); }
    catch (error) { if (osCode(error) !== "EEXIST") throw error; }
  }
  const found = await optionalInfo(child);
  if (!found) return undefined;
  if (!found.isDirectory()) return fail("Use a private source intake store with ordinary receipt and object folders.");
  return child;
}

/** A store folder, made when it isn't there yet. */
async function privateFolder(store: string, name: "receipts" | "objects"): Promise<string> {
  return await subdirectory(store, name, true) ?? fail("The private source intake folder disappeared while it was being written.");
}

async function readLedger(store: string, projectId: string, budget?: SourceReadBudget): Promise<Ledger> {
  const aliases = new Map<string, ActiveAlias>();
  const bindings = new Map<string, Binding>();
  const directory = await subdirectory(store, "receipts");
  if (!directory) return { entries: [], aliases, bindings, head: null };
  const names = (await readdir(directory)).filter((name) => /^[0-9]{6}\.json$/.test(name)).sort();
  if (names.length >= MAX_LEDGER_ENTRIES) return fail("This local receipt history reached its review limit.");
  const entries: Entry[] = [];
  let head: string | null = null;
  for (const [i, name] of names.entries()) {
    const file = path.join(directory, name);
    if (name !== sequenceName(i + 1) || !(await lstat(file)).isFile()) return fail("The private receipt history is incomplete.");
    try {
      const saved: unknown = JSON.parse((await readBounded(file, MAX_RECEIPT_BYTES, budget)).toString("utf8"));
      const { receipt, ...stored } = receiptSchema.parse(saved);
      if (stored.projectId !== projectId) return fail("This private receipt store belongs to a different project.");
      if (stored.ordinal !== i + 1 || stored.parent !== head || typeof receipt !== "string" || receipt !== digest("source-intake-receipt-v1", stored)) {
        return fail("The private receipt history does not match its saved fingerprints.");
      }
      const body = entryBodySchema.parse(stored);
      for (const binding of body.bindings) bindings.set(binding.id, binding);
      for (const remove of body.removals) aliases.delete(remove);
      for (const row of body.additions) {
        const key = sourceAliasKey(row.destination);
        if (!key || aliases.has(key)) return fail("The private receipt contains a conflicting alias.");
        aliases.set(key, { row, receipt });
      }
      entries.push({ ...body, receipt });
      head = receipt;
    } catch (error) {
      if (error instanceof SourceIntakeError) throw error;
      return fail("A private source intake receipt cannot be read.");
    }
  }
  return { entries, aliases, bindings, head };
}

/** Publish a complete event once. The sequence slot is the compare-and-set. */
async function append(store: string, body: EntryBody): Promise<string> {
  const receipt = digest("source-intake-receipt-v1", body);
  const directory = await privateFolder(store, "receipts");
  const temp = path.join(directory, `.${randomUUID()}.tmp`);
  const target = path.join(directory, sequenceName(body.ordinal));
  const bytes = Buffer.from(JSON.stringify({ ...body, receipt }) + "\n");
  if (bytes.length > MAX_RECEIPT_BYTES) return fail("The projected receipt exceeds the local review limit.");
  await writeFile(temp, bytes, { flag: "wx", mode: 0o600, flush: true });
  try { await link(temp, target); }
  catch (error) {
    if (osCode(error) === "EEXIST") return fail("The local review history moved. Preview and approve the new plan.");
    return fail("The private receipt store could not publish this plan without overwriting. Use a local filesystem that supports hard links.");
  } finally { await unlink(temp); }
  return receipt;
}

function assertUnique(ids: readonly string[], label: string) {
  if (new Set(ids).size !== ids.length) fail(`Use distinct IDs for each ${label}.`);
}

async function checkStore(manifest: Manifest): Promise<string> {
  try {
    const store = await realpath(manifest.store);
    if (!(await lstat(store)).isDirectory()) return fail("The private source intake store must be a directory.");
    for (const { candidates } of manifest.mounts) for (const { root } of candidates) {
      let actual = root;
      try { actual = await realpath(root); } catch { /* An offline configured root must still be separate. */ }
      if ([root, actual].some((value) => withinOrSame(store, value) || withinOrSame(value, store))) {
        return fail("Use a separate private receipt store outside every configured source root.");
      }
    }
    return store;
  } catch (error) {
    if (error instanceof SourceIntakeError) throw error;
    return fail("Create a separate private source intake directory first.");
  }
}

async function prepare(manifest: Manifest, store: string, ledger: Ledger, budget?: SourceReadBudget) {
  assertUnique(manifest.mounts.map(({ id }) => id), "logical mount");
  // Replacing a binding replaces its whole file list. Every live link must still
  // resolve by ID and digest, even when this batch requests only other files.
  const pins = new Map(manifest.mounts.map((mount) => [mount.id, new Map(mount.files.map(({ id, sha256 }) => [id, sha256]))]));
  const brokenLinks = new Set<string>();
  const occupiedAliases: string[] = [];
  for (const { row } of ledger.aliases.values()) {
    occupiedAliases.push(row.destination);
    if (row.transfer !== "link") continue;
    const files = pins.get(row.mountId);
    if (files && files.get(row.fileId) !== row.sha256) brokenLinks.add(row.mountId);
  }
  const proofs = new Map<string, Binding>();
  const identityChanged: string[] = [];
  const witnesses = [];
  for (const mount of manifest.mounts) {
    assertUnique(mount.files.map(({ id }) => id), "pinned file");
    assertUnique(mount.candidates.map(({ id }) => id), "source candidate");
    const current = ledger.bindings.get(mount.id);
    const changed = brokenLinks.has(mount.id) || (current && current.sentinel.sha256 !== mount.sentinel.sha256);
    if (changed) identityChanged.push(mount.id);
    const candidates = [];
    for (const candidate of mount.candidates) {
      const probe = changed ? { status: "wrong" as const } : await probeCandidate(mount, candidate, store, budget);
      candidates.push({ id: candidate.id, status: probe.status });
      if (probe.root) proofs.set(`${mount.id}/${candidate.id}`, {
        id: mount.id, root: probe.root, candidateId: candidate.id, sentinel: mount.sentinel, files: mount.files,
      });
    }
    witnesses.push({ id: mount.id, candidates, pinnedFileIds: mount.files.map(({ id }) => id) });
  }
  const review = reviewSourceIntake({ mounts: witnesses, requests: manifest.requests, occupiedAliases });
  const verified = new Map<string, Binding>();
  const changes = [];
  for (const mount of review.mounts) {
    if (!mount.candidateId) continue;
    const binding = proofs.get(`${mount.id}/${mount.candidateId}`);
    if (!binding) return fail("A reviewed source folder has no saved proof. Preview the batch again.");
    verified.set(mount.id, binding);
    if (canonicalize(binding) !== canonicalize(ledger.bindings.get(mount.id) ?? null)) changes.push(binding);
  }
  const approval = digest("source-intake-preview-v1", { manifest, store, head: ledger.head, review, verified: Array.from(verified.values()) });
  const preview = { ...review, approval, bindingChanges: changes.map(({ id, candidateId }) => ({ id, candidateId })), identityChanged };
  const complete = witnesses.every(({ candidates }) => candidates.every(({ status }) => status !== "not-checked"));
  return { preview, verified, changes, complete };
}

function confirm(expected: string | undefined, actual: string): void {
  if (expected !== actual) fail("Nothing was recorded. Review the current plan and pass its exact digest with --approve-digest.");
}

async function prepareAliasFiles(review: SourceIntakeReview, verified: ReadonlyMap<string, Binding>, budget?: SourceReadBudget) {
  const additions: Alias[] = [];
  const copies = new Map<string, Buffer>();
  const ready = review.rows.filter(({ status }) => status === "ready");
  const copyPins = new Set(ready.filter(({ transfer }) => transfer === "copy").map(({ mountId, fileId }) => `${mountId}/${fileId}`));
  let copiedBytes = 0;
  try {
    // Recheck every pin before any receipt or object is written, including
    // files that did not have an alias in this batch.
    for (const binding of verified.values()) {
      await readPin(binding.root, binding.sentinel, budget);
      for (const file of binding.files) {
        const bytes = await readPin(binding.root, file, budget);
        if (copyPins.has(`${binding.id}/${file.id}`) && !copies.has(file.sha256)) {
          if ((copiedBytes += bytes.length) > MAX_COPY_BATCH_BYTES) return fail("The copies exceed 256 MiB. Preview smaller batches.");
          copies.set(file.sha256, bytes);
        }
      }
    }
    for (const row of ready) {
      const binding = verified.get(row.mountId);
      const file = binding?.files.find(({ id }) => id === row.fileId);
      if (!binding || !file) return fail("A reviewed file is no longer in its source folder's list. Preview the batch again.");
      additions.push({ id: row.id, mountId: row.mountId, fileId: row.fileId, destination: row.destination, transfer: row.transfer,
        sha256: file.sha256, original: { root: binding.root, path: file.path } });
    }
  } catch (error) {
    if (error instanceof SourceIntakeError) throw error;
    return fail("A source became unreadable after review. Preview the batch again.");
  }
  return { additions, copies };
}

async function saveCopies(store: string, projectId: string, copies: ReadonlyMap<string, Buffer>) {
  if (!copies.size) return;
  const directory = await privateFolder(store, "objects");
  const { localStoreProjectFile } = await import("@permitzip/bim-mcp-packs/drawings/local-files");
  const localStore = localStoreProjectFile(directory);
  for (const [sha, bytes] of copies) {
    const file = path.join(directory, sha);
    const info = await optionalInfo(file);
    if (info && !info.isFile()) return fail("A private copy's storage path is not a regular file.");
    const stored = await localStore({}, projectId, sha, bytes, "application/octet-stream");
    // Apply reserves this bounded read for every copy before touching the store.
    if (stored.existed && hashBytes(await readBounded(file, bytes.length)) !== sha) {
      return fail("The stored object does not match its hash. It was not overwritten.");
    }
  }
}

async function verifyAlias(store: string, ledger: Ledger, name?: string) {
  const key = name ? sourceAliasKey(name) : undefined;
  const live = key ? ledger.aliases.get(key) : undefined;
  if (!live) return fail("There is no current alias by that name.");
  const { row, receipt } = live;
  const result = { destination: row.destination, transfer: row.transfer, receipt, sha256: row.sha256 };
  try {
    if (row.transfer === "copy") {
      const directory = await subdirectory(store, "objects");
      const file = directory && path.join(directory, row.sha256);
      if (!file || !(await lstat(file)).isFile() || hashBytes(await readBounded(file)) !== row.sha256) return { ...result, status: "stale" };
    } else {
      const binding = ledger.bindings.get(row.mountId);
      const pin = binding?.files.find(({ id, sha256 }) => id === row.fileId && sha256 === row.sha256);
      if (!binding || !pin) return { ...result, status: "stale" };
      await readPin(binding.root, binding.sentinel);
      await readPin(binding.root, pin);
    }
  } catch { return { ...result, status: "stale" }; }
  return { ...result, status: "verified" };
}

export async function runLocalSourceIntake(action: string, manifestFile: string, options: ReadonlyMap<string, string>, limits?: SourceReadLimits) {
  const budget = ["health", "preview", "apply"].includes(action) ? new SourceReadBudget(limits) : undefined;
  try { return await executeLocalSourceIntake(action, manifestFile, options, budget); }
  catch (error) {
    if (error instanceof SourceReadBudgetError && action !== "apply") return { status: "not-checked", reason: error.message };
    throw error;
  }
}

async function executeLocalSourceIntake(action: string, manifestFile: string, options: ReadonlyMap<string, string>, budget?: SourceReadBudget) {
  const manifest = await readManifest(manifestFile, budget);
  const store = await checkStore(manifest);
  const ledger = await readLedger(store, manifest.projectId, budget);
  for (const { root } of ledger.bindings.values()) {
    let actual = root;
    try { actual = await realpath(root); } catch { /* The recorded inactive binding still counts. */ }
    if ([root, actual].some((value) => withinOrSame(store, value) || withinOrSame(value, store))) {
      return fail("Use a separate private receipt store outside every recorded source root.");
    }
  }
  const ordinal = ledger.entries.length + 1;
  if (action === "history") {
    return { status: "history", head: ledger.head, receipts: ledger.entries.map(({ receipt, kind, reverses, ordinal }) => ({ receipt, kind, reverses, ordinal })),
      aliases: Array.from(ledger.aliases.values(), ({ row, receipt }) => ({ destination: row.destination, transfer: row.transfer, receipt, sha256: row.sha256 })) };
  }
  if (action === "verify") return verifyAlias(store, ledger, options.get("alias"));
  if (action === "undo-preview" || action === "undo") {
    const reverses = options.get("receipt");
    const event = ledger.entries.find(({ receipt, kind }) => receipt === reverses && kind === "apply");
    if (!event) return fail("Choose an existing apply receipt from source history.");
    const rows = event.additions.map(({ destination }) => {
      const key = sourceAliasKey(destination);
      const current = key === undefined ? undefined : ledger.aliases.get(key);
      return { destination, status: current?.receipt === reverses ? "ready" : "no-longer-current" };
    });
    const approval = digest("source-intake-undo-v1", { store, projectId: manifest.projectId, head: ledger.head, reverses, rows });
    if (action === "undo-preview") return { status: "undo-preview", reverses, rows, approval };
    confirm(options.get("approve-digest"), approval);
    const removals = rows.filter(({ status }) => status === "ready")
      .map(({ destination }) => sourceAliasKey(destination) ?? fail("A saved alias has a name that can't be read."));
    if (!removals.length) return fail("None of this receipt's aliases are still current.");
    const receipt = await append(store, { ordinal, parent: ledger.head, projectId: manifest.projectId, kind: "undo",
      reverses: event.receipt, approvedPlan: approval, bindings: [], additions: [], removals });
    return { status: "reversed-aliases", receipt, reverses, rows };
  }
  const plan = await prepare(manifest, store, ledger, budget);
  if (!plan.complete) {
    const error = new SourceReadBudgetError();
    if (action === "apply") throw error;
    const { mounts, rows, identityChanged } = plan.preview;
    return { status: "not-checked", reason: error.message, mounts, rows, bindingChanges: [], identityChanged };
  }
  if (action === "health") return { status: "source-health", mounts: plan.preview.mounts, bindingChanges: plan.preview.bindingChanges,
    identityChanged: plan.preview.identityChanged };
  if (action === "preview") return plan.preview;
  if (action !== "apply") return fail("Choose source health, preview, apply, history, verify, undo-preview or undo.");
  confirm(options.get("approve-digest"), plan.preview.approval);
  const { additions, copies } = await prepareAliasFiles(plan.preview, plan.verified, budget);
  if (!additions.length && !plan.changes.length) return fail("No exact binding or eligible alias was found to record.");
  // Reserve the largest possible bounded readback before any object or receipt
  // writes, including when another normal apply publishes a copy in the meantime.
  for (const bytes of copies.values()) budget?.reserve(bytes.length + 1, 1);
  await saveCopies(store, manifest.projectId, copies);
  const receipt = await append(store, { ordinal, parent: ledger.head, projectId: manifest.projectId, kind: "apply",
    approvedPlan: plan.preview.approval, bindings: plan.changes, additions, removals: [] });
  return {
    status: plan.preview.rows.some(({ status }) => status !== "ready") ? "recorded-partial" : "recorded",
    receipt, bindingChanges: plan.preview.bindingChanges,
    rows: plan.preview.rows.map((row) => row.status === "ready" ? { ...row, status: "recorded" } : row),
  };
}
