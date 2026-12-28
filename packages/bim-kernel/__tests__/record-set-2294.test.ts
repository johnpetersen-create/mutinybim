/** @jest-environment node */
import { readFileSync, readdirSync } from "node:fs";
import { withMlDsa } from "./ml-dsa-runtime";
import { join } from "node:path";
import {
  ML_DSA_87_ALG,
  RecordSetError,
  asRevision,
  base64UrlEncode,
  blockTableInputSchema,
  buildSheetSceneFor,
  contentDigestOfSync,
  DEFAULT_SETTINGS,
  executeCommand,
  generateMlDsa87Key,
  recordSetChanges,
  recordSetDigest,
  recordSetDraft,
  recordSetManifest,
  recordSetPayload,
  recordSetPlan,
  renderFieldBlock,
  sceneToSvg,
  sheetPrintHash,
  signRecordSet,
  verifyRecordSet,
  writeSignatureEnvelope,
  type AuthorRef,
  type Command,
  type ModelState,
  type RecordSetManifest,
} from "@permitzip/bim-kernel";

// Throwaway keys, generated per run. Nothing here is a real signer's key.
const person: AuthorRef = { provider: "record-key", subject: "pe-1", kind: "person", displayName: "R. Engineer" };
const agent: AuthorRef = { provider: "record-key", subject: "agent-1", kind: "agent", onBehalfOf: person } as AuthorRef;

function run(model: ModelState, ...cmds: Command[]): ModelState {
  let cur = model;
  for (const cmd of cmds) {
    const res = executeCommand(cur, cmd);
    if (!res.ok) throw new Error(`Command ${cmd.type} failed: ${JSON.stringify(res)}`);
    cur = res.model;
  }
  return cur;
}

function base(): ModelState {
  return run(
    { modelId: "m-1", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_sheet", sheetId: "sheet-a", number: "A-101", name: "PLAN AS BUILT" },
    { type: "create_sheet", sheetId: "sheet-b", number: "A-102", name: "DETAILS AS BUILT" },
    { type: "add_field_block", itemId: "note-a", sheetId: "sheet-a", at: { x: 40, y: 40 }, block: { template: "Wall W1 moved 200 mm east as built." } },
    { type: "add_field_block", itemId: "note-b", sheetId: "sheet-b", at: { x: 40, y: 40 }, block: { template: "Footing F2 deepened as built." } },
  );
}

const sha512 = (text: string) => contentDigestOfSync(new TextEncoder().encode(text), "sha512");

async function keyFor() {
  const key = await generateMlDsa87Key();
  return { ...key, trusted: { subject: person.subject, displayName: "R. Engineer", keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) } };
}

function issued(model = base()): { manifest: RecordSetManifest; digests: Record<string, string> } {
  const plan = recordSetPlan(model, { from: "as_built", sheets: ["A-101", "A-102"] });
  const digests = { "sheet-a": sha512("pdf of A-101"), "sheet-b": sha512("pdf of A-102") };
  return { manifest: recordSetManifest(plan, { name: "Record set", modelId: model.modelId, issuedAt: "2026-12-27T10:00:00Z", pdfDigests: digests }), digests };
}

describe("record set plan", () => {
  it("lists the chosen sheets in order with each page's sha384 fingerprint as it prints now", () => {
    const model = base();
    const plan = recordSetPlan(model, { from: "as_built", sheets: ["A-102", "sheet-a"] });
    expect(plan.ready).toBe(true);
    expect(plan.source).toEqual({ kind: "as_built" });
    expect(plan.sheets.map((s) => s.number)).toEqual(["A-102", "A-101"]);
    expect(plan.sheets[1]!.pageFingerprint).toBe(sheetPrintHash(model, "sheet-a"));
    expect(plan.sheets[1]!.pageFingerprint).toMatch(/^sha384:[0-9a-f]{96}$/);
  });

  it("retains the title block name used for the issued page fingerprint", () => {
    const model = base();
    const plan = recordSetPlan(model, { from: "as_built", sheets: ["A-101"], projectName: "Showcase" });
    const fingerprint = plan.sheets[0]!.pageFingerprint;
    expect(fingerprint).toBe(sheetPrintHash(model, "sheet-a", "Showcase"));
    expect(fingerprint).not.toBe(sheetPrintHash(model, "sheet-a"));
    expect(recordSetChanges(model, recordSetDraft(plan))[0]?.status).toBe("matches");
  });

  it("takes every sheet when sheets is omitted, and none (not ready) when it is empty", () => {
    const model = base();
    expect(recordSetPlan(model, { from: "as_built" }).sheets.map((s) => s.number)).toEqual(["A-101", "A-102"]);
    const empty = recordSetPlan(model, { from: "as_built", sheets: [] });
    expect(empty.ready).toBe(false);
    expect(empty.sheets).toEqual([]);
    expect(empty.problems.join(" ")).toMatch(/No sheets chosen/);
  });

  it("names missing and repeated sheets, refuses unknown options and an unclear source", () => {
    const model = base();
    const plan = recordSetPlan(model, { from: { version: "Closeout" }, sheets: ["A-101", "A-999", "sheet-a"] });
    expect(plan.ready).toBe(false);
    expect(plan.source).toEqual({ kind: "version", name: "Closeout" });
    expect(plan.missing).toEqual(["A-999"]);
    expect(plan.problems.join(" ")).toMatch(/A-101 is listed twice/);
    expect(() => recordSetPlan(model, { from: "as_built", sheet: ["A-101"] } as never)).toThrow(/sheet isn't a record set option/);
    const sparse = ["A-101"];
    sparse.length = 2;
    expect(() => recordSetPlan(model, { from: "as_built", sheets: sparse })).toThrow(/list of sheet ids/);
    expect(() => recordSetPlan(model, { from: "design" } as never)).toThrow(RecordSetError);
    expect(() => recordSetPlan(model, { from: { version: " " } })).toThrow(/Say where the record set comes from/);
  });

  it("reports a model with no sheets instead of an empty ready set", () => {
    const plan = recordSetPlan({ modelId: "m", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, { from: "as_built" });
    expect(plan.ready).toBe(false);
    expect(plan.problems).toEqual(["This model has no sheets to issue."]);
  });
});

describe("record set manifest", () => {
  it("needs a sha512 or sha384 PDF digest for every planned sheet and nothing else", () => {
    const model = base();
    const plan = recordSetPlan(model, { from: "as_built", sheets: ["A-101", "A-102"] });
    const input = { name: "Record set", modelId: "m-1", issuedAt: "2026-12-27T10:00:00Z" };
    expect(() => recordSetManifest(plan, { ...input, pdfDigests: { "sheet-a": sha512("a") } })).toThrow(/A-102 has no PDF digest/);
    expect(() => recordSetManifest(plan, { ...input, pdfDigests: { "sheet-a": sha512("a"), "sheet-b": `sha256:${"0".repeat(64)}` } })).toThrow(/sha256, md5 and sha1 aren't taken/);
    expect(() => recordSetManifest(plan, { ...input, pdfDigests: { "sheet-a": sha512("a"), "sheet-b": `md5:${"0".repeat(32)}` } })).toThrow(/sha512/);
    expect(() => recordSetManifest(plan, { ...input, pdfDigests: { "sheet-a": sha512("a"), "sheet-b": sha512("b"), "sheet-z": sha512("z") } })).toThrow(/doesn't hold: sheet-z/);
    expect(() => recordSetManifest(recordSetPlan(model, { from: "as_built", sheets: [] }), { ...input, pdfDigests: {} })).toThrow(/can't be issued as planned/);
    const m = recordSetManifest(plan, { ...input, pdfDigests: { "sheet-a": sha512("a"), "sheet-b": sha512("b") } });
    expect(m).toMatchObject({ kind: "mutiny.record_set", v: 1, purpose: "record", modelRevision: model.revision });
    expect(recordSetDigest(m)).toMatch(/^sha512:[0-9a-f]{128}$/);
    // The signed bytes are the canonical JSON: key order doesn't change them.
    const { sheets, ...rest } = m;
    const reordered = JSON.parse(JSON.stringify({ sheets, ...rest }));
    expect(recordSetPayload(reordered)).toEqual(recordSetPayload(m));
  });
});

describe("record set signing (ML-DSA-87)", () => {
  it("refuses unavailable signing rather than changing algorithms", async () => {
    const { manifest } = issued();
    await expect(signRecordSet(manifest, {
      signer: person, privateKey: new Uint8Array(), publicKey: new Uint8Array(),
    }, null)).rejects.toThrow(/Web Crypto|ML-DSA-87/i);
  });

  withMlDsa("verifies a good envelope, through the wire format", async () => {
    const key = await keyFor();
    const { manifest, digests } = issued();
    const env = await signRecordSet(manifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey, signedAt: "2026-12-27T10:05:00Z" });
    expect(env.alg).toBe(ML_DSA_87_ALG);
    const check = await verifyRecordSet(JSON.parse(JSON.stringify(manifest)), digests, writeSignatureEnvelope(env), { trustedKeys: [key.trusted] });
    expect(check).toMatchObject({ status: "signed", alg: "ml-dsa-87", signer: { subject: "pe-1" }, keyId: key.keyId, changedPages: [], extraPages: [] });
    expect(check.manifestDigest).toBe(recordSetDigest(manifest));
  });

  withMlDsa("keeps stored fields byte-stable and attributes a valid envelope only to the trusted key", async () => {
    const key = await keyFor();
    const { manifest, digests } = issued();
    const full = {
      ...manifest, name: " Record set ", note: "issuer extension",
      source: { kind: "version" as const, name: " v2 ", project: "East" },
      sheets: manifest.sheets.map((sheet) => ({ ...sheet, revisionTag: "first issue" })),
    };
    const env = await signRecordSet(full, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey });
    const wire = { ...writeSignatureEnvelope(env), signer: { ...env.signer, displayName: "Untrusted name" } };
    const options = { trustedKeys: [key.trusted] };
    expect(await verifyRecordSet(full, digests, wire, options)).toMatchObject({
      status: "signed", signer: { displayName: key.trusted.displayName }, manifestDigest: recordSetDigest(full),
    });
    for (const edit of [
      { name: full.name.trim() }, { note: "changed" }, { sheets: manifest.sheets },
      { source: { ...full.source, name: "v2" } }, { source: { ...full.source, project: "West" } },
    ]) expect(await verifyRecordSet({ ...full, ...edit }, digests, wire, options)).toMatchObject({ status: "broken", signer: null });
  });

  it("requires strong page digests even for a stored manifest", async () => {
    const key = { privateKey: new Uint8Array(), publicKey: new Uint8Array() };
    const { manifest } = issued();
    const sheets = manifest.sheets.map((sheet) => ({ ...sheet, pdfDigest: "sha256:" + "1".repeat(64) }));
    await expect(signRecordSet({ ...manifest, sheets }, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey })).rejects.toThrow(/sha512/);
  });

  withMlDsa("a changed PDF byte breaks it and names the page", async () => {
    const key = await keyFor();
    const { manifest, digests } = issued();
    const env = await signRecordSet(manifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey });
    const check = await verifyRecordSet(manifest, { ...digests, "sheet-b": sha512("pdf of A-102 ") }, env, { trustedKeys: [key.trusted] });
    expect(check.status).toBe("broken");
    expect(check.changedPages).toEqual(["A-102"]);
    expect(check.pages.find((p) => p.number === "A-102")?.status).toBe("changed");
  });

  withMlDsa("a changed manifest, another key and an untrusted key all read broken", async () => {
    const key = await keyFor();
    const other = await keyFor();
    const { manifest, digests } = issued();
    const env = await signRecordSet(manifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey });
    const edited = { ...manifest, name: "Record set (edited)" };
    expect((await verifyRecordSet(edited, digests, env, { trustedKeys: [key.trusted] })).reasons.join(" ")).toMatch(/changed since it was signed/);
    const forged = await signRecordSet(manifest, { signer: person, privateKey: other.privateKey, publicKey: other.publicKey });
    expect((await verifyRecordSet(manifest, digests, { ...env, signature: forged.signature }, { trustedKeys: [key.trusted] })).status).toBe("broken");
    expect((await verifyRecordSet(manifest, digests, forged, { trustedKeys: [key.trusted] })).status).toBe("broken");
  });

  it("refuses a forbidden or other algorithm for new signatures, and an agent signer", async () => {
    const key = { privateKey: new Uint8Array(), publicKey: new Uint8Array() };
    const { manifest } = issued();
    for (const alg of ["ed25519", "es256", "rsa-2048", "EdDSA"]) {
      await expect(signRecordSet(manifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey, alg })).rejects.toThrow(/neither CNSA 2.0 nor CNSA 1.0/);
    }
    await expect(signRecordSet(manifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey, alg: "es384" })).rejects.toThrow(/ml-dsa-87 only/);
    await expect(signRecordSet(manifest, { signer: agent, privateKey: key.privateKey, publicKey: key.publicKey })).rejects.toThrow(/Only people sign/);
  });

  withMlDsa("reads an envelope with a forbidden algorithm as broken, saying why", async () => {
    const key = await keyFor();
    const { manifest, digests } = issued();
    const env = await signRecordSet(manifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey });
    const check = await verifyRecordSet(manifest, digests, { ...writeSignatureEnvelope(env), alg: "ed25519" }, { trustedKeys: [key.trusted] });
    expect(check).toMatchObject({ status: "broken", alg: "ed25519" });
    expect(check.reasons.join(" ")).toMatch(/neither CNSA 2.0 nor CNSA 1.0/);
  });

  it("detects unsigned sets and missing pages without needing a signing provider", async () => {
    const { manifest, digests } = issued();
    expect((await verifyRecordSet(manifest, digests, null)).status).toBe("unsigned");
    expect((await verifyRecordSet(manifest, { "sheet-a": digests["sheet-a"] }, null)).status).toBe("broken");
  });

  withMlDsa("unverifiable without keys, unlike digests and extra pages", async () => {
    const key = await keyFor();
    const { manifest, digests } = issued();
    const env = await signRecordSet(manifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey });
    expect((await verifyRecordSet(manifest, digests, env)).status).toBe("unverifiable");
    expect((await verifyRecordSet(manifest, digests, env, { trustedKeys: [] })).status).toBe("unverifiable");
    const unlike = await verifyRecordSet(manifest, { ...digests, "sheet-a": contentDigestOfSync(new TextEncoder().encode("pdf of A-101"), "sha384") }, env, { trustedKeys: [key.trusted] });
    expect(unlike.status).toBe("broken");
    expect(unlike.pages[0]!.status).toBe("not_comparable");
    expect(unlike.reasons.join(" ")).toMatch(/Measure the PDF with sha512/);
    const extra = await verifyRecordSet(manifest, { ...digests, "sheet-z": sha512("z") }, env, { trustedKeys: [key.trusted] });
    expect(extra).toMatchObject({ status: "signed", extraPages: ["sheet-z"] });
    expect((await verifyRecordSet({ kind: "something else" }, digests, env)).status).toBe("broken");
  });
});

describe("record set check table (live)", () => {
  function withCheck(model: ModelState, record: unknown, signature?: unknown): ModelState {
    return run(
      model,
      { type: "create_sheet", sheetId: "sheet-g", number: "G-985", name: "RECORD SET CHECK" },
      { type: "add_field_block", itemId: "check", sheetId: "sheet-g", at: { x: 40, y: 60 }, block: { template: "Record set check", title: "RECORD SET CHECK", table: { kind: "record_set", record, ...(signature ? { signature } : {}) } as never } },
    );
  }
  const block = (m: ModelState) => {
    const item = m.elements["check" as never] as { block: Parameters<typeof renderFieldBlock>[1] };
    return renderFieldBlock(m, item.block).text;
  };

  it("matches when nothing changed; an edit to a listed sheet changes it and the old model prints the identical sheet", () => {
    const model = base();
    const withG = withCheck(model, recordSetDraft(recordSetPlan(model, { from: "as_built", sheets: ["A-101", "A-102"] })));
    expect(block(withG)).toMatch(/A-101 \| PLAN AS BUILT \| — \| sha384:[0-9a-f]{12}… \| MATCHES RECORD/);
    expect(block(withG)).toMatch(/Status: PLANNED: 2 sheets print as planned/);
    const before = sceneToSvg(buildSheetSceneFor(withG, "sheet-g", { projectName: "" }));
    const edited = run(withG, { type: "add_field_block", itemId: "note-a2", sheetId: "sheet-a", at: { x: 40, y: 90 }, block: { template: "Duct D4 rerouted." } });
    expect(block(edited)).toMatch(/A-101 .*CHANGED SINCE RECORD/);
    expect(block(edited)).toMatch(/Status: CHANGED SINCE RECORD: A-101/);
    expect(sceneToSvg(buildSheetSceneFor(edited, "sheet-g", { projectName: "" }))).not.toBe(before);
    const undone = run(edited, { type: "delete_drawing_item", itemId: "note-a2" });
    expect(sceneToSvg(buildSheetSceneFor(undone, "sheet-g", { projectName: "" }))).toBe(before);
  });

  it("names a deleted sheet instead of dropping it", () => {
    const model = base();
    const withG = withCheck(model, recordSetDraft(recordSetPlan(model, { from: "as_built", sheets: ["A-101", "A-102"] })));
    const gone = run(withG, { type: "delete_sheet", sheetId: "sheet-b" });
    expect(recordSetChanges(gone, recordSetDraft(recordSetPlan(model, { from: "as_built", sheets: ["A-101", "A-102"] }))).map((s) => s.status)).toEqual(["matches", "deleted"]);
    expect(block(gone)).toMatch(/A-102 .*SHEET DELETED/);
  });

  withMlDsa("shows an attached ML-DSA-87 signature without claiming it valid, and a tampered record as broken", async () => {
    const key = await keyFor();
    const { manifest } = issued();
    const env = writeSignatureEnvelope(await signRecordSet(manifest, { signer: person, privateKey: key.privateKey, publicKey: key.publicKey }));
    const m = withCheck(base(), manifest, env);
    expect(block(m)).toMatch(/ML-DSA-87 \| R\. Engineer \| sha512:/);
    expect(block(m)).toMatch(/SIGNATURE ATTACHED over this record.*documents\.verifyRecordSet/);
    const tampered = withCheck(base(), { ...manifest, name: "Other" }, env);
    expect(block(tampered)).toMatch(/BROKEN: the record changed since it was signed/);
    expect(withCheck(base(), manifest).elements).toBeDefined();
    expect(block(withCheck(base(), manifest))).toMatch(/Status: UNSIGNED/);
  });

  it("leaves a sheet that holds a record set check out of a plan", () => {
    const model = base();
    const withG = withCheck(model, recordSetDraft(recordSetPlan(model, { from: "as_built", sheets: ["A-101"] })));
    const plan = recordSetPlan(withG, { from: "as_built", sheets: ["A-101", "G-985"] });
    expect(plan.ready).toBe(false);
    expect(plan.problems.join(" ")).toMatch(/G-985 holds a record set check/);
  });

  it("refuses a signature on a draft and a record listing a sheet twice", () => {
    const model = base();
    const draft = recordSetDraft(recordSetPlan(model, { from: "as_built", sheets: ["A-101"] }));
    expect(blockTableInputSchema.safeParse({ kind: "record_set", record: draft }).success).toBe(true);
    const { manifest } = issued();
    expect(blockTableInputSchema.safeParse({ kind: "record_set", record: { ...draft, sheets: [draft.sheets[0], draft.sheets[0]] } }).success).toBe(false);
    expect(blockTableInputSchema.safeParse({ kind: "record_set", record: draft, signature: { v: 1, alg: "ml-dsa-87", provider: "p", keyId: "k", signer: { provider: "p", subject: "s", kind: "person" }, payloadDigest: recordSetDigest(manifest), signature: "AA" } }).success).toBe(false);
  });
});

describe("no forbidden classical algorithm in the record set code", () => {
  it("names Ed25519, P-256, X25519, DSA or RSA-2048 only in refusal lists", () => {
    const dir = join(__dirname, "..", "src", "drawing");
    const files = readdirSync(dir).filter((f) => f.startsWith("record-set"));
    expect(files.sort()).toEqual(["record-set-format.ts", "record-set.ts"]);
    for (const f of files) {
      const text = readFileSync(join(dir, f), "utf8");
      expect(text).not.toMatch(/ed25519|eddsa|p-256|es256\b|x25519|secp256k1|rsa-2048|generateKeyPair|createSign|\bECDSA\b/i);
    }
  });
});
