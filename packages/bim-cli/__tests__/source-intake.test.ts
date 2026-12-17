/** @jest-environment node */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runLocalSourceIntake } from "../src/source-intake";
import type { SourceReadLimits } from "../src/source-intake-probe";

const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const option = (...entries: readonly [string, string][]) => new Map(entries);
const approval = (answer: unknown): string => (answer as { approval: string }).approval;
const receipt = (answer: unknown): string => (answer as { receipt: string }).receipt;

describe("private local source intake", () => {
  let base: string;
  let manifest: string;
  const file = (name: string) => path.join(base, name);
  const call = (action: string, opts = option(), limits?: SourceReadLimits) => runLocalSourceIntake(action, manifest, opts, limits);
  const original = "synthetic field note";
  const drawing = "synthetic drawing bytes";
  const sentinel = "synthetic source identity v1";
  const contents = () => ({
    projectId: "test-project", store: "private",
    mounts: [{ id: "survey", sentinel: { path: "identity.txt", sha256: hash(sentinel) },
      candidates: [{ id: "old", root: "old" }, { id: "new", root: "new", readOnly: true },
        { id: "wrong", root: "wrong" }, { id: "missing", root: "missing" }],
      files: [{ id: "sheet", path: "Original drawing.dxf", sha256: hash(drawing) },
        { id: "note", path: "Original note.txt", sha256: hash(original) }] }],
    requests: [
      { id: "one", mountId: "survey", fileId: "sheet", destination: "Drawings/Issued.dxf", transfer: "copy" },
      { id: "two", mountId: "survey", fileId: "note", destination: "Drawings/Notes.txt", transfer: "link" },
      { id: "three", mountId: "survey", fileId: "note", destination: "Hold/Clash.txt", transfer: "link" },
      { id: "four", mountId: "survey", fileId: "note", destination: "HOLD/clash.TXT", transfer: "copy" },
    ],
  });

  beforeEach(async () => {
    base = await mkdtemp(path.join(await realpath(tmpdir()), "mutiny-source-intake-"));
    manifest = file("manifest.json");
    for (const dir of ["new", "wrong", "missing", "private"]) await mkdir(file(dir));
    await writeFile(file("new/identity.txt"), sentinel);
    await writeFile(file("new/Original drawing.dxf"), drawing);
    await writeFile(file("new/Original note.txt"), original);
    await writeFile(file("missing/identity.txt"), sentinel);
    await writeFile(file("wrong/identity.txt"), "not this source");
    await writeFile(manifest, JSON.stringify(contents()));
  });

  afterEach(async () => {
    const root = await realpath(tmpdir());
    if (path.dirname(base) === root && path.basename(base).startsWith("mutiny-source-intake-")) await rm(base, { recursive: true, force: true });
  });

  it("finds exactly one verified read-only root and records only conflict-free aliases after exact approval", async () => {
    const health = await call("health");
    expect(health).toMatchObject({ mounts: [{ status: "read-only", candidateId: "new", candidates: [
      { id: "old", status: "disconnected" }, { id: "new", status: "read-only" },
      { id: "wrong", status: "wrong" }, { id: "missing", status: "missing" },
    ] }] });
    const preview = await call("preview");
    expect(preview).toMatchObject({ status: "partial", rows: [
      { status: "ready" }, { status: "ready" }, { status: "collision" }, { status: "collision" },
    ] });
    expect(JSON.stringify(preview)).not.toMatch(/Original|private\b|\bidentity\.txt\b/);
    expect(await readdir(file("private"))).toEqual([]);
    await expect(call("apply", option(["approve-digest", "not-the-preview"]))).rejects.toThrow("exact digest");
    expect(await readdir(file("private"))).toEqual([]);
    const applied = await call("apply", option(["approve-digest", approval(preview)]));
    expect(applied).toMatchObject({ status: "recorded-partial", rows: [
      { status: "recorded" }, { status: "recorded" }, { status: "collision" }, { status: "collision" },
    ] });
    expect((await readFile(file(`private/objects/${hash(drawing)}`))).toString()).toBe(drawing);
    expect(await readdir(file("private/objects"))).toEqual([hash(drawing)]);
    expect((await readdir(file("new"))).sort()).toEqual(["Original drawing.dxf", "Original note.txt", "identity.txt"]);
    expect(await call("verify", option(["alias", "drawings/notes.txt"]))).toMatchObject({ status: "verified", transfer: "link" });
    const history = await call("history");
    expect(JSON.stringify(history)).not.toContain("Original");
    const raw = await readFile(file("private/receipts/000001.json"), "utf8");
    expect(raw).toContain("Original drawing.dxf");
    expect(raw).toContain("Original note.txt");

    const undo = await call("undo-preview", option(["receipt", receipt(applied)]));
    expect(undo).toMatchObject({ rows: [{ status: "ready" }, { status: "ready" }] });
    await expect(call("undo", option(["receipt", receipt(applied)], ["approve-digest", approval(preview)]))).rejects.toThrow("exact digest");
    await expect(call("undo", option(["receipt", receipt(applied)], ["approve-digest", approval(undo)]))).resolves.toMatchObject({ status: "reversed-aliases" });
    expect(await call("history")).toMatchObject({ aliases: [], receipts: [{ kind: "apply" }, { kind: "undo", reverses: receipt(applied) }] });
    expect(await readFile(file("private/receipts/000001.json"), "utf8")).toBe(raw);
    expect((await readFile(file(`private/objects/${hash(drawing)}`))).toString()).toBe(drawing);
    expect((await readFile(file("new/Original note.txt"))).toString()).toBe(original);
  });

  it("aborts the whole approved batch when an original changes", async () => {
    const preview = await call("preview");
    await writeFile(file("new/Original note.txt"), "different bytes after review");
    expect(await call("health")).toMatchObject({ mounts: [{ status: "wrong" }] });
    await expect(call("apply", option(["approve-digest", approval(preview)]))).rejects.toThrow("exact digest");
    expect(await readdir(file("private"))).toEqual([]);
    expect((await readFile(file("new/Original drawing.dxf"))).toString()).toBe(drawing);
  });

  it("refuses ambiguity and accepts a renamed root only after a new review with identical pins", async () => {
    const first = await call("preview");
    await call("apply", option(["approve-digest", approval(first)]));
    await rename(file("new"), file("renamed"));
    expect(await call("verify", option(["alias", "Drawings/Notes.txt"]))).toMatchObject({ status: "stale" });
    const next = contents();
    next.mounts[0]!.candidates.push({ id: "renamed", root: "renamed", readOnly: true });
    await mkdir(file("mirror"));
    await writeFile(file("mirror/identity.txt"), sentinel);
    await writeFile(file("mirror/Original drawing.dxf"), drawing);
    await writeFile(file("mirror/Original note.txt"), original);
    const ambiguous = structuredClone(next);
    ambiguous.mounts[0]!.candidates.push({ id: "mirror", root: "mirror", readOnly: false });
    await writeFile(manifest, JSON.stringify(ambiguous));
    expect(await call("health")).toMatchObject({ mounts: [{ status: "ambiguous" }], bindingChanges: [] });
    await writeFile(manifest, JSON.stringify(next));
    const relink = await call("preview");
    expect(relink).toMatchObject({ status: "blocked", bindingChanges: [{ id: "survey", candidateId: "renamed" }] });
    expect(await call("apply", option(["approve-digest", approval(relink)]))).toMatchObject({ status: "recorded-partial" });
    expect(await call("verify", option(["alias", "Drawings/Notes.txt"]))).toMatchObject({ status: "verified" });
    // A changed identity cannot silently replace a bound logical source, even
    // if the replacement manifest would otherwise look completely consistent.
    next.mounts[0]!.sentinel.sha256 = hash("different source");
    await writeFile(file("renamed/identity.txt"), "different source");
    await writeFile(manifest, JSON.stringify(next));
    expect(await call("health")).toMatchObject({ identityChanged: ["survey"], bindingChanges: [] });
  });

  it.each(["omit", "replace"])("blocks a batch that would %s a live link's pin until undo", async (change) => {
    const first = await call("apply", option(["approve-digest", approval(await call("preview"))]));
    const next = contents();
    const mount = next.mounts[0]!;
    next.requests = [{ ...next.requests[0]!, destination: "Review/Second.dxf" }];
    if (change === "omit") {
      mount.files = mount.files.filter(({ id }) => id !== "note");
    } else {
      await writeFile(file("new/Replacement.txt"), "replacement");
      mount.files[1] = { id: "note", path: "Replacement.txt", sha256: hash("replacement") };
    }
    await writeFile(manifest, JSON.stringify(next));
    expect(await call("health")).toMatchObject({ identityChanged: ["survey"], bindingChanges: [] });
    const blocked = await call("preview");
    expect(blocked).toMatchObject({ status: "blocked", rows: [{ status: "source-unavailable" }], bindingChanges: [] });
    await expect(call("apply", option(["approve-digest", approval(blocked)]))).rejects.toThrow("No exact binding");
    expect(await call("history")).toMatchObject({ head: receipt(first) });
    expect(await call("verify", option(["alias", "Drawings/Notes.txt"]))).toMatchObject({ status: "verified" });

    const undo = await call("undo-preview", option(["receipt", receipt(first)]));
    await call("undo", option(["receipt", receipt(first)], ["approve-digest", approval(undo)]));
    const released = await call("preview");
    expect(released).toMatchObject({ status: "ready", identityChanged: [] });
    expect(await call("apply", option(["approve-digest", approval(released)]))).toMatchObject({ status: "recorded" });
  });

  it("allows a copied pin to drop out while a live link moves with identical bytes", async () => {
    await call("apply", option(["approve-digest", approval(await call("preview"))]));
    const next = contents();
    next.requests = [];
    await rename(file("new/Original note.txt"), file("new/Moved.txt"));
    next.mounts[0]!.files = [{ id: "note", path: "Moved.txt", sha256: hash(original) }];
    await writeFile(manifest, JSON.stringify(next));
    const preview = await call("preview");
    expect(preview).toMatchObject({ identityChanged: [], bindingChanges: [{ id: "survey" }] });
    await call("apply", option(["approve-digest", approval(preview)]));
    for (const alias of ["Drawings/Issued.dxf", "Drawings/Notes.txt"]) {
      expect(await call("verify", option(["alias", alias]))).toMatchObject({ status: "verified" });
    }
  });

  it("reports incomplete inventory without selecting the first match or issuing a preview approval", async () => {
    const config = contents();
    config.mounts[0]!.candidates = [{ id: "new", root: "new", readOnly: true }, { id: "mirror", root: "mirror" }];
    await mkdir(file("mirror"));
    await writeFile(file("mirror/identity.txt"), sentinel);
    await writeFile(file("mirror/Original drawing.dxf"), drawing);
    await writeFile(file("mirror/Original note.txt"), original);
    await writeFile(manifest, JSON.stringify(config));
    expect(await call("health")).toMatchObject({ mounts: [{ status: "ambiguous" }] });
    const limits = { bytes: 10_000, files: 4 }; // manifest plus three reads of the first candidate
    for (const action of ["health", "preview"]) {
      const result = await call(action, option(), limits);
      expect(result).toMatchObject({ status: "not-checked", bindingChanges: [],
        mounts: [{ status: "not-checked", candidates: [{ status: "read-only" }, { status: "not-checked" }] }] });
      expect(result).not.toHaveProperty("approval");
      expect(JSON.stringify(result)).not.toContain("candidateId");
    }
    await expect(call("apply", option(), limits)).rejects.toThrow("Not checked");
    expect(await readdir(file("private"))).toEqual([]);
  });

  it("counts the combined bytes of ordinary, individually small files", async () => {
    const config = contents();
    config.mounts[0]!.candidates = [{ id: "new", root: "new" }];
    const manifestText = JSON.stringify(config);
    await writeFile(manifest, manifestText);
    const throughFirstPin = [manifestText, sentinel, drawing].reduce((total, text) => total + Buffer.byteLength(text) + 1, 0);
    const preview = await call("preview", option(), { bytes: throughFirstPin, files: 10 });
    expect(preview).toMatchObject({ status: "not-checked", mounts: [{ status: "not-checked" }] });
    expect(preview).not.toHaveProperty("approval");
    expect(await readdir(file("private"))).toEqual([]);
  });

  it("checks apply re-reads and possible copy readback before writing anything", async () => {
    const config = contents();
    config.mounts[0]!.candidates = [{ id: "new", root: "new" }];
    await writeFile(manifest, JSON.stringify(config));
    // Preview consumes four reads. Apply must also reread three approved pins
    // and leave space for the potential existing-copy check.
    const preview = await call("preview", option(), { bytes: 10_000, files: 4 });
    expect(preview).toMatchObject({ status: "partial", approval: expect.any(String) });
    for (const files of [4, 7]) {
      await expect(call("apply", option(["approve-digest", approval(preview)]), { bytes: 10_000, files }))
        .rejects.toThrow("Not checked");
      expect(await readdir(file("private"))).toEqual([]);
      expect(await readFile(file("new/Original drawing.dxf"), "utf8")).toBe(drawing);
    }
    await expect(call("apply", option(["approve-digest", approval(preview)]), { bytes: 10_000, files: 8 }))
      .resolves.toMatchObject({ status: "recorded-partial" });
    expect(await readdir(file("private/receipts"))).toEqual(["000001.json"]);
  });

  it("counts existing receipts in the same review budget", async () => {
    const config = contents();
    config.mounts[0]!.candidates = [{ id: "new", root: "new" }];
    await writeFile(manifest, JSON.stringify(config));
    const first = await call("preview");
    await call("apply", option(["approve-digest", approval(first)]));
    const prior = await readFile(file("private/receipts/000001.json"));
    const limits = { bytes: 10_000, files: 1 }; // only the manifest can be read
    const preview = await call("preview", option(), limits);
    expect(preview).toMatchObject({ status: "not-checked", reason: expect.stringContaining("Not checked") });
    expect(preview).not.toHaveProperty("approval");
    await expect(call("apply", option(["approve-digest", approval(first)]), limits)).rejects.toThrow("Not checked");
    expect(await readdir(file("private/receipts"))).toEqual(["000001.json"]);
    expect(await readFile(file("private/receipts/000001.json"))).toEqual(prior);
  });

  it("publishes one receipt for the same preview approved by two ordinary CLI processes", async () => {
    const config = contents();
    config.mounts[0]!.candidates = [{ id: "new", root: "new", readOnly: true }];
    config.requests = [config.requests[1]!];
    await writeFile(manifest, JSON.stringify(config));
    const preview = await call("preview");
    const apply = () => new Promise<{ code: number | string; stdout: string; stderr: string }>((resolve) => {
      const args = [path.join(__dirname, "../bin/mutiny.mjs"), "source", "apply", manifest, "--approve-digest", approval(preview), "--json"];
      execFile(process.execPath, args, { encoding: "utf8", timeout: 60_000 }, (error, stdout, stderr) => {
        resolve({ code: error?.code ?? (error ? "unknown" : 0), stdout, stderr });
      });
    });
    const results = await Promise.all([apply(), apply()]);
    expect(results.map(({ code }) => code).sort()).toEqual([0, 1]);
    const winner = results.find(({ code }) => code === 0)!;
    expect(JSON.parse(winner.stdout)).toMatchObject({ status: "recorded", rows: [{ status: "recorded" }] });
    expect(results.find(({ code }) => code === 1)?.stderr).toMatch(/exact digest|review history moved/);
    expect(await readdir(file("private"))).toEqual(["receipts"]);
    expect(await readdir(file("private/receipts"))).toEqual(["000001.json"]);
    expect(await readFile(file("new/identity.txt"), "utf8")).toBe(sentinel);
    expect(await readFile(file("new/Original drawing.dxf"), "utf8")).toBe(drawing);
    expect(await readFile(file("new/Original note.txt"), "utf8")).toBe(original);
  }, 75_000);

  it("does not put the private destination or writes inside the source roots", async () => {
    const config = contents();
    config.store = "new/inside";
    await mkdir(file(config.store));
    await writeFile(manifest, JSON.stringify(config));
    await expect(call("preview")).rejects.toThrow("outside every configured source root");
    expect(await readdir(file(config.store))).toEqual([]);
  });
});
