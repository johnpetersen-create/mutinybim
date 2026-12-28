/**
 * @jest-environment node
 *
 * #2294 in the kit: `documents.recordSetPlan` plans an as-built record set,
 * `documents.recordSetCheck` puts its live check on a sheet, and
 * `documents.verifyRecordSet` checks an issued set's ML-DSA-87 envelope.
 * A script never holds a key: the test signs as the host would, with a
 * throwaway key generated per run.
 */
import { withMlDsa } from "../../bim-kernel/__tests__/ml-dsa-runtime";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  base64UrlEncode,
  contentDigestOfSync,
  generateMlDsa87Key,
  recordSetManifest,
  renderFieldBlock,
  signRecordSet,
  writeSignatureEnvelope,
  type BimElement,
  type Command,
  type ModelState,
  type Revision,
} from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, kitDeclarations, runScript, searchReference, sliceModel, type RecordSetPlan } from "../src";

const FEATURES = Object.values(PROTOCOL_FEATURES);
type Ctx = Parameters<Parameters<typeof defineScript>[0]["run"]>[0];

function baseModel(): ModelState {
  return { modelId: "record-set-kit", revision: 1 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
}

function withLevel(): ModelState {
  const level = { id: "L1", version: 1, authoredRev: {}, kind: "level", name: "Level 1", elevationMm: 0 } as unknown as BimElement;
  return { ...baseModel(), elements: { L1: level } };
}

function sheets(ctx: Ctx) {
  ctx.edit({ type: "create_sheet", sheetId: "sh-a", number: "A-101", name: "PLAN AS BUILT" });
  ctx.edit({ type: "create_sheet", sheetId: "sh-b", number: "A-102", name: "DETAILS AS BUILT" });
  ctx.edit({ type: "create_sheet", sheetId: "sh-g", number: "G-985", name: "RECORD SET CHECK" });
  ctx.edit({ type: "add_field_block", itemId: "n-a", sheetId: "sh-a", at: { x: 40, y: 40 }, block: { template: "Wall W1 as built." } });
}

async function run(body: (ctx: Ctx) => void | Promise<void>, reads: Parameters<typeof defineScript>[0]["reads"] = { all: true }, model = baseModel()) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, async run(ctx) { await body(ctx); ctx.report("done", true); } });
  return runScript(script, { slice: sliceModel(model, reads, [], FEATURES), values: {}, scriptHash: "sha256:record-set-kit" });
}

describe("record sets in the kit (#2294)", () => {
  it("plans, places a live check, and the check reads the planned sheets", async () => {
    let plan: RecordSetPlan | undefined;
    const out = await run((ctx) => {
      sheets(ctx);
      plan = documents.recordSetPlan(ctx, { from: "as_built", sheets: ["A-101", "A-102"] });
      expect(documents.recordSetCheck(ctx, { sheet: "G-985", record: plan, id: "chk" })).toBe("chk");
    });
    let model = baseModel();
    for (const cmd of out.kind === "edits" ? out.batches.flatMap((b) => b.commands) : []) {
      const res = executeCommand(model, cmd as Command);
      if (!res.ok) throw new Error(JSON.stringify(res));
      model = res.model;
    }
    const item = model.elements["chk" as never] as unknown as { block: Parameters<typeof renderFieldBlock>[1] };
    const text = renderFieldBlock(model, item.block).text;
    expect(plan!.ready).toBe(true);
    expect(plan!.sheets.map((s) => s.number)).toEqual(["A-101", "A-102"]);
    expect(text).toMatch(/A-101 \| PLAN AS BUILT .*MATCHES RECORD/);
    expect(text).toMatch(/Status: PLANNED/);
  });

  it("refuses a plan with problems, the check on one of its own sheets, and unknown options", async () => {
    await expect(run((ctx) => {
      sheets(ctx);
      documents.recordSetCheck(ctx, { sheet: "G-985", record: documents.recordSetPlan(ctx, { from: "as_built", sheets: [] }) });
    })).rejects.toThrow(/documents\.recordSetCheck: This record set can't be issued as planned: No sheets chosen/);
    await expect(run((ctx) => {
      sheets(ctx);
      documents.recordSetCheck(ctx, { sheet: "A-101", record: documents.recordSetPlan(ctx, { from: "as_built", sheets: ["A-101"] }) });
    })).rejects.toThrow(/a sheet the record set doesn't hold/);
    await expect(run((ctx) => {
      sheets(ctx);
      documents.recordSetPlan(ctx, { from: "as_built", sheet: ["A-101"] } as never);
    })).rejects.toThrow(/sheet isn't a record set option/);
    await expect(run((ctx) => {
      sheets(ctx);
      documents.recordSetCheck(ctx, { sheet: "G-985", record: documents.recordSetPlan(ctx, { from: "as_built" }), place: "x" } as never);
    })).rejects.toThrow(/place isn't an option/);
  });

  it("needs the whole model, refusing a partial slice", async () => {
    await expect(run((ctx) => {
      documents.recordSetPlan(ctx, { from: "as_built" });
    }, { kinds: ["sheet"] }, withLevel())).rejects.toThrow(/reads the whole model\. Set reads: \{ all: true \}/);
  });

  withMlDsa("verifies an issued set signed on the host, and names a changed page", async () => {
    const key = await generateMlDsa87Key();
    const trusted = { subject: "pe-1", displayName: "R. Engineer", keyId: key.keyId, publicKey: base64UrlEncode(key.publicKey) };
    let plan: RecordSetPlan | undefined;
    await run((ctx) => {
      sheets(ctx);
      plan = documents.recordSetPlan(ctx, { from: "as_built", sheets: ["A-101", "A-102"] });
    });
    const sha512 = (t: string) => contentDigestOfSync(new TextEncoder().encode(t), "sha512");
    const digests = { "sh-a": sha512("a.pdf"), "sh-b": sha512("b.pdf") };
    const manifest = recordSetManifest(plan as never, { name: "Record set", modelId: "record-set-kit", issuedAt: "2026-12-27T10:00:00Z", pdfDigests: digests });
    const env = writeSignatureEnvelope(await signRecordSet(manifest, { signer: { provider: "record-key", subject: "pe-1", kind: "person", displayName: "R. Engineer" }, privateKey: key.privateKey, publicKey: key.publicKey }));
    const checks: unknown[] = [];
    await run(async () => {
      checks.push(await documents.verifyRecordSet(manifest, digests, env, { trustedKeys: [trusted] }));
      checks.push(await documents.verifyRecordSet(manifest, { ...digests, "sh-b": sha512("b2.pdf") }, env, { trustedKeys: [trusted] }));
      checks.push(await documents.verifyRecordSet(manifest, digests, null));
    });
    expect(checks[0]).toMatchObject({ status: "signed", alg: "ml-dsa-87", signer: { subject: "pe-1" } });
    expect(checks[1]).toMatchObject({ status: "broken", changedPages: ["A-102"] });
    expect(checks[2]).toMatchObject({ status: "unsigned" });
    await expect(documents.verifyRecordSet(manifest, digests, env, { keys: [] } as never)).rejects.toThrow(/keys isn't an option/);
  });

  it("is in the reference and the declarations", () => {
    const decl = kitDeclarations();
    expect(decl).toContain("export interface RecordSetPlan");
    expect(decl).toContain("export interface RecordSetCheck");
    const names = searchReference("record set as built record drawings sign").map((h) => h.name);
    expect(names).toEqual(expect.arrayContaining(["documents.recordSetPlan", "documents.verifyRecordSet"]));
  });
});
