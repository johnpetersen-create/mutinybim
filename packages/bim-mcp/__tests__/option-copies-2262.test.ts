/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/*
 * #2262 Later Step 3: end-to-end live MCP verification of `checks.compareOptions`
 * reading design options stored as `option` lineage copies (`role: "option"` in
 * `lineages/roles.ts`) through real `LineageService` + `NativeModelAuthorizer`.
 */
import { resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { branchModelId, localRuleElementId, type Actor, type Command, type ModelState } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { AgentSession } from "@permitzip/bim-sync";
import { lineageRights, type LineageRow } from "@permitzip/bim-sync/lineages";
import { LOCAL_SCHEMAS, createBimToolServer } from "@permitzip/bim-mcp";
import { LOCAL_RUNS_WHERE, createLocalHost, startInMemoryModelServer, starterModel, type LocalModelServer } from "@permitzip/bim-mcp/local";
import type { DesignOptionComparison } from "@permitzip/bim-script";
import { runConnectedScript } from "../src/examples";

const REPO_ROOT = resolve(__dirname, "../../..");
const MODEL = "option-copies-2262";
const avery: Actor = { id: "user-avery", name: "Avery", kind: "human" };
const morgan: Actor = { id: "user-morgan", name: "Morgan", kind: "human" };

let models: LocalModelServer;
let hostAvery: ReturnType<typeof createLocalHost>;
let clientAvery: Client;
let hostMorgan: ReturnType<typeof createLocalHost>;
let clientMorgan: Client;

async function onLine<T>(modelId: string, work: (session: AgentSession) => Promise<T>, actor: Actor = avery): Promise<T> {
  const session = await AgentSession.open({ url: models.url, token: "local", modelId, actor, socketFactory: models.socketFactory });
  try {
    return await work(session);
  } finally {
    session.close();
  }
}

async function edit(modelId: string, command: Command, key: string, actor: Actor = avery): Promise<void> {
  await onLine(modelId, async (s) => {
    const out = await s.edit(command, { idempotencyKey: `opt-copy-${key}` });
    if (out.status !== "saved") throw new Error(JSON.stringify(out));
  }, actor);
}

beforeAll(async () => {
  installFirstPartyAddOns();
  models = startInMemoryModelServer({
    branches: true,
    seededModelsOnly: true,
    authorize: async (hello) => {
      const ownerId = hello.actor.id.startsWith("agent:") && hello.actor.id.split(":").length >= 3
        ? hello.actor.id.split(":")[1]!
        : hello.actor.id;
      const isMorgan = ownerId === morgan.id;
      const rightsOf = (chain: readonly LineageRow[]) =>
        lineageRights({ userId: ownerId, model: { read: true, edit: !isMorgan }, chain, grants: [] });
      return {
        ok: true as const,
        principal: {
          actorId: hello.actor.id,
          canWrite: !isMorgan,
          lineage: { lineageId: "main", personId: ownerId, rights: new Map(), rightsOf },
        },
      };
    },
  });
  const start: ModelState = starterModel(MODEL);
  await models.seed(start);
  hostAvery = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto", person: avery.id });
  hostMorgan = createLocalHost({ server: models, repoRoot: REPO_ROOT, approve: "auto", person: morgan.id });

  const serverAvery = createBimToolServer({ host: hostAvery, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  clientAvery = new Client({ name: "opt-copy-avery", version: "1.0.0" });
  const [a1, b1] = InMemoryTransport.createLinkedPair();
  await Promise.all([serverAvery.connect(b1), clientAvery.connect(a1)]);

  const serverMorgan = createBimToolServer({ host: hostMorgan, schemas: LOCAL_SCHEMAS, runsWhere: LOCAL_RUNS_WHERE });
  clientMorgan = new Client({ name: "opt-copy-morgan", version: "1.0.0" });
  const [a2, b2] = InMemoryTransport.createLinkedPair();
  await Promise.all([serverMorgan.connect(b2), clientMorgan.connect(a2)]);
}, 180_000);

afterAll(async () => {
  await clientAvery?.close();
  await clientMorgan?.close();
  hostAvery?.dispose();
  hostMorgan?.dispose();
  await models?.close();
});

it("compares role='option' copies via checks.compareOptions with exact parity to overlays, enforces role/auth fail-closed, and mutates nothing in preview", async () => {
  // Seed office envelope, climate, window types and a window on Main.
  const seedScript = `
    import { building, defineScript, units } from "@permitzip/bim-script";
    const { mm } = units;
    const at = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
    export default defineScript({
      kind: "layout",
      reads: { all: true },
      parameters: {},
      run(ctx) {
        building.setSiteLocation(ctx, { climate: { climateZone: "4A" } });
        for (const [typeId, name, u, shgc] of [
          ["opt-win-double", "Double window", 2.8, 0.4],
          ["opt-win-triple", "Triple window", 1.0, 0.25],
          ["opt-win-special", "Special window", 0.8, 0.2],
        ] as const) {
          ctx.edit({ type: "create_element_type", typeId, name, forKinds: ["opening"], values: { "architecture.thermal_transmittance": u, "architecture.shgc": shgc } });
        }
        const outline = [at(0, 0), at(9000, 0), at(9000, 7000), at(0, 7000)];
        const walls = building.walls(ctx, { level: "level-1", points: outline, closed: true, thickness: mm(278), height: mm(3000), values: { "material.layer_set": "architecture.ext_wall_stucco_r20", "architecture.is_external": true } });
        building.roof(ctx, { level: "level-1", form: "flat", baseOffset: mm(3000), points: outline, values: { "material.layer_set": "architecture.roof_standing_seam_r30" } });
        const winId = building.window(ctx, { wall: walls.element(1), along: mm(4500), width: mm(1800), height: mm(1500), sill: mm(900), typeId: "opt-win-double" });
        building.spaceInWalls(ctx, { level: "level-1", inside: at(4500, 3500), number: "101", name: "Office" });
        ctx.report("winId", winId);
      },
    });
  `;
  const seeded = await runConnectedScript(clientAvery, { model_id: MODEL }, seedScript, { apply: true });
  if (!seeded.ok) throw new Error(JSON.stringify(seeded));
  const seedReport = Object.fromEntries((((seeded.preview as { report?: { label: string; value: unknown }[] }).report) ?? []).map((r) => [r.label, r.value]));
  const winId = String(seedReport["winId"]);
  const baseHead = await models.head(MODEL);
  if (!baseHead) throw new Error("Expected seeded base head");
  const baseRev = Number(baseHead.revision);

  // Create two `role: "option"` copies, one `role: "proposal"` branch, and one `role: "private_option"` copy.
  const makeCopy = async (name: string, role: string) => {
    const res = await onLine(MODEL, (s) => s.lineageRequest({ type: "lineage_create", name, role }));
    if (res.type !== "lineage_saved") throw new Error(JSON.stringify(res));
    return res.lineage;
  };
  const tripleCopy = await makeCopy("Triple glazing option", "option");
  const specialCopy = await makeCopy("Special glazing option", "option");
  const proposalCopy = await makeCopy("Proposal branch", "proposal");
  const privateCopy = await makeCopy("Avery private study", "private_option");

  // Edit the two `option` copies (plus a committed private note on tripleCopy to prove fail-closed stripping).
  const tripleModelId = branchModelId(MODEL, tripleCopy.id);
  const specialModelId = branchModelId(MODEL, specialCopy.id);
  await edit(tripleModelId, { type: "set_element_type", elementIds: [winId], typeId: "opt-win-triple" } as Command, "triple-win");
  const noteRule = {
    ruleId: "test.mcp_opt_copy_note",
    title: "Option copy note anchor",
    summary: "Anchors a private note test on an option copy.",
    discipline: "architecture",
    citation: { instrument: "Internal", edition: "2026", section: "1" },
    applies: {},
    reads: [],
    produces: [{ key: "arch.note_anchor", anchor: "model", value: "1", unit: "count", compare: "at_least" }],
    verification: { status: "draft" },
  };
  await edit(tripleModelId, { type: "add_local_rule", rule: noteRule } as unknown as Command, "triple-rule");
  await edit(tripleModelId, { type: "set_record_notes", recordId: localRuleElementId(noteRule.ruleId), privateNote: { partyId: "firm:a", text: "DO NOT LEAK PRIVATE NOTE" } } as unknown as Command, "triple-note");
  await edit(specialModelId, { type: "set_element_type", elementIds: [winId], typeId: "opt-win-special" } as Command, "special-win");

  // 1. Run `checks.compareOptions` via MCP using auto-discovery (`reads.optionCopies: true`) AND reference overlay comparison in the same script.
  const compareScript = `
    import { checks, defineScript } from "@permitzip/bim-script";
    const book = {
      id: "mcp-opt-book", party: { kind: "owner", id: "o1", label: "Owner" }, basis: "estimate",
      currency: "USD", effectiveDate: "2026-12-01", visibility: { kind: "party_only" },
      rates: () => [
        { typeId: "opt-win-double", unitRate: { minor: 85000, currency: "USD" }, measure: "qto.count", per: "ea", provenance: { ownedBy: { party: "o1" }, source: "mcp-opt-book", date: "2026-12-01" } },
        { typeId: "opt-win-triple", unitRate: { minor: 125000, currency: "USD" }, measure: "qto.count", per: "ea", provenance: { ownedBy: { party: "o1" }, source: "mcp-opt-book", date: "2026-12-01" } },
      ],
    };
    const epd = {
      id: "mcp-opt-epd", label: "Window EPD", effectiveDate: "2026-12-01",
      factors: [
        { id: "fd", typeId: "opt-win-double", kgCo2ePerUnit: 180, per: "ea", measure: "qto.count", source: "EPD" },
        { id: "ft", typeId: "opt-win-triple", kgCo2ePerUnit: 240, per: "ea", measure: "qto.count", source: "EPD" },
      ],
    };
    export default defineScript({
      kind: "layout",
      reads: { all: true, optionCopies: true },
      parameters: {},
      run(ctx) {
        const copies = checks.compareOptions(ctx, { optionCopies: true, cost: { source: book }, carbon: { source: epd } });
        const overlays = checks.compareOptions(ctx, {
          options: [
            { scenario: { id: "ov-triple", label: "Triple overlay", kind: "alternative" }, selectors: [{ where: { typeId: "opt-win-double" }, typeId: "opt-win-triple" }] },
            { scenario: { id: "ov-special", label: "Special overlay", kind: "alternative" }, selectors: [{ where: { typeId: "opt-win-double" }, typeId: "opt-win-special" }] },
          ],
          cost: { source: book },
          carbon: { source: epd },
        });
        const mixed = checks.compareOptions(ctx, {
          options: [{ scenario: { id: "ov-triple", label: "Triple overlay", kind: "alternative" }, selectors: [{ where: { typeId: "opt-win-double" }, typeId: "opt-win-triple" }] }],
          optionCopies: [{ id: ${JSON.stringify(tripleCopy.id)}, label: "Triple Copy Label" }],
          cost: { source: book },
          carbon: { source: epd },
        });
        ctx.report("copies", copies);
        ctx.report("overlays", overlays);
        ctx.report("mixed", mixed);
      },
    });
  `;
  const run = await runConnectedScript(clientAvery, { model_id: MODEL }, compareScript, { apply: false });
  const preview = run.preview as { status?: string; nothing_changed?: boolean; report?: { label: string; value: unknown }[] };
  expect(preview.status).toBe("reported");
  expect(preview.nothing_changed).toBe(true);
  expect(JSON.stringify(run.preview)).not.toContain("DO NOT LEAK PRIVATE NOTE");
  const report = Object.fromEntries((preview.report ?? []).map((r) => [r.label, r.value]));
  const copiesCmp = report["copies"] as DesignOptionComparison;
  const overlaysCmp = report["overlays"] as DesignOptionComparison;
  const mixedCmp = report["mixed"] as DesignOptionComparison;

  // Auto-discovery picked ONLY the two role="option" copies (excluded proposal & private_option).
  expect(copiesCmp.rows.map((r) => r.option)).toEqual([tripleCopy.id, specialCopy.id]);
  expect(copiesCmp.rows[0]).toMatchObject({
    option: tripleCopy.id,
    label: "Triple glazing option",
    sourceKind: "option_copy",
    provenance: {
      sourceKind: "option_copy",
      modelId: tripleModelId,
      lineageId: tripleCopy.id,
      lineageRole: "option",
      parentModelId: MODEL,
      parentLineageId: "main",
      baseRevision: baseRev,
      label: "Triple glazing option",
    },
  });
  expect(copiesCmp.basis.optionCopyRevisions?.[tripleCopy.id]).toMatchObject({
    modelId: tripleModelId,
    lineageId: tripleCopy.id,
    lineageRole: "option",
    parentModelId: MODEL,
    baseRevision: baseRev,
  });

  // Exact value-for-value metric parity with ScenarioOverlay comparison!
  expect(copiesCmp.rows[0]!.energy).toEqual(overlaysCmp.rows[0]!.energy);
  expect(copiesCmp.rows[0]!.cost).toEqual(overlaysCmp.rows[0]!.cost);
  expect(copiesCmp.rows[0]!.carbon).toEqual(overlaysCmp.rows[0]!.carbon);
  expect(copiesCmp.rows[1]!.cost).toBeUndefined();
  expect(copiesCmp.rows[1]!.carbon).toBeUndefined();
  expect(copiesCmp.rows[1]!.notCompared.map((n) => n.metric).sort()).toEqual(["carbon", "cost"]);

  // Mixed mode compares overlay and option_copy side by side with clear sourceKind provenance!
  expect(mixedCmp.rows.map((r) => [r.option, r.sourceKind, r.label])).toEqual([
    ["ov-triple", "overlay", "Triple overlay"],
    [tripleCopy.id, "option_copy", "Triple Copy Label"],
  ]);

  // 2. Explicitly requesting a proposal or private_option copy fails closed with role_not_option!
  const refuseProposal = await runConnectedScript(
    clientAvery,
    { model_id: MODEL },
    `
      import { checks, defineScript } from "@permitzip/bim-script";
      export default defineScript({
        kind: "layout",
        reads: { all: true, optionCopies: [${JSON.stringify(proposalCopy.id)}] },
        parameters: {},
        run(ctx) {
          ctx.report("out", checks.compareOptions(ctx, { optionCopies: [${JSON.stringify(proposalCopy.id)}] }));
        },
      });
    `,
    { apply: false },
  );
  expect(refuseProposal.ok).toBe(false);
  expect((refuseProposal.preview as { message?: string }).message).toMatch(/lineage role "proposal", not "option"/);

  // 3. Viewer (Morgan) can read shared role="option" copies, and probing Avery's private_option fails closed without leaking its existence!
  const morganProbe = await runConnectedScript(
    clientMorgan,
    { model_id: MODEL },
    `
      import { checks, defineScript } from "@permitzip/bim-script";
      export default defineScript({
        kind: "layout",
        reads: { all: true, optionCopies: [${JSON.stringify(privateCopy.id)}] },
        parameters: {},
        run(ctx) {
          ctx.report("out", checks.compareOptions(ctx, { optionCopies: [${JSON.stringify(privateCopy.id)}] }));
        },
      });
    `,
    { apply: false },
  );
  expect(morganProbe.ok).toBe(false);
  expect((morganProbe.preview as { message?: string }).message).toMatch(/not found or you do not have access/i);
  expect(JSON.stringify(morganProbe)).not.toContain("Avery private study");

  // Preview left Main completely untouched!
  expect((await models.head(MODEL))?.revision).toBe(baseHead.revision);
}, 180_000);
