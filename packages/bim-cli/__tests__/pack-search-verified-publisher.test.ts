/**
 * @jest-environment node
 *
 * End-to-end CLI integration tests for Issue #2271 (Later Steps 1 & 2):
 * - `mutiny pack init` -> `build` -> `key` -> `sign` -> `publish`
 * - `mutiny pack verify --identity-registry <file|url>` (verified / revoked / mismatch / unverified / forbidden alg)
 * - `mutiny pack search <words>` over local directory & real HTTP static registries,
 *   multi-registry, registries config file, env vars, filters, ranking, and error handling.
 */
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { ML_DSA_87_ALG, PACK_KEY_PROVIDER_ID, type MlDsa87PublicKey } from "@permitzip/bim-kernel";
import { packPackageTgz, readPackageTar, type PackageCodec } from "@permitzip/bim-library";
import { gzipSync } from "node:zlib";
import { runMutiny, type MutinyIo } from "../src/cli";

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
const codec: PackageCodec = {
  gzip: async (b) => new Uint8Array(gzipSync(b)),
  gunzip: async (b) => new Uint8Array(gunzipSync(b)),
};

let dir: string;
const at = (...parts: string[]) => path.join(dir, ...parts);

function makeIo(sink: { out: string[]; err: string[] }, env: Record<string, string | undefined> = {}): MutinyIo {
  return {
    repoRoot: REPO_ROOT,
    env,
    readFile: async (f) => new Uint8Array(await readFile(f)),
    readFileIfExists: async (f) => (existsSync(f) ? new Uint8Array(await readFile(f)) : null),
    writeFile: async (f, bytes) => {
      await mkdir(path.dirname(f), { recursive: true });
      await writeFile(f, bytes);
    },
    stdout: (t) => sink.out.push(t),
    stderr: (t) => sink.err.push(t),
    now: () => "2026-12-30T12:00:00Z",
  };
}

async function runPack(
  args: string[],
  opts: { json?: boolean; env?: Record<string, string | undefined> } = {},
): Promise<{ code: number; out: string; json: Record<string, unknown>; err: string }> {
  const sink = { out: [] as string[], err: [] as string[] };
  const full = opts.json === false ? ["pack", ...args] : ["pack", ...args, "--json"];
  const code = await runMutiny(full, makeIo(sink, opts.env));
  const out = sink.out.join("\n");
  return {
    code,
    out,
    json: opts.json === false || !out ? {} : (JSON.parse(out) as Record<string, unknown>),
    err: sink.err.join("\n"),
  };
}

async function startStaticServer(rootDir: string): Promise<{ url: string; requestedPaths: string[]; close: () => Promise<void> }> {
  const requestedPaths: string[] = [];
  const server: Server = createServer((req, res) => {
    const reqPath = (req.url ?? "/").split("?")[0] ?? "/";
    requestedPaths.push(reqPath);
    const rel = reqPath.replace(/^\/+/, "");
    const abs = path.resolve(rootDir, rel);
    if (!abs.startsWith(path.resolve(rootDir)) || !existsSync(abs)) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
      return;
    }
    const bytes = readFileSync(abs);
    res.writeHead(200, { "content-type": abs.endsWith(".json") ? "application/json" : "application/octet-stream" });
    res.end(bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind static test server");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requestedPaths,
    close: () => new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), "mutiny-pack-2271-"));
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("mutiny pack search & verified publisher identity (Issue #2271)", () => {
  it("refuses search when no registries are configured or when registry is missing/corrupt", async () => {
    const none = await runPack(["search", "retention"], { json: false });
    expect(none.code).toBe(2);
    expect(none.err).toMatch(/--registry/);

    const missing = await runPack(["search", "retention", "--registry", at("does-not-exist")], { json: false });
    expect(missing.code).toBe(1);
    expect(missing.err).toMatch(/has no registry\.json/);

    await mkdir(at("corrupt-reg"), { recursive: true });
    writeFileSync(at("corrupt-reg", "registry.json"), "{not-json");
    const corrupt = await runPack(["search", "retention", "--registry", at("corrupt-reg")]);
    expect(corrupt.code).toBe(1);
    expect(corrupt.json.ok).toBe(false);
  });

  it("refuses an identity registry containing forbidden legacy algorithms (ed25519 / p-256 / rsa-2048)", async () => {
    const fakePub = Buffer.from([1, 2, 3, 4]).toString("base64url");
    for (const alg of ["ed25519", "p-256", "rsa-2048"]) {
      const regFile = at(`bad-id-${alg}.json`);
      writeFileSync(
        regFile,
        JSON.stringify({
          format: "mutinybim-identity-registry",
          formatVersion: 1,
          issuer: "Bad Host",
          publishers: [{ id: "bad", name: "Bad", subject: "bad", keys: [{ alg, keyId: "sha512:00", publicKey: fakePub }] }],
        }),
      );
      const res = await runPack(["search", "anything", "--registry", at("corrupt-reg"), "--identity-registry", regFile], { json: false });
      expect(res.code).toBe(1);
      expect(res.err).toMatch(/ml-dsa-87/i);
    }
  });

  withMlDsa("runs full init -> build -> ML-DSA-87 sign -> publish -> verify (--identity-registry) -> search (folder + HTTP + config + env)", async () => {
    // 1. Scaffold & customize two packs from different publishers.
    expect((await runPack(["init", "acme-retention", "--dir", at("acme-retention"), "--author-id", "acme-jane", "--author-name", "J. Doe"])).code).toBe(0);
    const acmeManifestPath = at("acme-retention", "mutinybim.json");
    const acmeManifest = JSON.parse(readFileSync(acmeManifestPath, "utf8")) as Record<string, unknown>;
    acmeManifest.summary = "Stormwater retention basin classes and sizing parameters.";
    acmeManifest.tags = ["stormwater", "civil", "retention"];
    writeFileSync(acmeManifestPath, JSON.stringify(acmeManifest, null, 2));

    expect((await runPack(["init", "indie-planter", "--dir", at("indie-planter"), "--author-id", "indie-bob", "--author-name", "B. Indie"])).code).toBe(0);
    const indieManifestPath = at("indie-planter", "mutinybim.json");
    const indieManifest = JSON.parse(readFileSync(indieManifestPath, "utf8")) as Record<string, unknown>;
    indieManifest.summary = "Site planter boxes with retention soil volume.";
    indieManifest.tags = ["landscape", "stormwater"];
    writeFileSync(indieManifestPath, JSON.stringify(indieManifest, null, 2));

    // 2. Build both packs.
    expect((await runPack(["build", at("acme-retention")])).code).toBe(0);
    expect((await runPack(["build", at("indie-planter")])).code).toBe(0);
    const acmeTgz = at("acme-retention", "dist", "acme-retention-0.1.0.tgz");
    const indieTgz = at("indie-planter", "dist", "indie-planter-0.1.0.tgz");

    // 3. Generate ML-DSA-87 keys and sign both.
    expect((await runPack(["key", "--out", at("keys", "acme.key"), "--dir", at("acme-retention")])).code).toBe(0);
    expect((await runPack(["key", "--out", at("keys", "indie.key"), "--dir", at("indie-planter")])).code).toBe(0);
    expect((await runPack(["sign", acmeTgz, "--key", at("keys", "acme.key")])).code).toBe(0);
    expect((await runPack(["sign", indieTgz, "--key", at("keys", "indie.key")])).code).toBe(0);

    // 4. Publish to two static registry folders.
    expect((await runPack(["publish", acmeTgz, "--registry", at("reg-acme"), "--name", "Acme Official Packs"])).code).toBe(0);
    expect((await runPack(["publish", indieTgz, "--registry", at("reg-community"), "--name", "Community Packs"])).code).toBe(0);
    expect(existsSync(at("reg-acme", "catalog.json"))).toBe(true);
    expect(existsSync(at("reg-community", "catalog.json"))).toBe(true);

    // 5. Write host identity registry pinning Acme's ML-DSA-87 public key (and NOT Indie's).
    const acmePub = JSON.parse(readFileSync(at("keys", "acme.pub.json"), "utf8")) as MlDsa87PublicKey;
    const identityRegistryPath = at("host-identities.json");
    writeFileSync(
      identityRegistryPath,
      JSON.stringify(
        {
          format: "mutinybim-identity-registry",
          formatVersion: 1,
          issuer: "Host Firm Identity Registry",
          updatedAt: "2026-12-30T12:00:00Z",
          publishers: [
            {
              id: "acme",
              name: "Acme Engineering Co.",
              organization: "Acme Engineering",
              provider: PACK_KEY_PROVIDER_ID,
              subject: "acme-jane",
              scopes: ["acme"],
              status: "active",
              keys: [
                {
                  alg: ML_DSA_87_ALG,
                  keyId: acmePub.keyId,
                  publicKey: acmePub.publicKey,
                  status: "active",
                  validFrom: "2026-01-01T00:00:00Z",
                  validUntil: "2028-01-01T00:00:00Z",
                },
              ],
            },
          ],
        },
        null,
        2,
      ),
    );

    // 6. Verify via --identity-registry (no --trust required for verified publisher!).
    const verifyOk = await runPack(["verify", acmeTgz, "--identity-registry", identityRegistryPath]);
    expect(verifyOk.code).toBe(0);
    expect(verifyOk.json).toMatchObject({
      ok: true,
      package: "@acme/retention",
      publisher: { status: "verified", publisherId: "acme", publisherName: "Acme Engineering Co." },
    });

    // Human-readable verify output includes publisher line.
    const verifyText = await runPack(["verify", acmeTgz, "--identity-registry", identityRegistryPath], { json: false });
    expect(verifyText.code).toBe(0);
    expect(verifyText.out).toMatch(/publisher: verified \(Acme Engineering Co\.\)/);

    // Unknown publisher fails when verified only against host identity registry,
    // and passes with explicit `unverified` status when locally trusted via --trust.
    const verifyUnknownFail = await runPack(["verify", indieTgz, "--identity-registry", identityRegistryPath]);
    expect(verifyUnknownFail.code).toBe(1);
    expect(verifyUnknownFail.json).toMatchObject({ ok: false, publisher: { status: "unverified" } });

    const verifyUnknownTrusted = await runPack([
      "verify",
      indieTgz,
      "--trust",
      at("keys", "indie.pub.json"),
      "--identity-registry",
      identityRegistryPath,
    ]);
    expect(verifyUnknownTrusted.code).toBe(0);
    expect(verifyUnknownTrusted.json).toMatchObject({ ok: true, publisher: { status: "unverified" } });

    // Revoked key fails closed even when --trust is passed!
    const revokedRegistryPath = at("host-identities-revoked.json");
    writeFileSync(
      revokedRegistryPath,
      JSON.stringify({
        format: "mutinybim-identity-registry",
        formatVersion: 1,
        issuer: "Host Firm Identity Registry",
        publishers: [
          {
            id: "acme",
            name: "Acme Engineering Co.",
            provider: PACK_KEY_PROVIDER_ID,
            subject: "acme-jane",
            scopes: ["acme"],
            keys: [
              {
                alg: ML_DSA_87_ALG,
                keyId: acmePub.keyId,
                publicKey: acmePub.publicKey,
                status: "revoked",
                revokedAt: "2026-12-29T00:00:00Z",
                revokedReason: "Leaked laptop key",
              },
            ],
          },
        ],
      }),
    );
    const verifyRevoked = await runPack([
      "verify",
      acmeTgz,
      "--trust",
      at("keys", "acme.pub.json"),
      "--identity-registry",
      revokedRegistryPath,
    ]);
    expect(verifyRevoked.code).toBe(1);
    expect(verifyRevoked.json).toMatchObject({ ok: false, publisher: { status: "revoked" } });

    // Tampered package fails closed with status "mismatch" (NEVER "verified").
    const origFiles = readPackageTar(new Uint8Array(gunzipSync(readFileSync(acmeTgz))));
    const sigJson = JSON.parse(new TextDecoder().decode(origFiles.get("signatures/1.json"))) as { signature: string };
    sigJson.signature = `Z${sigJson.signature.slice(1)}`;
    const tamperedTgz = at("acme-tampered.tgz");
    writeFileSync(tamperedTgz, await packPackageTgz(new Map(origFiles).set("signatures/1.json", new TextEncoder().encode(JSON.stringify(sigJson))), codec));
    const verifyTampered = await runPack(["verify", tamperedTgz, "--identity-registry", identityRegistryPath]);
    expect(verifyTampered.code).toBe(1);
    expect(verifyTampered.json).toMatchObject({ ok: false, publisher: { status: "mismatch" } });

    // 7. Serve reg-community over real HTTP to test HTTP static registry search + metadata-only guarantee!
    const httpServer = await startStaticServer(at("reg-community"));
    try {
      // Multi-registry search (local folder + HTTP URL), JSON output.
      const multi = await runPack([
        "search",
        "retention",
        "stormwater",
        "--registry",
        at("reg-acme"),
        "--registry",
        httpServer.url,
        "--identity-registry",
        identityRegistryPath,
      ]);
      expect(multi.code).toBe(0);
      const hits = multi.json.hits as { name: string; publisher: { status: string } }[];
      expect(hits.map((h) => h.name)).toEqual(["@acme/retention", "@indie/planter"]);
      expect(hits[0]?.publisher.status).toBe("verified");
      expect(hits[1]?.publisher.status).toBe("unverified");

      // Search NEVER downloads .tgz package archives!
      expect(httpServer.requestedPaths.some((p) => p.endsWith(".tgz"))).toBe(false);
      expect(httpServer.requestedPaths).toContain("/registry.json");
      expect(httpServer.requestedPaths).toContain("/catalog.json");

      // Human-readable table output shows verified badge & metadata-only note.
      const table = await runPack(
        ["search", "retention", "--registry", at("reg-acme"), "--registry", httpServer.url, "--identity-registry", identityRegistryPath],
        { json: false },
      );
      expect(table.code).toBe(0);
      expect(table.out).toContain("PACKAGE");
      expect(table.out).toContain("verified (Acme Engineering Co.)");
      expect(table.out).toContain("unverified");
      expect(table.out).toContain("metadata only; nothing downloaded or installed");

      // --verified-only filters out unverified indie pack.
      const verifiedOnly = await runPack([
        "search",
        "stormwater",
        "--registry",
        at("reg-acme"),
        "--registry",
        httpServer.url,
        "--identity-registry",
        identityRegistryPath,
        "--verified-only",
      ]);
      expect(verifiedOnly.code).toBe(0);
      expect((verifiedOnly.json.hits as { name: string }[]).map((h) => h.name)).toEqual(["@acme/retention"]);

      // Known-registries config file + env var support!
      const registriesFile = at("registries.json");
      writeFileSync(
        registriesFile,
        JSON.stringify({
          format: "mutinybim-registries",
          formatVersion: 1,
          identityRegistry: "./host-identities.json",
          registries: [
            { label: "Acme", location: "./reg-acme" },
            { label: "Community HTTP", location: httpServer.url },
          ],
        }),
      );
      const fromConfig = await runPack(["search", "--registries-file", registriesFile, "--tag", "civil"]);
      expect(fromConfig.code).toBe(0);
      expect((fromConfig.json.hits as { name: string; publisher: { status: string } }[])).toEqual([
        expect.objectContaining({ name: "@acme/retention", publisher: expect.objectContaining({ status: "verified" }) }),
      ]);

      const fromEnv = await runPack(["search", "planter"], {
        env: { MUTINYBIM_PACK_REGISTRIES: registriesFile },
      });
      expect(fromEnv.code).toBe(0);
      expect((fromEnv.json.hits as { name: string }[]).map((h) => h.name)).toEqual(["@indie/planter"]);
    } finally {
      await httpServer.close();
    }
  });
});
