/** @jest-environment node */
import { createHash } from "node:crypto";
import { DEFAULT_SETTINGS, applyChangeset, planCommit, withUpgradePolicy, type Changeset, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, electrical, equipment, runScript, sliceModel, units, type ScriptDefinition } from "../src";

installFirstPartyAddOns();

const IES = ["IESNA:LM-63-2002", "[TEST] Synthetic evidence only", "TILT=NONE",
  "1 1200 1 3 2 1 2 0.1 0.1 0", "1 1 20", "0 45 90", "0 180", "300 200 0", "300 100 0"].join("\n");
const BROKEN = "IESNA:LM-63-2002\nTILT=NONE\n1 2";
const digest = (text: string) => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const empty: ModelState = { modelId: "lighting-evidence", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

const run = (model: ModelState, script: ScriptDefinition) =>
  runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), scriptHash: "lighting-evidence", values: {} });

async function apply(model: ModelState, script: ScriptDefinition): Promise<ModelState> {
  const output = await run(model, script);
  const review = checkScriptOutput(model, output, { features: SERVER_FEATURES, pictures: false });
  if (!review.ok || output.kind !== "edits") throw new Error(JSON.stringify(review));
  let head = model;
  const journal: Changeset[] = [];
  const features = new Set<string>(SERVER_FEATURES);
  for (const command of output.batches) {
    const next = withUpgradePolicy((feature) => features.has(feature), () => planCommit(head, [], {
      baseRevision: head.revision, idempotencyKey: `test-rev-${head.revision}`,
      actor: { id: "lighting-test", name: "Lighting fixture reviewer", kind: "human" }, command,
    }, () => "2026-12-06T00:00:00.000Z", journal));
    if (!next.ok) throw new Error(next.error.message);
    journal.push(next.changeset);
    head = applyChangeset(head, next.changeset);
  }
  return JSON.parse(JSON.stringify(head)) as ModelState;
}

let saved: ModelState;
let ids: Record<string, string>;
beforeAll(async () => {
  saved = await apply(empty, defineScript({
    kind: "layout", reads: {}, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      function fixture(mark: string, x: number, rotationDeg = 0) {
        return equipment.place(ctx, { level, type: "builtin:troffer-2x4-led-em@1", at: { x: units.ft(x), y: units.ft(2) },
          height: units.ft(9), mark, rotationDeg });
      }
      electrical.setLuminaireIes(ctx, fixture("inline", 1, 37), { iesText: IES, tiltDeg: 18 });
      electrical.setLuminaireIes(ctx, fixture("catalog", 3), { iesText: IES, saveAsProfile: "Synthetic web" });
      electrical.setLuminaireIes(ctx, fixture("bad", 5), { iesText: BROKEN, profile: "unknown-test-name" });
      electrical.setLuminaireIes(ctx, fixture("built-in", 7), { profile: "downlight_6_led" });
      electrical.setLuminaireIes(ctx, fixture("external-tilt", 9), { iesText: IES.replace("TILT=NONE", "TILT=not-published.tlt") });
    },
  }));
  ids = Object.fromEntries(Object.values(saved.elements).filter((el) => el.kind === "part").map((el) => [el.mark, el.id]));
});

async function report(
  model: ModelState, fixtureIds: string[], fields: { expectedRevision?: number; expectedModelId?: string } = {},
  kinds = ["part_type", "service_catalog"], touch = false,
) {
  const script = defineScript({
    kind: "layout", reads: { kinds, ids: fixtureIds }, parameters: {},
    run(ctx) {
      if (touch) building.level(ctx, { name: "Unapproved level", elevation: units.ft(20) });
      ctx.report("Evidence", electrical.luminaireSourceEvidence(ctx, { fixtureIds, ...fields }));
    },
  });
  const result = await run(model, script);
  if (result.kind !== "edits") throw new Error(JSON.stringify(result));
  if (!touch) expect(result.batches).toEqual([]);
  return result.report?.[0]?.value;
}

it("reads exact fixture/type/catalog identities, angular intent, and a byte digest without emitting IES content", async () => {
  const catalog = Object.values(saved.elements).find((el) => el.kind === "service_catalog");
  if (!catalog) throw new Error("Missing written catalog.");
  const fixture = saved.elements[ids.inline!];
  if (fixture?.kind !== "part") throw new Error("Missing written fixture.");
  const evidence = await report(saved, [ids.inline!, ids.catalog!, ids.inline!, ids["built-in"]!], {
    expectedModelId: saved.modelId, expectedRevision: saved.revision,
  });
  expect(evidence).toMatchObject({
    modelId: saved.modelId, revision: saved.revision,
    items: [
      { fixtureId: fixture.id, fixtureVersion: fixture.version, typeId: fixture.typeId,
        source: { kind: "inline_ies", field: "ies_file", authoredField: { key: "electrical.ies_file", owner: "instance" }, digest: digest(IES) }, problems: [],
        aiming: { rotationDeg: 37, tiltDeg: 18, tiltBasis: "instance" }, ratings: { normalLumens: 1200, lumenBasis: "ies_web" },
      },
      { fixtureId: ids.catalog, source: { kind: "catalog_ies", digest: digest(IES), catalogRecord: { id: catalog.id, version: catalog.version } } },
      { fixtureId: ids["built-in"], source: { kind: "named_builtin" } },
    ],
  });
  expect(JSON.stringify(evidence)).not.toContain("Synthetic evidence only");
  expect(JSON.stringify(evidence)).not.toContain("TILT=NONE");
});

it("discloses malformed, missing, and external-tilt evidence separately", async () => {
  const inferred = saved.elements[ids.bad!];
  if (inferred?.kind !== "part") throw new Error("Missing malformed specimen.");
  const fixtureWithoutSource = { ...inferred, values: {} };
  const oldType = saved.elements[inferred.typeId];
  if (oldType?.kind !== "part_type") throw new Error("Missing source type.");
  const noAuthoredType = { ...oldType, definition: { ...oldType.definition, typeValues: {} } };
  const missingSource = { ...saved, elements: { ...saved.elements, [inferred.id]: fixtureWithoutSource, [oldType.id]: noAuthoredType } };
  expect(await report(saved, [ids.bad!, ids["external-tilt"]!, "not-present"])).toMatchObject({ items: [
    { source: { kind: "inferred_builtin" }, problems: ["malformed_inline", "unresolved_profile_name"] },
    { source: { kind: "inline_ies" }, problems: ["external_tilt_unavailable"] },
    { fixtureId: "not-present", status: "fixture_unread_or_missing" },
  ] });
  expect(await report(missingSource, [ids.bad!])).toMatchObject({ items: [
    { source: { kind: "inferred_builtin" }, problems: ["no_authored_source"], aiming: { tiltDeg: 0, tiltBasis: "default" } },
  ] });
});

it("a native edit changes only the addressed source receipt; wrong copy, stale revision, incomplete reads and previews refuse", async () => {
  const changedIes = IES.replace("1200", "1500");
  const next = await apply(saved, defineScript({
    kind: "layout", reads: { ids: [ids.inline!], kinds: ["part_type", "service_catalog"] }, parameters: {},
    run(ctx) { electrical.setLuminaireIes(ctx, ids.inline!, { iesText: changedIes }); },
  }));
  expect(next.revision).not.toBe(saved.revision);
  expect(await report(next, [ids.inline!, ids.catalog!])).toMatchObject({ items: [
    { fixtureId: ids.inline, source: { digest: digest(changedIes) }, ratings: { normalLumens: 1500 }, aiming: { rotationDeg: 37, tiltDeg: 18 } },
    { fixtureId: ids.catalog, source: { digest: digest(IES) }, ratings: { normalLumens: 1200 } },
  ] });
  expect(await report(next, [ids.inline!], { expectedRevision: saved.revision })).toMatchObject({ refused: expect.stringMatching(/revision changed/) });
  expect(await report(next, [ids.inline!], { expectedModelId: "another-copy" })).toMatchObject({ refused: expect.stringMatching(/model copy/) });
  expect(await report(next, [ids.catalog!], {}, [])).toMatchObject({ refused: expect.stringMatching(/service_catalog/) });
  expect(await report(next, [ids.inline!], {}, undefined, true)).toMatchObject({ refused: expect.stringMatching(/before editing/) });
});

it("reports a changed catalog version and digest even when the referencing fixture did not change", async () => {
  const prior = Object.values(saved.elements).find((el) => el.kind === "service_catalog");
  if (!prior || prior.kind !== "service_catalog") throw new Error("Missing original catalog record.");
  const catalogIes = IES.replace("1200", "1800");
  const next = await apply(saved, defineScript({
    kind: "layout", reads: { kinds: ["service_catalog"] }, parameters: {},
    run(ctx) { ctx.edit({ type: "save_catalog_entry", entry: { type: "photometric_profile", name: "Synthetic web", iesText: catalogIes } }); },
  }));
  expect(next.elements[ids.catalog!]).toEqual(saved.elements[ids.catalog!]);
  const current = next.elements[prior.id];
  expect(current?.version).toBeGreaterThan(prior.version);
  expect(await report(next, [ids.catalog!, ids.inline!])).toMatchObject({ items: [
    { fixtureId: ids.catalog, source: { digest: digest(catalogIes), catalogRecord: { id: prior.id, version: current?.version } }, ratings: { normalLumens: 1800 } },
    { fixtureId: ids.inline, source: { digest: digest(IES) }, ratings: { normalLumens: 1200 } },
  ] });
});
