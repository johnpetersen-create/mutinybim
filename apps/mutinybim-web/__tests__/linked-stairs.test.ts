/**
 * @jest-environment node
 *
 * The stair on Showcase sheet G-924 the whole way (#1933): the IFC file is
 * imported, converted and indexed as the app does, then read by lint and by
 * the linked-stair-check script.
 */
// SPDX-License-Identifier: Apache-2.0
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { IMPORTED_STAIR, linkedStairSource, showcaseLinkedStairRows } from "@permitzip/bim-first-party/seed";
import { landImport, withUpgradePolicy } from "@permitzip/bim-kernel";
import { LintEngine, linkedIndexesFromSources, readLintConfig } from "@permitzip/bim-lint";
import { fragmentReader, hostedSurfaces } from "@permitzip/bim-mcp/linked-ifc";
import { runScript, sliceModel } from "@permitzip/bim-script";
import type { IfcReference } from "@permitzip/bim-script/model-files";
import { importIfc } from "../../../packages/bim-ifc/src";
import { hostModel } from "../../../packages/bim-ifc/__tests__/i9-fixtures";
import linkedStairCheck from "../../../packages/bim-script/examples/linked-stair-check";

installFirstPartyAddOns();
const SAID = `2 linked stair flights in stair.ifc not checked ("Stair:Concrete Pan:1" and 1 more). Code checks can't measure linked stairs. Check them by hand.`;
const LEVELS = [{ id: "L1", name: "Level 1", elevationMm: 0 }, { id: "L2", name: "Level 2", elevationMm: 3658 }];
const FILES = { "stair-1": "scripts/bim/stair.ifc", "stair-2": "scripts/bim/stair-short-landing.ifc" } as const;

let folder: string;
beforeAll(() => { folder = mkdtempSync(join(tmpdir(), "linked-stair-")); });
afterAll(() => rmSync(folder, { recursive: true, force: true }));

it.each([["stair-1", "1250"], ["stair-2", "600"]] as const)("the committed %s file is what its generator writes", (version, landing) => {
  const again = join(folder, `again-${landing}.ifc`);
  execFileSync(process.execPath, ["scripts/bim/write-stair-ifc.mjs", again, "--landing", landing]);
  expect(readFileSync(again, "utf8")).toBe(readFileSync(FILES[version], "utf8").replace(/\r\n/g, "\n"));
});

it.each([
  { imported: "stair-2", linked: "stair-2", stage: null, what: "too short to bring in stays linked, and is reported as not checked", ours: 0, said: [SAID] },
  { imported: "stair-1", linked: "stair-1", stage: 1, what: "brought in is checked, with no word about its linked copy", ours: 1, said: [] },
  // The link was updated after the import. Our copy still has the old landing, so its pass says nothing about the new one.
  { imported: "stair-1", linked: "stair-2", stage: 2, what: "brought in still passes, and its updated link is reported as not checked", ours: 1, said: [SAID] },
] as const)("a stair $what", async ({ imported, linked, stage, ours, said }) => {
  const host = hostModel(LEVELS);
  const plan = importIfc(readFileSync(FILES[imported], "utf8"), { model: host, referenceId: "showcase-stair", sourceKey: imported, sourceId: imported, label: "stair.ifc", disciplines: ["architecture"] });
  const { model, dropped } = withUpgradePolicy(() => true, () => landImport(host, plan.records));
  expect(dropped).toEqual([]);
  expect(Object.values(model.elements).filter((e) => String(e.kind) === "architecture.stair")).toEqual(ours ? [IMPORTED_STAIR] : []);

  const frag = join(folder, `${linked}.frag`);
  execFileSync(process.execPath, ["--import", "tsx", "packages/bim-devserver/src/linked-convert.ts", FILES[linked], frag]);
  const bytes = readFileSync(frag);
  // Read as the hosted app and the local dev server do.
  const ref = { id: "showcase-stair", label: "stair.ifc", disciplines: ["architecture"], currentVersionId: linked, adjustment: { x: 0, y: 0, z: 0, rotationDeg: 0 }, versions: (linked === "stair-1" ? ["stair-1"] : ["stair-1", "stair-2"]).map((id) => ({ id, fragBytes: bytes.length })) } as unknown as IfcReference;
  const read = fragmentReader({ open: async () => ({ body: new Response(Uint8Array.from(bytes)).body! }) });
  const { sources: linkedSources } = await hostedSurfaces(async () => [ref], read)("m", async () => true);
  // Sheet G-924 carries this index in whole millimetres. The stair has no shape of its own, so only its parts are listed.
  expect(linkedSources.map(({ revision: _revision, elements, ...source }) => ({
    ...source, elements: elements.map(({ trianglesMm: _faces, box, ...e }) => ({ ...e, box: box.map((v) => Math.round(v) + 0) })),
  }))).toEqual([linkedStairSource(linked)]);

  const engine = new LintEngine();
  engine.build(model, linkedIndexesFromSources(linkedSources));
  expect(engine.check({ config: readLintConfig({}) }).filter((f) => f.rule === "architecture.building_code_unverified" && f.linked).map((f) => f.message)).toEqual(said);

  const { report: rows } = await runScript(linkedStairCheck, { slice: sliceModel(model, linkedStairCheck.manifest.reads, [], [], {}, { linkedSources }), values: {}, scriptHash: "sha256:stairs" });
  const report = Object.fromEntries((rows ?? []).map((r) => [r.label, r.value]));
  expect(report["Our stairs"]).toMatchObject(ours ? { pass: expect.any(Number), fail: 0 } : { pass: 0, fail: 0, unverified: 0 });
  expect(report["Linked stairs not checked"]).toEqual(said.length ? [expect.objectContaining({ status: "unverified", message: SAID, globalIds: ["3000000000000000000006", "3000000000000000000007"] })] : expect.stringMatching(/^None in/));

  if (stage !== null) {
    expect(showcaseLinkedStairRows(model)[stage]).toMatchObject({ ours: expect.stringMatching(/^PASS: Stair landing 1/), linked: said.length ? `UNVERIFIED: ${SAID}` : expect.stringMatching(/^Nothing/) });
  }
}, 60000);

it.each([[250, 1, 0], [333, 1, 1], [340, 0, 2]])("with %i failing stairs the script lists %i linked models and says it left out %i", async (stairs, listed, left) => {
  const host = hostModel(LEVELS);
  const narrow = Array.from({ length: stairs }, (_, i) => ({ ...IMPORTED_STAIR, id: `narrow-${i}`, provenance: {}, widthMm: 500 }));
  const model = { ...host, elements: { ...host.elements, ...Object.fromEntries(narrow.map((stair) => [stair.id, stair])) } } as unknown as typeof host;
  const { report: rows } = await runScript(linkedStairCheck, { slice: sliceModel(model, linkedStairCheck.manifest.reads, [], [], {}, { linkedSources: Array.from({ length: listed + left }, (_, i) => ({ ...linkedStairSource("stair-1"), linkId: `link-${i}`, modelId: `link-${i}` })) }), values: {}, scriptHash: "sha256:stairs" });
  const report = Object.fromEntries((rows ?? []).map((r) => [r.label, r.value]));
  expect(report["Our stairs"]).toMatchObject({ pass: expect.any(Number), fail: stairs, unverified: stairs * 2 });
  expect(report["Linked stairs not checked"]).toEqual(Array.from({ length: listed }, () => expect.objectContaining({ status: "unverified", message: SAID })));
  expect(report["Linked models not listed"]).toEqual(left ? expect.stringMatching(new RegExp(`^${left} more`)) : undefined);
});

it("keeps the linked warning and counts the omitted models when the flight IDs exceed the report budget", async () => {
  const stair = linkedStairSource("stair-1");
  const elements = Array.from({ length: 20 }, (_, i) => ({ ...stair.elements[1]!, globalId: String(i).padStart(22, "0") }));
  const linkedSources = Array.from({ length: 32 }, (_, i) => ({ ...stair, modelId: `link-${i}`, linkId: `link-${i}`, elements }));
  const slice = sliceModel(hostModel(LEVELS), linkedStairCheck.manifest.reads, [], [], {}, { linkedSources });
  const { report: rows } = await runScript(linkedStairCheck, { slice, values: {}, scriptHash: "sha256:stairs" });
  const report = Object.fromEntries((rows ?? []).map((r) => [r.label, r.value]));
  const listed: unknown = report["Linked stairs not checked"];
  expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ modelId: "link-0", status: "unverified" })]));
  const count = Array.isArray(listed) ? listed.length : 0;
  expect(count).toBeLessThan(linkedSources.length);
  expect(report["Linked models not listed"]).toMatch(new RegExp(`^${linkedSources.length - count} more`));
  expect(report["Our stairs"]).toEqual({ pass: 0, fail: 0, unverified: 0 });
  expect(report.more).toBeUndefined();
});
