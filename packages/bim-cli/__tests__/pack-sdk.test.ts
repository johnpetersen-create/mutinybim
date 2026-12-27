/**
 * @jest-environment node
 *
 * `mutiny pack`, end to end in a temp folder, the way the bin runs it
 * (runMutiny over node:fs): init, test, build, key, sign, verify, publish,
 * then the registry reader and the install gate open what was published.
 */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { IdentityProviderRegistry, createMlDsa87Provider, mlDsa87KeyId, type MlDsa87PublicKey } from "@permitzip/bim-kernel";
import { RegistryClient, packPackageTgz, readPackageTar, unpackPackageTgz, type PackageCodec } from "@permitzip/bim-library";
import { checkOutsidePackage } from "@permitzip/bim-pack/install";
import { runMutiny, type MutinyIo } from "../src/cli";

// ML-DSA-87 is native from Node 24.7 (OpenSSL 3.5). On an older runtime these cases skip; the rest still run.
const HAS_ML_DSA_87 = (() => {
  try {
    generateKeyPairSync("ml-dsa-87" as Parameters<typeof generateKeyPairSync>[0]);
    return true;
  } catch {
    return false;
  }
})();
const withMlDsa = HAS_ML_DSA_87 ? it : it.skip;

const REPO_ROOT = path.resolve(__dirname, "../../..");
const codec: PackageCodec = { gzip: async (b) => new Uint8Array(gzipSync(b)), gunzip: async (b) => new Uint8Array(gunzipSync(b)) };

let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);

function io(sink: { out: string[]; err: string[] }): MutinyIo {
  return {
    repoRoot: REPO_ROOT,
    readFile: async (f) => new Uint8Array(await readFile(f)),
    readFileIfExists: async (f) => (existsSync(f) ? new Uint8Array(await readFile(f)) : null),
    writeFile: async (f, bytes) => {
      await mkdir(path.dirname(f), { recursive: true });
      await writeFile(f, bytes);
    },
    stdout: (t) => sink.out.push(t),
    stderr: (t) => sink.err.push(t),
    now: () => "2026-12-23T12:00:00Z",
  };
}

async function pack(...args: string[]): Promise<{ code: number; json: Record<string, unknown>; err: string }> {
  const sink = { out: [] as string[], err: [] as string[] };
  const code = await runMutiny(["pack", ...args, "--json"], io(sink));
  const text = sink.out.join("\n");
  return { code, json: text ? (JSON.parse(text) as Record<string, unknown>) : {}, err: sink.err.join("\n") };
}

const tgz = () => at("garden-planter", "dist", "garden-planter-0.1.0.tgz");
const pubKey = (): MlDsa87PublicKey => JSON.parse(readFileSync(at("keys", "author.mldsa87.pub.json"), "utf8")) as MlDsa87PublicKey;

beforeAll(async () => {
  dir = mkdtempSync(path.join(tmpdir(), "mutiny-pack-"));
  const made = await pack("init", "garden-planter", "--dir", at("garden-planter"), "--author-id", "garden-author", "--author-name", "G. Author");
  expect(made.code).toBe(0);
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("mutiny pack, scaffold to registry", () => {
  it("scaffolds a data pack from the tutorial's layout: Apache-2.0, a manifest, one class, a parameter set, a test and an example", () => {
    const pkg = JSON.parse(readFileSync(at("garden-planter", "package.json"), "utf8"));
    expect(pkg).toMatchObject({ name: "@garden/planter", license: "Apache-2.0", version: "0.1.0" });
    expect(readFileSync(at("garden-planter", "LICENSE"), "utf8")).toContain("Apache License");
    const addon = JSON.parse(readFileSync(at("garden-planter", "addons", "garden_planter.json"), "utf8"));
    expect(addon.contributions.map((c: { point: string }) => c.point)).toEqual(["kernel.class", "kernel.parameter_set"]);
    expect(addon.contributions[0].items[0]).toMatchObject({ id: "garden_planter.planter", parent: "gen.generic_model" });
    const manifest = JSON.parse(readFileSync(at("garden-planter", "mutinybim.json"), "utf8"));
    expect(manifest.authors).toEqual([{ provider: "pack-key", subject: "garden-author", kind: "person", displayName: "G. Author" }]);
    expect(existsSync(at("garden-planter", "test", "pack.test.mjs"))).toBe(true);
    expect(readFileSync(at("garden-planter", "examples", "list-planter.ts"), "utf8")).toContain('p.classId === "garden_planter.planter"');
  });

  it("refuses to scaffold over an existing folder", async () => {
    const again = await pack("init", "garden-planter", "--dir", at("garden-planter"));
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/already there/);
  });

  it("tests: conformance, the gate's checks and the pack's own node tests pass; a broken row fails", async () => {
    const ok = await pack("test", at("garden-planter"));
    expect(ok.code).toBe(0);
    expect(ok.json).toMatchObject({ ok: true, addons: 1, rows: 2, problems: [], tests: { ok: true, files: [path.join("test", "pack.test.mjs")] } });

    const broken = at("broken");
    await pack("init", "garden-broken", "--dir", broken);
    const file = path.join(broken, "addons", "garden_broken.json");
    const addon = JSON.parse(readFileSync(file, "utf8"));
    addon.contributions[0].items[0].id = "someone_else.planter";
    writeFileSync(file, JSON.stringify(addon));
    const bad = await pack("test", broken);
    expect(bad.code).toBe(1);
    expect((bad.json.problems as string[]).join(" ")).toMatch(/someone_else\.planter/);
    expect(bad.json.tests).toMatchObject({ files: [] });
  });

  it("builds a package with sha512 content hashes, refusing a pack that fails its checks", async () => {
    const built = await pack("build", at("garden-planter"));
    expect(built.code).toBe(0);
    expect(built.json).toMatchObject({ status: "built", hash: "sha512", signed: false, files: ["LICENSE", "README.md", "addons/garden_planter.json", "mutinybim.json"] });
    const files = readPackageTar(new Uint8Array(gunzipSync(readFileSync(tgz()))));
    const manifest = JSON.parse(new TextDecoder().decode(files.get("mutinybim.json")));
    expect(manifest.contents[0].hash).toMatch(/^sha512:[0-9a-f]{128}$/);
    expect([...files.keys()].some((p) => p.startsWith("signatures/"))).toBe(false);
    expect((await pack("build", at("broken"))).err).toMatch(/Not built/);
  });

  it("reports the failed signature separately from passing file checks on an unsigned build", async () => {
    // No signature exists to verify, so the provider never imports this fixture as a key.
    const bytes = Uint8Array.of(1, 2, 3);
    const trust = at("unused.pub.json");
    writeFileSync(trust, JSON.stringify({
      format: "mutinybim-pack-public-key", alg: "ml-dsa-87", provider: "pack-key", subject: "garden-author",
      publicKey: Buffer.from(bytes).toString("base64url"), keyId: mlDsa87KeyId(bytes),
    }));
    const result = await pack("verify", tgz(), "--trust", trust);
    expect(result.code).toBe(1);
    expect(result.json).toMatchObject({
      ok: false,
      checks: expect.arrayContaining([
        expect.objectContaining({ name: "hashes", status: "pass", problems: [] }),
        expect.objectContaining({ name: "signature", status: "fail", problems: [expect.stringContaining("Nobody signed")] }),
      ]),
    });
  });

  it("refuses to publish an unsigned package", async () => {
    const r = await pack("publish", tgz(), "--registry", at("registry"));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/nobody signed/);
  });

  withMlDsa("makes an ML-DSA-87 key, never overwrites one, and signs with it", async () => {
    const key = await pack("key", "--out", at("keys", "author.mldsa87.key"), "--dir", at("garden-planter"));
    expect(key.code).toBe(0);
    expect(key.json).toMatchObject({ alg: "ml-dsa-87", subject: "garden-author" });
    expect(pubKey()).toMatchObject({ alg: "ml-dsa-87", subject: "garden-author", keyId: key.json.keyId });
    expect(JSON.stringify(pubKey())).not.toContain("privateKey");
    expect((await pack("key", "--out", at("keys", "author.mldsa87.key"), "--author-id", "x")).err).toMatch(/never overwritten/);

    const signed = await pack("sign", tgz(), "--key", at("keys", "author.mldsa87.key"));
    expect(signed.code).toBe(0);
    expect(signed.json).toMatchObject({ status: "signed", alg: "ml-dsa-87", signer: "garden-author", signatures: 1 });
    const files = readPackageTar(new Uint8Array(gunzipSync(readFileSync(tgz()))));
    expect(JSON.parse(new TextDecoder().decode(files.get("signatures/1.json")))).toMatchObject({ v: 1, alg: "ml-dsa-87", provider: "pack-key", signer: { subject: "garden-author" } });
  });

  withMlDsa("refuses a key whose holder isn't an author", async () => {
    await pack("key", "--out", at("keys", "stranger.key"), "--author-id", "stranger");
    const r = await pack("sign", tgz(), "--key", at("keys", "stranger.key"), "--out", at("stranger.tgz"));
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/isn't among the package's authors/);
  });

  withMlDsa("verifies against a trusted public key; an untrusted key and a changed byte both fail", async () => {
    const ok = await pack("verify", tgz(), "--trust", at("keys", "author.mldsa87.pub.json"));
    expect(ok.code).toBe(0);
    expect(ok.json).toMatchObject({ ok: true, signers: [{ subject: "garden-author", provider: "pack-key" }] });

    const untrusted = await pack("verify", tgz(), "--trust", at("keys", "stranger.pub.json"));
    expect(untrusted.code).toBe(1);
    expect(JSON.stringify(untrusted.json.checks)).toMatch(/isn't one this app trusts/);

    const files = readPackageTar(new Uint8Array(gunzipSync(readFileSync(tgz()))));
    const addon = files.get("addons/garden_planter.json") ?? new Uint8Array();
    const changed = new Uint8Array(addon);
    changed[changed.length - 2] = changed[changed.length - 2] === 0x20 ? 0x0a : 0x20;
    writeFileSync(at("tampered.tgz"), await packPackageTgz(new Map(files).set("addons/garden_planter.json", changed), codec));
    const tampered = await pack("verify", at("tampered.tgz"), "--trust", at("keys", "author.mldsa87.pub.json"));
    expect(tampered.code).toBe(1);
    expect(JSON.stringify(tampered.json.checks)).toMatch(/has changed since the package was made/);

    const manifest = JSON.parse(new TextDecoder().decode(files.get("mutinybim.json")));
    manifest.summary = "Changed after signing.";
    writeFileSync(at("resummarised.tgz"), await packPackageTgz(new Map(files).set("mutinybim.json", new TextEncoder().encode(JSON.stringify(manifest))), codec));
    const resummarised = await pack("verify", at("resummarised.tgz"), "--trust", at("keys", "author.mldsa87.pub.json"));
    expect(resummarised.code).toBe(1);
    expect(JSON.stringify(resummarised.json.checks)).toMatch(/changed since it was signed/);
  });

  withMlDsa("publishes to a static registry folder the reader opens, and the install gate accepts it with the author's key", async () => {
    const published = await pack("publish", tgz(), "--registry", at("registry"), "--name", "Garden packs");
    expect(published.code).toBe(0);
    expect(published.json).toMatchObject({ status: "published", name: "@garden/planter", version: "0.1.0", signatures: 1 });
    expect((await pack("publish", tgz(), "--registry", at("registry"))).json).toMatchObject({ status: "already_published" });
    expect((await pack("publish", tgz(), "--registry", "https://example.invalid/registry")).err).toMatch(/isn't in this release/);

    const folder = { getText: async (p: string) => (existsSync(at("registry", p)) ? readFileSync(at("registry", p), "utf8") : null), getBytes: async (p: string) => (existsSync(at("registry", p)) ? new Uint8Array(readFileSync(at("registry", p))) : null) };
    const client = new RegistryClient(folder, "Garden packs");
    expect((await client.info()).name).toBe("Garden packs");
    const identity = new IdentityProviderRegistry([createMlDsa87Provider([pubKey()])]);
    const fetched = await client.fetchVersion("@garden/planter", "0.1.0", { identity }, codec);
    expect(fetched.status).toBe("available");
    expect(fetched.verification.ok).toBe(true);
    expect(fetched.verification.signers.map((s) => s.subject)).toEqual(["garden-author"]);

    const archive = await folder.getBytes("packages/garden/planter/0.1.0.tgz");
    const gate = await checkOutsidePackage(await unpackPackageTgz(archive ?? new Uint8Array(), codec), { registry: identity, licences: ["Apache-2.0"] });
    expect(gate.ok).toBe(true);
    if (gate.ok) expect(gate.addons.map((a) => a.pin)).toEqual([expect.objectContaining({ id: "garden_planter", version: "0.1.0", tier: "data" })]);
  });
});
