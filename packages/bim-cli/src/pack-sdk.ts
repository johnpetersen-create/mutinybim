// SPDX-License-Identifier: Apache-2.0
import { spawnSync } from "node:child_process";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import {
  IdentityProviderRegistry,
  ML_DSA_87_ALG,
  PACK_KEY_PROVIDER_ID,
  base64UrlDecode,
  base64UrlEncode,
  createMlDsa87Provider,
  generateMlDsa87Key,
  mlDsa87KeyId,
  sameAuthor,
  signWithMlDsa87,
  type AuthorRef,
  type ContentDigestAlgorithm,
  type MlDsa87PublicKey,
} from "@permitzip/bim-kernel";
import { PACK_CONTRACT_VERSION } from "@permitzip/bim-kernel/packs";
import {
  PACKAGE_FORMAT,
  PACKAGE_FORMAT_VERSION,
  PACKAGE_LICENSE_PATH,
  PACKAGE_MANIFEST_PATH,
  PublisherIdentityError,
  RegistriesConfigError,
  assemblePackage,
  checkPackageDraft,
  createIdentityProvidersFromPublisherRegistry,
  packPackageTgz,
  packageDigest,
  packageSigningPayload,
  parsePublisherIdentityRegistry,
  parseRegistriesConfig,
  publishToRegistry,
  readManifestJson,
  searchRegistries,
  unpackPackageTgz,
  verifyPackage,
  withPackageSignature,
  type PackageCodec,
  type PublisherIdentityRegistry,
  type PublisherVerificationResult,
  type RegistrySearchReport,
  type RegistrySource,
  type RegistryStore,
  type RegistryTransport,
} from "@permitzip/bim-library";
import { runPackConformance } from "@permitzip/bim-pack";
import { DATA_ADDON_FORMAT, DATA_ADDON_FORMAT_VERSION, buildDataAddon, namespaceProblem, readDataAddonDocument, type DataAddonDocument } from "@permitzip/bim-pack/install";
import type { MutinyIo } from "./cli";

/**
 * `mutiny pack`: one path from an empty folder to a signed data pack in a
 * static registry. Every step wraps what the package format
 * (`@permitzip/bim-library`), the add-on install gate (`@permitzip/bim-pack`)
 * and the kernel's signature envelope already do; it adds no capability to a
 * model and no MCP tool.
 *
 *   init <name>    a data pack folder from the tutorial's layout
 *   test           conformance, the install gate's checks, then the pack's own tests
 *   build          mutinybim.json with sha512 content hashes, as a .tgz
 *   key            a new ML-DSA-87 key pair for the author
 *   sign           the author's ML-DSA-87 signature over the manifest
 *   verify         every package check, against public keys you trust
 *   publish        into a static registry folder
 *
 * Signing is ML-DSA-87 only (FIPS 204, docs/CRYPTOGRAPHY.md). There is no
 * Ed25519, P-256 or RSA path. Agents can't sign: a person runs `sign` with
 * their own key.
 */

export const PACK_USAGE = `usage: mutiny pack <command>   (add --json for one JSON answer on stdout)

  pack init <@scope/name | scope-name> [--dir <new folder>] [--author-id <id>] [--author-name <words>]
                                       a data pack folder: manifest, LICENSE, one class, a parameter set, a test, an example
  pack test [<dir>]                    conformance and the install gate's checks, then the pack's own tests (node --test)
  pack build [<dir>] [--out <file.tgz>] [--hash sha512|sha384|sha256]
                                       write mutinybim.json with content hashes (sha512 by default) and pack a .tgz
  pack key --out <file.key> [--author-id <id>] [--author-name <words>] [--dir <pack dir>]
                                       a new ML-DSA-87 key pair: <file.key> (keep it private) and <file>.pub.json
  pack sign <file.tgz> --key <file.key> [--out <signed.tgz>]
                                       sign the package's manifest with ML-DSA-87 (the author's own key)
  pack verify <file.tgz> [--trust <key.pub.json>[,<key.pub.json>...]] [--identity-registry <file|url>]
                                       every package check, signatures against trusted keys and/or host identity registry
  pack publish <file.tgz> --registry <folder> [--name <registry name>]
                                       add the signed package to a static registry folder; serve the folder as it is
  pack search [<words...>] [--registry <dir|url>]... [--registries-file <file>] [--identity-registry <file|url>]
                           [--tag <tag>]... [--category <cat>] [--author <name>] [--license <spdx>]
                           [--verified-only] [--include-yanked] [--limit <n>]
                                       search static registry indexes (metadata only; never downloads or installs packs)`;

/** The command was understood and can't be done as asked: the message says why and what to do. */
export class PackRefusal extends Error {}
/** The command wasn't understood. */
export class PackUsageError extends Error {}

const KEY_FORMAT = "mutinybim-pack-key";
const PUBLIC_KEY_FORMAT = "mutinybim-pack-public-key";
const HASHES: readonly ContentDigestAlgorithm[] = ["sha512", "sha384", "sha256"];
const HTTP_TIMEOUT_MS = 15_000;

interface ParseSpec {
  readonly single?: readonly string[];
  readonly repeatable?: readonly string[];
  readonly flags?: readonly string[];
}

interface Args {
  readonly positional: readonly string[];
  readonly named: ReadonlyMap<string, string>;
  readonly repeated: ReadonlyMap<string, readonly string[]>;
  readonly flags: ReadonlySet<string>;
  readonly json: boolean;
}

function parse(args: readonly string[], spec: ParseSpec): Args {
  const single = new Set(spec.single ?? []);
  const repeatable = new Set(spec.repeatable ?? []);
  const allowedFlags = new Set(["json", ...(spec.flags ?? [])]);
  const positional: string[] = [];
  const named = new Map<string, string>();
  const repeated = new Map<string, string[]>();
  const flags = new Set<string>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] ?? "";
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const name = a.slice(2);
    if (allowedFlags.has(name)) {
      flags.add(name);
      continue;
    }
    if (!single.has(name) && !repeatable.has(name)) throw new PackUsageError(`--${name} isn't an option of this command.`);
    const value = args[i + 1];
    if (value === undefined || value.startsWith("--")) throw new PackUsageError(`--${name} needs a value.`);
    if (repeatable.has(name)) {
      const list = repeated.get(name) ?? [];
      list.push(value);
      repeated.set(name, list);
    } else {
      if (named.has(name)) throw new PackUsageError(`Give --${name} once.`);
      named.set(name, value);
    }
    i++;
  }
  return { positional, named, repeated, flags, json: flags.has("json") };
}

const decode = (bytes: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(bytes);
const jsonText = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/** gzip as Node's zlib writes it: no file name, time 0, so the same files make the same bytes. */
export const nodePackageCodec: PackageCodec = {
  gzip: async (bytes) => new Uint8Array(gzipSync(bytes)),
  gunzip: async (bytes) => new Uint8Array(gunzipSync(bytes)),
};

function parseJson(bytes: Uint8Array, path: string): unknown {
  try {
    return JSON.parse(decode(bytes));
  } catch (err) {
    throw new PackRefusal(`${path} isn't JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function readJson(io: MutinyIo, path: string): Promise<unknown> {
  const bytes = await io.readFileIfExists(path);
  if (!bytes) throw new PackRefusal(`There is no ${path}.`);
  return parseJson(bytes, path);
}

// ---------------------------------------------------------------- init

/** `{ scope, name, packId }` of `@acme/retention` or `acme-retention`. */
export function packNames(input: string): { readonly scope: string; readonly name: string; readonly packageName: string; readonly packId: string } {
  const m = /^@([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]*)$/.exec(input) ?? /^([a-z0-9]+)-([a-z0-9][a-z0-9-]*)$/.exec(input);
  if (!m?.[1] || !m[2]) throw new PackUsageError(`"${input}" isn't a pack name. Use @<publisher>/<name> or <publisher>-<name>, lower case (acme-retention).`);
  const scope = m[1];
  const name = m[2];
  const packId = `${scope}_${name}`.replace(/-/g, "_");
  if (!/^[a-z][a-z0-9_]{1,23}$/.test(packId)) {
    throw new PackRefusal(`The pack id would be "${packId}": it must start with a letter and be 2-24 letters, digits or underscores. Choose a shorter name.`);
  }
  return { scope, name, packageName: `@${scope}/${name}`, packId };
}

const titleOf = (name: string) => name.split("-").filter(Boolean).map((w) => w[0]?.toUpperCase() + w.slice(1)).join(" ");

/** The kernel range a new pack asks for: this contract's major, at least this minor. */
export function newPackKernelRange(): string {
  const [major, minor] = PACK_CONTRACT_VERSION.split(".");
  return `^${major}.${minor}.0`;
}

/** The data add-on a new pack starts with: the tutorial planter's class and parameter set, renamed for the pack. */
export function starterAddon(names: ReturnType<typeof packNames>, title: string): DataAddonDocument {
  const id = names.packId;
  const cls = `${id}.${names.name.replace(/-/g, "_")}`;
  return {
    format: DATA_ADDON_FORMAT,
    formatVersion: DATA_ADDON_FORMAT_VERSION,
    tier: "data",
    manifest: { id, name: title, version: "0.1.0", kernel: newPackKernelRange(), description: `${title}: one class and its properties.` },
    contributions: [
      {
        point: "kernel.class",
        version: 1,
        items: [{
          id: cls,
          label: title,
          parent: "gen.generic_model",
          discipline: "architecture",
          recognize: { elementKinds: ["part"], where: [{ path: "classId", op: "equals", value: cls }] },
          description: `A ${title.toLowerCase()} part. Assign the class to a part to use it.`,
        }],
      },
      {
        point: "kernel.parameter_set",
        version: 1,
        items: [{
          id: `${id}.properties`,
          label: `${title} properties`,
          parameters: [
            { key: `${id}.volume`, label: "Volume", classes: [cls], valueType: "quantity", kind: "volume", unit: "m3", group: title },
            { key: `${id}.note`, label: "Note", classes: [cls], valueType: "text", group: title },
          ],
        }],
      },
    ],
  };
}

function readme(names: ReturnType<typeof packNames>, title: string, cls: string): string {
  return `# ${title}

A MutinyBIM data pack: rows only, nothing in it runs. It adds the class
\`${cls}\` and its properties (\`${names.packId}.volume\` in m3,
\`${names.packId}.note\` as text).

## Make a release

\`\`\`sh
mutiny pack test                                  # conformance, the install gate's checks, your tests
mutiny pack build                                 # dist/${names.scope}-${names.name}-0.1.0.tgz, sha512 hashes
mutiny pack key --out ~/keys/author.mldsa87.key   # once: your ML-DSA-87 key pair (keep the .key private)
mutiny pack sign dist/${names.scope}-${names.name}-0.1.0.tgz --key ~/keys/author.mldsa87.key
mutiny pack publish dist/${names.scope}-${names.name}-0.1.0.tgz --registry ../registry
\`\`\`

Bump \`version\` in \`mutinybim.json\`, \`addons/${names.packId}.json\` and
\`package.json\` together for each release. A published version never changes.

\`examples/list-${names.name}.ts\` is a script that lists the parts carrying
the class, for a model that pins this pack.
`;
}

function packTest(names: ReturnType<typeof packNames>, cls: string): string {
  return `// The pack's own tests: \`mutiny pack test\` runs them with node --test after conformance.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const addon = JSON.parse(readFileSync(new URL("../addons/${names.packId}.json", import.meta.url), "utf8"));
const rows = (point) => addon.contributions.find((c) => c.point === point)?.items ?? [];

test("the class is a generic model in the pack's namespace", () => {
  const [cls] = rows("kernel.class");
  assert.equal(cls.id, "${cls}");
  assert.equal(cls.parent, "gen.generic_model");
});

test("every property belongs to the pack's class and keeps its unit", () => {
  const classes = new Set(rows("kernel.class").map((c) => c.id));
  for (const set of rows("kernel.parameter_set")) {
    for (const p of set.parameters) {
      assert.ok(p.key.startsWith("${names.packId}."), p.key);
      assert.ok(p.classes.every((c) => classes.has(c)), p.key);
      if (p.valueType === "quantity") assert.ok(p.unit, p.key);
    }
  }
});
`;
}

function packExample(names: ReturnType<typeof packNames>, title: string, cls: string): string {
  return `// SPDX-License-Identifier: Apache-2.0
// Lists the parts that carry ${cls}, with their properties. Read only.
// Run it on a model that pins this pack: mutiny run examples/list-${names.name}.ts --model <file>
import { defineScript } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Listed the ${title.toLowerCase()} parts." },
  run(ctx) {
    const parts = ctx.model.ofKind("part").filter((p) => p.classId === "${cls}");
    ctx.report("${title} parts", parts.map((p) => ({ id: p.id, mark: p.mark })));
  },
});
`;
}

async function cmdInit(io: MutinyIo, a: Args): Promise<unknown> {
  const input = a.positional[0];
  if (!input || a.positional.length !== 1) throw new PackUsageError("mutiny pack init <@scope/name | scope-name> [--dir <new folder>] [--author-id <id>] [--author-name <words>]");
  const names = packNames(input);
  const title = titleOf(names.name);
  const authorId = a.named.get("author-id") ?? names.scope;
  if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}$/.test(authorId)) throw new PackUsageError(`--author-id "${authorId}" must be letters, digits and . _ @ - (your id as a publisher).`);
  const author: AuthorRef = { provider: PACK_KEY_PROVIDER_ID, subject: authorId, kind: "person", displayName: a.named.get("author-name") ?? authorId };
  const dir = resolve(a.named.get("dir") ?? `${names.scope}-${names.name}`);
  const license = await io.readFileIfExists(join(io.repoRoot, PACKAGE_LICENSE_PATH));
  if (!license) throw new PackRefusal("The Apache-2.0 licence text that ships with MutinyBIM isn't there to copy. Reinstall the CLI.");
  try {
    await mkdir(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new PackRefusal(`${dir} is already there. Choose a new folder with --dir.`);
    throw err;
  }
  const addon = starterAddon(names, title);
  const cls = String((addon.contributions[0]?.items[0] as { id: string }).id);
  const now = io.now ? io.now() : new Date().toISOString();
  const manifest = {
    format: PACKAGE_FORMAT,
    formatVersion: PACKAGE_FORMAT_VERSION,
    name: names.packageName,
    version: addon.manifest.version,
    license: "Apache-2.0",
    summary: `${title}: one class and its properties.`,
    authors: [author],
    requires: { kernelContract: newPackKernelRange() },
    contents: [{ type: "addon", id: names.packId, path: `addons/${names.packId}.json` }],
    rightsDeclaration: { basis: "own_work", statement: "Written by its authors; nothing in it is copied from a manufacturer's documents.", declaredBy: author, declaredAt: now },
  };
  const pkg = { name: names.packageName, version: addon.manifest.version, private: true, license: "Apache-2.0", description: `${title}: a MutinyBIM data pack.`, type: "module", scripts: { test: "mutiny pack test", build: "mutiny pack build" } };
  const files: [string, string | Uint8Array][] = [
    ["package.json", jsonText(pkg)],
    [PACKAGE_LICENSE_PATH, license],
    ["README.md", readme(names, title, cls)],
    [PACKAGE_MANIFEST_PATH, jsonText(manifest)],
    [`addons/${names.packId}.json`, jsonText(addon)],
    ["test/pack.test.mjs", packTest(names, cls)],
    [`examples/list-${names.name}.ts`, packExample(names, title, cls)],
    [".gitignore", "dist/\n*.key\n"],
  ];
  for (const [rel, body] of files) {
    await mkdir(join(dir, rel, ".."), { recursive: true });
    await writeFile(join(dir, rel), body, { flag: "wx" });
  }
  return { status: "made", dir, package: names.packageName, packId: names.packId, class: cls, files: files.map(([rel]) => rel), next: `cd ${dir} && mutiny pack test` };
}

// ---------------------------------------------------------------- test and build

interface Draft {
  readonly dir: string;
  readonly manifest: Parameters<typeof assemblePackage>[0];
  /** Every file the package carries, read: the manifest's contents, LICENSE and README.md. */
  readonly files: Map<string, Uint8Array>;
}

async function readDraft(io: MutinyIo, dirArg: string | undefined): Promise<Draft> {
  const dir = resolve(dirArg ?? ".");
  const path = join(dir, PACKAGE_MANIFEST_PATH);
  const manifest = await readJson(io, path);
  try {
    checkPackageDraft(manifest, path);
  } catch (err) {
    throw new PackRefusal(err instanceof Error ? err.message : String(err));
  }
  const files = new Map<string, Uint8Array>();
  for (const c of manifest.contents) {
    const bytes = await io.readFileIfExists(join(dir, c.path));
    if (!bytes) throw new PackRefusal(`${PACKAGE_MANIFEST_PATH} lists ${c.path}, which isn't in ${dir}.`);
    files.set(c.path, bytes);
  }
  for (const extra of [PACKAGE_LICENSE_PATH, "README.md"]) {
    const bytes = await io.readFileIfExists(join(dir, extra));
    if (bytes) files.set(extra, bytes);
  }
  return { dir, manifest, files };
}

/** The install gate's add-on checks on a draft: each add-on reads, builds, passes conformance, is named after the scope and matches the package version. */
export function draftProblems(draft: Draft): { readonly problems: string[]; readonly addons: number; readonly rows: number } {
  const problems: string[] = [];
  let addons = 0;
  let rows = 0;
  if (!draft.files.has(PACKAGE_LICENSE_PATH)) problems.push(`There is no ${PACKAGE_LICENSE_PATH} file for ${draft.manifest.license}.`);
  for (const c of draft.manifest.contents) {
    if (c.type !== "addon") continue;
    const read = readDataAddonDocument(parseJson(draft.files.get(c.path) ?? new Uint8Array(), c.path));
    if (!read.ok) {
      problems.push(...read.problems.map((p) => `${c.path}: ${p}`));
      continue;
    }
    addons++;
    const ns = namespaceProblem(read.manifest.id, draft.manifest.name);
    if (ns) problems.push(ns);
    if (read.manifest.id !== c.id) problems.push(`${c.path} is the add-on "${read.manifest.id}", but ${PACKAGE_MANIFEST_PATH} lists it as "${c.id}".`);
    if (read.manifest.version !== draft.manifest.version) problems.push(`${c.path} says version ${read.manifest.version}, but ${PACKAGE_MANIFEST_PATH} says ${draft.manifest.version}. Bump them together.`);
    const built = buildDataAddon(read.document);
    if (!built.ok) {
      problems.push(...built.problems);
      continue;
    }
    rows += read.document.contributions.reduce((n, k) => n + k.items.length, 0);
    problems.push(...runPackConformance(built.pack).problems);
  }
  if (addons === 0) problems.push(`${PACKAGE_MANIFEST_PATH} lists no add-on (contents of type "addon").`);
  return { problems, addons, rows };
}

async function ownTests(dir: string): Promise<{ readonly files: string[]; readonly ok: boolean; readonly output: string }> {
  let entries: string[];
  try {
    entries = await readdir(join(dir, "test"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return { files: [], ok: true, output: "" };
    throw err;
  }
  const files = entries.filter((f) => /\.test\.(?:mjs|cjs|js)$/.test(f)).sort().map((f) => join("test", f));
  if (files.length === 0) return { files, ok: true, output: "" };
  const run = spawnSync(process.execPath, ["--test", ...files], { cwd: dir, encoding: "utf8", timeout: 120_000 });
  return { files, ok: run.status === 0, output: `${run.stdout ?? ""}${run.stderr ?? ""}`.trim() };
}

async function cmdTest(io: MutinyIo, a: Args): Promise<{ body: unknown; text: string; code: number }> {
  if (a.positional.length > 1) throw new PackUsageError("mutiny pack test [<dir>]");
  const draft = await readDraft(io, a.positional[0]);
  const checked = draftProblems(draft);
  const tests = checked.problems.length === 0 ? await ownTests(draft.dir) : { files: [], ok: true, output: "" };
  const ok = checked.problems.length === 0 && tests.ok;
  const lines = [
    `${draft.manifest.name} ${draft.manifest.version}: ${checked.problems.length === 0 ? "conformance and the install gate's checks pass" : "the checks found problems"} (${checked.addons} add-on, ${checked.rows} rows).`,
    ...checked.problems.map((p) => `  - ${p}`),
    ...(tests.files.length > 0 ? [`Its own tests (${tests.files.join(", ")}): ${tests.ok ? "pass" : "fail"}.`, ...(tests.ok ? [] : [tests.output])] : []),
  ];
  return { body: { ok, package: draft.manifest.name, version: draft.manifest.version, problems: checked.problems, addons: checked.addons, rows: checked.rows, tests: { files: tests.files, ok: tests.ok, ...(tests.ok ? {} : { output: tests.output }) } }, text: lines.join("\n"), code: ok ? 0 : 1 };
}

async function cmdBuild(io: MutinyIo, a: Args): Promise<unknown> {
  if (a.positional.length > 1) throw new PackUsageError("mutiny pack build [<dir>] [--out <file.tgz>] [--hash sha512|sha384|sha256]");
  const hash = (a.named.get("hash") ?? "sha512") as ContentDigestAlgorithm;
  if (!HASHES.includes(hash)) throw new PackUsageError(`--hash is one of ${HASHES.join(", ")}.`);
  const draft = await readDraft(io, a.positional[0]);
  const checked = draftProblems(draft);
  if (checked.problems.length > 0) throw new PackRefusal(`Not built: ${checked.problems.join(" ")} Run mutiny pack test for the details.`);
  let assembled: Map<string, Uint8Array>;
  try {
    assembled = assemblePackage(draft.manifest, draft.files, { hash });
  } catch (err) {
    throw new PackRefusal(err instanceof Error ? err.message : String(err));
  }
  const manifest = readManifestJson(assembled);
  if (!manifest.ok) throw new PackRefusal(manifest.reason);
  const [scope, name] = draft.manifest.name.slice(1).split("/");
  const out = resolve(a.named.get("out") ?? join(draft.dir, "dist", `${scope}-${name}-${draft.manifest.version}.tgz`));
  await io.writeFile(out, await packPackageTgz(assembled, nodePackageCodec));
  return { status: "built", out, package: draft.manifest.name, version: draft.manifest.version, hash, digest: packageDigest(manifest.json), files: [...assembled.keys()].sort(), signed: false, next: `mutiny pack sign ${out} --key <your.mldsa87.key>` };
}

// ---------------------------------------------------------------- keys and signing

interface KeyFile extends MlDsa87PublicKey {
  readonly provider: string;
  readonly privateKey?: string;
}

function readKeyFile(value: unknown, path: string, needPrivate: boolean): KeyFile {
  const v = value as Record<string, unknown> | null;
  const format = needPrivate ? KEY_FORMAT : null;
  if (!v || typeof v !== "object" || (format && v.format !== format) || (!format && v.format !== KEY_FORMAT && v.format !== PUBLIC_KEY_FORMAT)) {
    throw new PackRefusal(`${path} isn't a ${needPrivate ? "pack signing key (mutiny pack key)" : "pack public key (<name>.pub.json from mutiny pack key)"}.`);
  }
  if (v.alg !== ML_DSA_87_ALG) throw new PackRefusal(`${path} is a "${String(v.alg)}" key. Packages are signed with ${ML_DSA_87_ALG} only.`);
  for (const field of ["provider", "subject", "keyId", "publicKey"] as const) if (typeof v[field] !== "string" || v[field] === "") throw new PackRefusal(`${path} has no ${field}.`);
  if (needPrivate && typeof v.privateKey !== "string") throw new PackRefusal(`${path} has no private key.`);
  const spki = base64UrlDecode(String(v.publicKey));
  if (!spki || mlDsa87KeyId(spki) !== v.keyId) throw new PackRefusal(`${path}: its public key doesn't match its key id. The file was changed.`);
  return {
    provider: String(v.provider),
    subject: String(v.subject),
    keyId: String(v.keyId),
    publicKey: String(v.publicKey),
    ...(typeof v.displayName === "string" ? { displayName: v.displayName } : {}),
    ...(needPrivate ? { privateKey: String(v.privateKey) } : {}),
  };
}

async function cmdKey(io: MutinyIo, a: Args): Promise<unknown> {
  const out = a.named.get("out");
  if (!out || a.positional.length > 0) throw new PackUsageError("mutiny pack key --out <file.key> [--author-id <id>] [--author-name <words>] [--dir <pack dir>]");
  let subject = a.named.get("author-id");
  let displayName = a.named.get("author-name");
  if (!subject) {
    const draftPath = join(resolve(a.named.get("dir") ?? "."), PACKAGE_MANIFEST_PATH);
    const draft = (await io.readFileIfExists(draftPath)) ? ((await readJson(io, draftPath)) as { authors?: AuthorRef[] }) : null;
    const first = draft?.authors?.find((au) => au.provider === PACK_KEY_PROVIDER_ID && au.kind === "person");
    if (!first) throw new PackUsageError(`Give --author-id, or run this in a pack folder whose ${PACKAGE_MANIFEST_PATH} names a pack-key author.`);
    subject = first.subject;
    displayName ??= first.displayName;
  }
  const pubPath = `${out.replace(/\.key$/, "")}.pub.json`;
  if ((await io.readFileIfExists(out)) || (await io.readFileIfExists(pubPath))) throw new PackRefusal(`${out} or ${pubPath} is already there. A key is never overwritten; choose a new name.`);
  const key = await generateMlDsa87Key();
  const pub = { format: PUBLIC_KEY_FORMAT, formatVersion: 1, alg: ML_DSA_87_ALG, provider: PACK_KEY_PROVIDER_ID, subject, ...(displayName ? { displayName } : {}), keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) };
  const priv = { ...pub, format: KEY_FORMAT, privateKey: base64UrlEncode(key.privateKey) };
  await mkdir(resolve(out, ".."), { recursive: true });
  await writeFile(resolve(out), jsonText(priv), { flag: "wx", mode: 0o600 });
  await writeFile(resolve(pubPath), jsonText(pub), { flag: "wx" });
  return { status: "made", alg: ML_DSA_87_ALG, subject, keyId: key.keyId, key: resolve(out), publicKey: resolve(pubPath), note: "Keep the .key file private. Share the .pub.json with whoever installs your packs." };
}

async function readPackage(io: MutinyIo, path: string | undefined): Promise<{ path: string; files: Map<string, Uint8Array> }> {
  if (!path) throw new PackUsageError("Name the package .tgz.");
  const bytes = await io.readFileIfExists(path);
  if (!bytes) throw new PackRefusal(`There is no ${path}. Make it with mutiny pack build.`);
  try {
    return { path, files: await unpackPackageTgz(bytes, nodePackageCodec) };
  } catch (err) {
    throw new PackRefusal(`${path} isn't a package archive: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function cmdSign(io: MutinyIo, a: Args): Promise<unknown> {
  const keyPath = a.named.get("key");
  if (!keyPath || a.positional.length !== 1) throw new PackUsageError("mutiny pack sign <file.tgz> --key <file.key> [--out <signed.tgz>]");
  const { path, files } = await readPackage(io, a.positional[0]);
  const key = readKeyFile(await readJson(io, keyPath), keyPath, true);
  const manifest = readManifestJson(files);
  if (!manifest.ok) throw new PackRefusal(manifest.reason);
  const authors = ((manifest.json as { authors?: AuthorRef[] }).authors ?? []);
  const signer: AuthorRef = { provider: key.provider, subject: key.subject, kind: "person", ...(key.displayName ? { displayName: key.displayName } : {}) };
  if (!authors.some((au) => sameAuthor(au, signer))) {
    throw new PackRefusal(`This key is ${key.displayName ?? key.subject}'s (${key.provider}), who isn't among the package's authors. Add them to authors in ${PACKAGE_MANIFEST_PATH}, build again, then sign.`);
  }
  const envelope = await signWithMlDsa87({
    payload: packageSigningPayload(manifest.json),
    privateKey: base64UrlDecode(key.privateKey ?? "") ?? new Uint8Array(),
    publicKey: base64UrlDecode(key.publicKey) ?? new Uint8Array(),
    signer,
    signedAt: io.now ? io.now() : new Date().toISOString(),
  });
  const signed = withPackageSignature(files, envelope);
  const check = await verifyPackage(signed, { identity: new IdentityProviderRegistry([createMlDsa87Provider([key])]) });
  if (check.checks.signature.status !== "pass") throw new PackRefusal(`The new signature didn't check: ${check.checks.signature.problems.join(" ")}`);
  const out = resolve(a.named.get("out") ?? path);
  await io.writeFile(out, await packPackageTgz(signed, nodePackageCodec));
  const signatures = [...signed.keys()].filter((p) => p.startsWith("signatures/")).length;
  return { status: "signed", out, alg: ML_DSA_87_ALG, signer: key.subject, keyId: key.keyId, digest: check.digest, signatures, next: `mutiny pack publish ${out} --registry <folder>` };
}

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

async function readRemoteJson(url: string): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
  } catch (err) {
    throw new PackRefusal(`Couldn't reach ${url}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!res.ok) throw new PackRefusal(`${url} answered HTTP ${res.status}.`);
  const body = await res.text();
  try {
    return JSON.parse(body);
  } catch (err) {
    throw new PackRefusal(`${url} isn't JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
}

async function loadIdentityRegistry(io: MutinyIo, location: string): Promise<PublisherIdentityRegistry> {
  const raw = isHttpUrl(location) ? await readRemoteJson(location) : await readJson(io, location);
  try {
    return parsePublisherIdentityRegistry(raw, location);
  } catch (err) {
    if (err instanceof PublisherIdentityError) throw new PackRefusal(err.message);
    throw err;
  }
}

async function trustedKeys(io: MutinyIo, list: string | undefined): Promise<KeyFile[]> {
  if (!list) return [];
  const keys: KeyFile[] = [];
  for (const path of list.split(",").map((p) => p.trim()).filter(Boolean)) {
    const { privateKey: _drop, ...pub } = readKeyFile(await readJson(io, path), path, false);
    keys.push(pub);
  }
  return keys;
}

/** Providers for trusted keys and/or a host publisher identity registry, one per provider id. */
function registryFor(keys: readonly KeyFile[], publisherRegistry?: PublisherIdentityRegistry, now?: string): IdentityProviderRegistry {
  if (publisherRegistry && keys.length === 0) {
    return new IdentityProviderRegistry(createIdentityProvidersFromPublisherRegistry(publisherRegistry, now !== undefined ? { now } : {}));
  }
  const byProvider = new Map<string, KeyFile[]>();
  const seenKey = new Set<string>();
  const addKey = (k: KeyFile) => {
    const dedup = `${k.provider}\u0000${k.keyId}`;
    if (seenKey.has(dedup)) return;
    seenKey.add(dedup);
    byProvider.set(k.provider, [...(byProvider.get(k.provider) ?? []), k]);
  };
  for (const k of keys) addKey(k);
  if (publisherRegistry) {
    for (const pub of publisherRegistry.publishers) {
      for (const k of pub.keys) {
        addKey({ provider: pub.provider, subject: pub.subject, displayName: pub.name, keyId: k.keyId, publicKey: k.publicKey });
      }
    }
  }
  return new IdentityProviderRegistry([...byProvider].map(([id, list]) => createMlDsa87Provider(list, { id })));
}

function publisherBadge(p: PublisherVerificationResult): string {
  if (p.status === "verified") {
    const label = p.publisherName ?? p.publisherId ?? p.subject ?? "publisher";
    return `verified (${label})`;
  }
  return p.status;
}

async function cmdVerify(io: MutinyIo, a: Args): Promise<{ body: unknown; text: string; code: number }> {
  if (a.positional.length !== 1) {
    throw new PackUsageError("mutiny pack verify <file.tgz> [--trust <key.pub.json>[,<key.pub.json>...]] [--identity-registry <file|url>]");
  }
  const trustArg = a.named.get("trust");
  const identityRegistryArg = a.named.get("identity-registry") ?? io.env?.MUTINYBIM_IDENTITY_REGISTRY;
  if (!trustArg && !identityRegistryArg) {
    throw new PackUsageError("Give --trust <key.pub.json>[,...] and/or --identity-registry <file|url>.");
  }
  const keys = await trustedKeys(io, trustArg);
  const publisherRegistry = identityRegistryArg ? await loadIdentityRegistry(io, identityRegistryArg) : undefined;
  const now = io.now ? io.now() : new Date().toISOString();
  const { path, files } = await readPackage(io, a.positional[0]);
  const v = await verifyPackage(files, {
    identity: registryFor(keys, publisherRegistry, now),
    ...(publisherRegistry ? { publisherRegistry, now } : {}),
  });
  // A record literal keeps Object.entries typed as PackageCheck for every named check.
  const checks = Object.entries({ ...v.checks }).map(([name, c]) => ({ name, status: c.status, problems: c.problems, notes: c.notes }));
  const lines = [
    `${path}: ${v.ok ? "every check passes" : "some checks fail"}${v.manifest ? ` (${v.manifest.name} ${v.manifest.version}, ${v.digest})` : ""}.`,
    ...checks.map((c) => `  ${c.name}: ${c.status}${c.problems.length > 0 ? ` - ${c.problems.join(" ")}` : ""}`),
    ...(v.signers.length > 0 ? [`  signed by: ${v.signers.map((s) => s.displayName ?? s.subject).join(", ")}`] : []),
    `  publisher: ${publisherBadge(v.publisher)} - ${v.publisher.reason}`,
  ];
  return {
    body: {
      ok: v.ok,
      package: v.manifest?.name ?? null,
      version: v.manifest?.version ?? null,
      digest: v.digest,
      signers: v.signers,
      publisher: v.publisher,
      checks,
    },
    text: lines.join("\n"),
    code: v.ok ? 0 : 1,
  };
}

// ---------------------------------------------------------------- publish and search

async function listFolderRelativePaths(rootDir: string, prefix: string): Promise<string[]> {
  const start = join(rootDir, ...prefix.split("/").filter(Boolean));
  const out: string[] = [];
  async function walk(current: string, relPrefix: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(current, { withFileTypes: true });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      throw err;
    }
    for (const entry of entries) {
      const nextAbs = join(current, entry.name);
      const nextRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await walk(nextAbs, nextRel);
      else if (entry.isFile()) out.push(nextRel);
    }
  }
  await walk(start, prefix.replace(/\/+$/, ""));
  return out.sort((a, b) => a.localeCompare(b, "en"));
}

function folderStore(io: MutinyIo, dir: string): RegistryStore {
  const at = (p: string) => join(dir, ...p.split("/"));
  return {
    getText: async (p) => {
      const bytes = await io.readFileIfExists(at(p));
      return bytes ? decode(bytes) : null;
    },
    getBytes: (p) => io.readFileIfExists(at(p)),
    listPaths: (prefix) => listFolderRelativePaths(dir, prefix),
    put: (p, bytes) => io.writeFile(at(p), bytes),
  };
}

function httpTransport(baseUrl: string): RegistryTransport {
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
  const urlFor = (p: string) => new URL(p.replace(/^\/+/, ""), normalizedBase).toString();
  return {
    getText: async (p) => {
      const res = await fetch(urlFor(p), { headers: { accept: "application/json" }, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${urlFor(p)}`);
      return res.text();
    },
    getBytes: async (p) => {
      const res = await fetch(urlFor(p), { signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${urlFor(p)}`);
      return new Uint8Array(await res.arrayBuffer());
    },
  };
}

function transportForLocation(io: MutinyIo, location: string): { id: string; transport: RegistryTransport } {
  if (isHttpUrl(location)) return { id: location, transport: httpTransport(location) };
  const dir = resolve(location);
  return { id: dir, transport: folderStore(io, dir) };
}

function resolveMaybeRelative(baseDir: string, location: string): string {
  return isHttpUrl(location) ? location : resolve(baseDir, location);
}

async function resolveSearchSources(
  io: MutinyIo,
  a: Args,
): Promise<{ sources: RegistrySource[]; defaultIdentityRegistry?: PublisherIdentityRegistry }> {
  const cliRegistries = a.repeated.get("registry") ?? [];
  const configFileArg = a.named.get("registries-file");
  const envConfigFile = io.env?.MUTINYBIM_PACK_REGISTRIES_FILE;
  const envRegistries = io.env?.MUTINYBIM_PACK_REGISTRIES;
  const cliIdentityRegistry = a.named.get("identity-registry") ?? io.env?.MUTINYBIM_IDENTITY_REGISTRY;

  let defaultIdentityPath = cliIdentityRegistry;
  const configured: { location: string; label?: string; identityRegistry?: string }[] = [];

  const loadConfigFile = async (filePath: string) => {
    const absFile = resolve(filePath);
    const raw = await readJson(io, absFile);
    let parsed;
    try {
      parsed = parseRegistriesConfig(raw, filePath);
    } catch (err) {
      if (err instanceof RegistriesConfigError) throw new PackRefusal(err.message);
      throw err;
    }
    const baseDir = dirname(absFile);
    if (!defaultIdentityPath && parsed.identityRegistry) {
      defaultIdentityPath = resolveMaybeRelative(baseDir, parsed.identityRegistry);
    }
    for (const r of parsed.registries) {
      configured.push({
        location: resolveMaybeRelative(baseDir, r.location),
        ...(r.label ? { label: r.label } : {}),
        ...(r.identityRegistry ? { identityRegistry: resolveMaybeRelative(baseDir, r.identityRegistry) } : {}),
      });
    }
  };

  for (const loc of cliRegistries) configured.push({ location: loc });
  if (configFileArg) await loadConfigFile(configFileArg);

  if (configured.length === 0) {
    if (envConfigFile) {
      await loadConfigFile(envConfigFile);
    } else if (envRegistries && envRegistries.trim()) {
      const trimmed = envRegistries.trim();
      if (!isHttpUrl(trimmed) && trimmed.endsWith(".json") && (await io.readFileIfExists(trimmed))) {
        await loadConfigFile(trimmed);
      } else {
        for (const loc of trimmed.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean)) {
          configured.push({ location: loc });
        }
      }
    }
  }

  if (configured.length === 0) {
    throw new PackUsageError(
      "Give at least one registry with --registry <dir|url>, --registries-file <file>, or MUTINYBIM_PACK_REGISTRIES.",
    );
  }

  const identityCache = new Map<string, PublisherIdentityRegistry>();
  const getIdentity = async (loc: string): Promise<PublisherIdentityRegistry> => {
    const key = isHttpUrl(loc) ? loc : resolve(loc);
    const cached = identityCache.get(key);
    if (cached) return cached;
    const loaded = await loadIdentityRegistry(io, loc);
    identityCache.set(key, loaded);
    return loaded;
  };

  const defaultIdentityRegistry = defaultIdentityPath ? await getIdentity(defaultIdentityPath) : undefined;
  const sources: RegistrySource[] = [];
  for (const entry of configured) {
    const { id, transport } = transportForLocation(io, entry.location);
    const overrideIdentity = !cliIdentityRegistry && entry.identityRegistry ? await getIdentity(entry.identityRegistry) : undefined;
    sources.push({
      id,
      ...(entry.label ? { label: entry.label } : {}),
      transport,
      ...(overrideIdentity ? { publisherRegistry: overrideIdentity } : {}),
    });
  }
  return { sources, ...(defaultIdentityRegistry ? { defaultIdentityRegistry } : {}) };
}

function formatSearchTable(report: RegistrySearchReport, verifiedOnly: boolean, hasIdentityRegistry: boolean): string {
  const showRegistry = report.registries.length > 1;
  const lines: string[] = [];
  if (report.hits.length === 0) {
    lines.push(report.query ? `No matching packages found for "${report.query}".` : "No matching packages found.");
    if (verifiedOnly && !hasIdentityRegistry) {
      lines.push("Note: --verified-only requires an identity registry (--identity-registry <file|url> or MUTINYBIM_IDENTITY_REGISTRY).");
    }
  } else {
    const headers = showRegistry
      ? ["PACKAGE", "VERSION", "PUBLISHER", "LICENSE", "REGISTRY", "SUMMARY"]
      : ["PACKAGE", "VERSION", "PUBLISHER", "LICENSE", "SUMMARY"];
    const rows = report.hits.map((h) => {
      const summary = [h.summary ?? h.description ?? "", h.tags.length > 0 ? `[${h.tags.join(", ")}]` : ""].filter(Boolean).join(" ");
      return showRegistry
        ? [h.name, h.version ?? "-", publisherBadge(h.publisher), h.license ?? "-", h.registry.name, summary]
        : [h.name, h.version ?? "-", publisherBadge(h.publisher), h.license ?? "-", summary];
    });
    const widths = headers.map((header, col) =>
      Math.max(header.length, ...rows.map((r) => (r[col] ?? "").length)),
    );
    const fmt = (cols: readonly string[]) =>
      cols.map((cell, i) => (i === cols.length - 1 ? cell : cell.padEnd(widths[i] ?? cell.length))).join("  ");
    lines.push(fmt(headers));
    lines.push(fmt(widths.map((w) => "-".repeat(w))));
    for (const row of rows) lines.push(fmt(row));
  }
  lines.push("");
  lines.push(`${report.hits.length} of ${report.total} package${report.total === 1 ? "" : "s"} shown (metadata only; nothing downloaded or installed).`);
  return lines.join("\n");
}

async function cmdSearch(io: MutinyIo, a: Args): Promise<{ body: unknown; text: string; code: number }> {
  const limitRaw = a.named.get("limit");
  let limit: number | undefined;
  if (limitRaw !== undefined) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 500) {
      throw new PackUsageError("--limit must be a whole number from 1 to 500.");
    }
    limit = parsed;
  }
  const { sources, defaultIdentityRegistry } = await resolveSearchSources(io, a);
  const now = io.now ? io.now() : new Date().toISOString();
  const verifiedOnly = a.flags.has("verified-only");
  const tags = a.repeated.get("tag");
  const category = a.named.get("category");
  const author = a.named.get("author");
  const license = a.named.get("license");
  const report = await searchRegistries(sources, {
    query: a.positional,
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(category ? { category } : {}),
    ...(author ? { author } : {}),
    ...(license ? { license } : {}),
    verifiedOnly,
    includeYanked: a.flags.has("include-yanked"),
    ...(defaultIdentityRegistry ? { publisherRegistry: defaultIdentityRegistry } : {}),
    now,
    ...(limit !== undefined ? { limit } : {}),
  });

  const failures = report.registries.filter((r) => !r.ok);
  const allFailed = report.registries.length > 0 && failures.length === report.registries.length;
  if (allFailed) {
    const msg = failures.map((f) => f.error ?? `${f.id} failed`).join("\n");
    if (a.json) {
      return { body: { ok: false, ...report }, text: msg, code: 1 };
    }
    throw new PackRefusal(msg);
  }
  if (!a.json) {
    for (const f of failures) io.stderr(`Warning: couldn't search ${f.id}: ${f.error ?? "unknown error"}`);
  }
  const hasIdentityRegistry = Boolean(defaultIdentityRegistry) || sources.some((s) => Boolean(s.publisherRegistry));
  return {
    body: { ok: true, ...report },
    text: formatSearchTable(report, verifiedOnly, hasIdentityRegistry),
    code: 0,
  };
}

async function cmdPublish(io: MutinyIo, a: Args): Promise<unknown> {
  const registry = a.named.get("registry");
  if (!registry || a.positional.length !== 1) throw new PackUsageError("mutiny pack publish <file.tgz> --registry <folder> [--name <registry name>]");
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(registry)) {
    throw new PackRefusal("Publishing straight to a URL isn't in this release. Publish to a folder, then upload the folder to your static host as it is.");
  }
  const path = a.positional[0] ?? "";
  const bytes = await io.readFileIfExists(path);
  if (!bytes) throw new PackRefusal(`There is no ${path}.`);
  const dir = resolve(registry);
  const result = await publishToRegistry(folderStore(io, dir), bytes, { now: () => (io.now ? io.now() : new Date().toISOString()), registryName: a.named.get("name") ?? "MutinyBIM packs", codec: nodePackageCodec });
  return { ...result, registry: dir };
}

// ---------------------------------------------------------------- entry

/** Runs `mutiny pack <command>`; resolves with the exit code. Refusals and usage errors are thrown for the caller to print. */
export async function runPackCommand(args: readonly string[], io: MutinyIo): Promise<number> {
  const [command, ...rest] = args;
  if (!command || command === "help" || command === "--help" || command === "-h") {
    io.stdout(PACK_USAGE);
    return command ? 0 : 2;
  }
  const specs: Readonly<Record<string, ParseSpec>> = {
    init: { single: ["dir", "author-id", "author-name"] },
    test: {},
    build: { single: ["out", "hash"] },
    key: { single: ["out", "author-id", "author-name", "dir"] },
    sign: { single: ["key", "out"] },
    verify: { single: ["trust", "identity-registry"] },
    publish: { single: ["registry", "name"] },
    search: {
      single: ["registries-file", "identity-registry", "category", "author", "license", "limit"],
      repeatable: ["registry", "tag"],
      flags: ["verified-only", "include-yanked"],
    },
  };
  const spec = specs[command];
  if (!spec) throw new PackUsageError(`There is no pack command "${command}".`);
  const a = parse(rest, spec);
  const say = (body: unknown, text: string) => io.stdout(a.json ? JSON.stringify(body, null, 2) : text);
  if (command === "test" || command === "verify" || command === "search") {
    const r = command === "test" ? await cmdTest(io, a) : command === "verify" ? await cmdVerify(io, a) : await cmdSearch(io, a);
    say(r.body, r.text);
    return r.code;
  }
  const body = (await { init: cmdInit, build: cmdBuild, key: cmdKey, sign: cmdSign, publish: cmdPublish }[command as "init"](io, a)) as Record<string, unknown>;
  const text =
    command === "init" ? `Made ${String(body.package)} in ${String(body.dir)}: the class ${String(body.class)} and its properties.\n  next: ${String(body.next)}`
    : command === "build" ? `Built ${String(body.package)} ${String(body.version)} → ${String(body.out)} (${String(body.hash)} content hashes, ${String(body.digest)}; unsigned).\n  next: ${String(body.next)}`
    : command === "key" ? `Made an ML-DSA-87 key for ${String(body.subject)}: ${String(body.key)} (keep it private) and ${String(body.publicKey)}.\n  key id: ${String(body.keyId)}`
    : command === "sign" ? `Signed ${String(body.out)} with ML-DSA-87 as ${String(body.signer)} (${String(body.signatures)} signature${body.signatures === 1 ? "" : "s"}).\n  next: ${String(body.next)}`
    : body.status === "published" ? `Published ${String(body.name)} ${String(body.version)} to ${String(body.registry)} (${String(body.digest)}). Serve the folder as it is.`
    : `${String(body.name)} ${String(body.version)} is already in ${String(body.registry)} with these exact contents; nothing changed.`;
  say(body, text);
  return 0;
}
