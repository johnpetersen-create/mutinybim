/**
 * @jest-environment node
 *
 * #2146: `ifc.checkIds` checks the IFC file an export of the whole model writes against a buildingSMART IDS 1.0
 * document, with the reader the offline command uses (#408, #2678). It follows the script's own edits, names each
 * failing element by its GlobalId and model element, refuses a partial read, and never passes an IDS it can't read.
 *
 * Showcase G-944's table is recorded from this read. When the answer changes, record again:
 * RECORD_IDS_CHECKS=1 npx jest packages/bim-script/__tests__/ifc-check-ids.test.ts
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import "@permitzip/bim-ifc";
import { checkIfcIds } from "@permitzip/bim-ifc/ids-check";
import { DEFAULT_SETTINGS, executeCommand, projectModelForAudience, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, ifc, runScript, sliceModel, units, type IfcIdsCheckRead, type ScriptContext } from "../src";
import { IDS_CHECK_SHOWCASE_SHEET, IDS_CHECK_SHOWCASE_TABLE, SHOWCASE_IDS_CHECKS, showcaseIdsCheckRows, type IdsCheckRow } from "../../bim-first-party/src/seed/showcase-ids-check";
import example from "../examples/ifc-check-ids";
import { RECORDED_IDS_CHECKS } from "../../bim-first-party/src/seed/showcase-ids-check.recorded";

installFirstPartyAddOns();
const { mm } = units;
const RECORDING = join(__dirname, "../../bim-first-party/src/seed/showcase-ids-check.recorded.ts");
const empty = (): ModelState => ({ modelId: "ifc-check-ids", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS });

async function run(model: ModelState, body: (ctx: ScriptContext) => void, slice?: { complete?: boolean; areaOnly?: boolean }) {
  // A read-only script must say something, so each run reports once.
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) { body(ctx); ctx.report("read", "done"); ctx.label("Check the IFC export against an IDS"); } });
  const full = sliceModel(model, script.manifest.reads, [], SERVER_FEATURES, {}, slice?.areaOnly ? { areaOnly: true } : undefined);
  const given = slice?.complete === false ? (Object.fromEntries(Object.entries(full).filter(([key]) => key !== "complete")) as typeof full) : full;
  return runScript(script, { slice: given, values: {}, scriptHash: "sha256:ifc-check-ids" });
}

const [opensToward, , inStorey, , classified, patternName, unsupportedFacet] = SHOWCASE_IDS_CHECKS.map((c) => c.ids) as [string, string, string, string, string, string, string];
const named = (name: string) => opensToward
  .replace(/<requirements>.*<\/requirements>/s, `<requirements><attribute><name><simpleValue>Name</simpleValue></name><value><simpleValue>${name}</simpleValue></value></attribute></requirements>`);

it("checks the doors the script just drew, names the failing one by element, and passes only when every door does", async () => {
  const reads: Record<string, IfcIdsCheckRead> = {};
  const doors: string[] = [];
  await run(empty(), (ctx) => {
    reads.before = ifc.checkIds(ctx, named("D-1"));
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const wall = building.wall(ctx, { level, from: { x: mm(0), y: mm(0) }, to: { x: mm(6000), y: mm(0) }, thickness: mm(150), height: mm(2700) });
    doors.push(building.door(ctx, { wall, along: mm(1500), width: mm(914), height: mm(2134), mark: "D-1" }));
    doors.push(building.door(ctx, { wall, along: mm(4500), width: mm(914), height: mm(2134), mark: "D-2" }));
    reads.named = ifc.checkIds(ctx, named("D-1"));
    // Same model as the check before, so the file written for it is read again.
    reads.opens = ifc.checkIds(ctx, opensToward, { against: "export" });
    reads.inStorey = ifc.checkIds(ctx, inStorey);
    reads.classified = ifc.checkIds(ctx, classified);
    reads.pattern = ifc.checkIds(ctx, patternName);
    reads.enumDoors = ifc.checkIds(ctx, opensToward.replace(
      /<requirements>.*<\/requirements>/s,
      '<requirements><attribute><name><simpleValue>Name</simpleValue></name><value><xs:restriction xmlns:xs="http://www.w3.org/2001/XMLSchema" base="xs:string"><xs:enumeration value="D-1"/><xs:enumeration value="D-2"/><xs:minLength value="3"/></xs:restriction></value></attribute></requirements>',
    ));
    reads.rangeOk = ifc.checkIds(ctx, patternName.replace('minOccurs="1" maxOccurs="unbounded"', 'minOccurs="2" maxOccurs="3"'));
    reads.tooMany = ifc.checkIds(ctx, patternName.replace('minOccurs="1" maxOccurs="unbounded"', 'minOccurs="1" maxOccurs="1"'));
    // An edit makes a new model, so a new file with the third door.
    doors.push(building.door(ctx, { wall, along: mm(3000), width: mm(914), height: mm(2134), mark: "D-3" }));
    reads.third = ifc.checkIds(ctx, opensToward);
  });
  // No door yet: the IDS needs at least one, so it fails, and says so.
  expect(reads.before).toMatchObject({ status: "fail", against: "export", ifcSchema: "IFC4X3_ADD2", specs: [{ applicable: 0, passed: 0, failedCount: 0 }] });
  expect(reads.before?.reason).toMatch(/at least one/);
  expect(reads.named).toMatchObject({
    status: "fail", reason: null,
    specs: [{ name: "Every door records which way it opens", status: "fail", applicable: 2, passed: 1, failedCount: 1, rule: { facet: "attribute", expected: "D-1" } }],
  });
  const failure = reads.named?.specs[0]?.failed[0];
  expect(failure).toMatchObject({ elementId: doors[1], reason: "different-name" });
  expect(failure?.globalId).toMatch(/^[0-9A-Za-z_$]{22}$/);
  expect(reads.opens).toMatchObject({ status: "pass", specs: [{ status: "pass", applicable: 2, passed: 2, failedCount: 0, failed: [] }] });
  expect(reads.inStorey).toMatchObject({ status: "pass", specs: [{ status: "pass", applicable: 2, passed: 2, failedCount: 0 }] });
  expect(reads.classified).toMatchObject({ status: "fail", specs: [{ status: "fail", applicable: 2, passed: 0, failedCount: 2, failed: [{ reason: "missing-classification" }, { reason: "missing-classification" }] }] });
  expect(reads.pattern).toMatchObject({ status: "pass", specs: [{ status: "pass", applicable: 2, passed: 2, failedCount: 0 }] });
  expect(reads.enumDoors).toMatchObject({ status: "pass", specs: [{ status: "pass", applicable: 2, passed: 2, failedCount: 0 }] });
  expect(reads.rangeOk).toMatchObject({ status: "pass", specs: [{ status: "pass", applicable: 2, passed: 2, failedCount: 0 }] });
  expect(reads.tooMany).toMatchObject({ status: "fail", reason: expect.stringMatching(/at most 1/), specs: [{ status: "fail", applicable: 2, passed: 2, failedCount: 0 }] });
  expect(reads.third).toMatchObject({ status: "pass", specs: [{ applicable: 3, passed: 3 }] });
});

it("adds sample doors on an empty model then checks the existing doors without making another edit", async () => {
  let model = empty();
  const preview = () => runScript(example, {
    slice: sliceModel(model, example.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:ifc-check-ids",
  });
  const sample = await preview();
  if (sample.kind !== "edits") throw new Error(sample.kind);
  expect(sample.report?.map((entry) => entry.label)).toEqual(["New work", "In storey", "Named D-1", "Classified", "Name pattern", "Unsupported facet"]);
  for (const command of sample.batches.flatMap((batch) => batch.commands)) {
    const result = withUpgradePolicy(() => true, () => executeCommand(model, command));
    if (!result.ok) throw new Error(result.error.message);
    model = result.model;
  }
  const read = await preview();
  expect(read).toMatchObject({ kind: "edits", batches: [], report: [
    { label: "Opens toward +Y", value: { status: "pass", doors: 2 } },
    { label: "Existing work", value: { status: "fail", doors: 2 } },
    { label: "In storey", value: { status: "pass", doors: 2 } },
    { label: "Has material", value: { doors: 2 } },
    { label: "Classified", value: { status: "fail", doors: 2 } },
    { label: "Name pattern", value: { status: "pass", doors: 2 } },
    { label: "Unsupported facet", value: { status: "not_checked" } },
  ] });
});

it("never passes an IDS it can't read, and says why", async () => {
  const reads: IfcIdsCheckRead[] = [];
  await run(empty(), (ctx) => {
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const wall = building.wall(ctx, { level, from: { x: mm(0), y: mm(0) }, to: { x: mm(4000), y: mm(0) }, thickness: mm(150), height: mm(2700) });
    building.door(ctx, { wall, along: mm(2000), width: mm(914), height: mm(2134), mark: "D-1" });
    reads.push(ifc.checkIds(ctx, unsupportedFacet), ifc.checkIds(ctx, "<ids>not IDS</ids"), ifc.checkIds(ctx, opensToward.replace("IFCLABEL", "IFCREAL")));
  });
  expect(reads.map((r) => r.status)).toEqual(["not_checked", "not_checked", "not_checked"]);
  expect(reads.every((r) => r.specs.length === 0)).toBe(true);
  expect(reads[0]?.reason).toMatch(/fractionDigits.*unsupported-ids/);
  expect(reads[1]?.reason).toMatch(/unreadable-ids|unsupported-ids/);
  expect(reads[2]?.reason).toMatch(/data types/);
});

it("refuses a read that doesn't bring the whole model, an empty IDS and another target", async () => {
  await expect(run(empty(), (ctx) => { ifc.checkIds(ctx, opensToward); }, { complete: false })).rejects.toThrow(/reads: \{ all: true \}/);
  await expect(run(empty(), (ctx) => { ifc.checkIds(ctx, opensToward); }, { areaOnly: true })).rejects.toThrow(/without a level or zone/);
  await expect(run(empty(), (ctx) => { ifc.checkIds(ctx, " "); })).rejects.toThrow(/XML text/);
  await expect(run(empty(), (ctx) => { ifc.checkIds(ctx, opensToward, { against: "model" as "export" }); })).rejects.toThrow(/export only/);
});

it("keeps the 16 MiB limit for a handed-over file unless the caller allows more", () => {
  const big = `ISO-10303-21;${" ".repeat(16 * 1024 * 1024)}END-ISO-10303-21;`;
  expect(checkIfcIds(big, opensToward)).toMatchObject({ status: "not-checked", code: "input-limit" });
  expect(checkIfcIds(big, opensToward, { maxIfcBytes: 64 * 1024 * 1024 })).toMatchObject({ status: "not-checked", code: "unreadable-ifc" });
});

test("G-944 shows what ifc.checkIds reads on the Showcase, and the read agrees with the export's own file", async () => {
  const model = createShowcaseDemoModel("showcase-demo");
  expect(model.elements[IDS_CHECK_SHOWCASE_SHEET]?.kind).toBe("sheet");
  const reads: IfcIdsCheckRead[] = [];
  await run(model, (ctx) => { for (const c of SHOWCASE_IDS_CHECKS) reads.push(ifc.checkIds(ctx, c.ids)); });

  // The same IDS on the file the host's export writes gives the same counts.
  const file = exportTo("ifc", { model: projectModelForAudience(model), project: { id: model.modelId, name: model.modelId }, timeStamp: "1970-01-01T00:00:00.000Z", scope: { kind: "model" } });
  SHOWCASE_IDS_CHECKS.forEach((c, i) => {
    const direct = checkIfcIds(file.bytes, c.ids, { maxIfcBytes: 256 * 1024 * 1024 });
    const spec = reads[i]?.specs[0];
    if (direct.status === "not-checked") expect(reads[i]?.status).toBe("not_checked");
    else expect({ status: spec?.status, applicable: spec?.applicable, failed: spec?.failedCount }).toEqual({ status: direct.status, applicable: direct.checked, failed: direct.failed });
  });
  // Includes passes (property + partOf), fails (property + classification + xs:pattern), and a fail-closed not_checked (xs:fractionDigits).
  expect(reads[0]?.status).toBe("pass");
  expect(reads[1]?.status).toBe("fail");
  expect(reads[2]?.status).toBe("pass");
  expect(reads[5]?.status).toBe("fail");
  expect(reads[6]?.status).toBe("not_checked");
  expect(reads[1]?.specs[0]?.failed.every((f) => f.elementId !== null && model.elements[f.elementId]?.kind === "opening")).toBe(true);

  const rows: IdsCheckRow[] = SHOWCASE_IDS_CHECKS.map((c, i) => {
    const r = reads[i] as IfcIdsCheckRead;
    const spec = r.specs[0];
    const marks = spec?.failed.map((f) => (f.elementId ? (model.elements[f.elementId] as { mark?: string } | undefined)?.mark ?? f.elementId : f.globalId)) ?? [];
    const sample = marks.length <= 4 ? marks.join(", ") : `${marks.slice(0, 2).join(", ")} +${marks.length - 2}`;
    return {
      ids: c.name,
      requirement: c.requirement,
      status: r.status === "not_checked" ? "NOT CHECKED" : r.status.toUpperCase(),
      doors: spec ? `${spec.passed} of ${spec.applicable}` : "—",
      result: r.status === "not_checked" ? "Unsupported XSD fractionDigits facet (unsupported-ids)."
        : spec && spec.failedCount > 0 ? `${spec.failedCount} without it: ${[...new Set(spec.failed.map((f) => f.reason))].join(", ")} (${sample})` : "Every door has it.",
    };
  });
  if (process.env.RECORD_IDS_CHECKS === "1") {
    const body = JSON.stringify({ modelId: model.modelId, revision: model.revision, schema: reads[0]?.ifcSchema ?? "", rows }, null, 2);
    writeFileSync(RECORDING, [
      "// SPDX-License-Identifier: Apache-2.0",
      "// Recorded from ifc.checkIds on the Showcase by packages/bim-script/__tests__/ifc-check-ids.test.ts. Don't edit it by hand.",
      'import type { IdsCheckRow } from "./showcase-ids-check";',
      "",
      `export const RECORDED_IDS_CHECKS: { readonly modelId: string; readonly revision: number; readonly schema: string; readonly rows: readonly IdsCheckRow[] } = ${body};`,
      "",
    ].join("\n"));
  }
  expect(RECORDED_IDS_CHECKS.rows).toEqual(rows);
  expect(RECORDED_IDS_CHECKS.schema).toBe(reads[0]?.ifcSchema);
  // The revision is where the recording was made; any Showcase edit moves it, so it isn't compared.
  expect(RECORDED_IDS_CHECKS.revision).toBeGreaterThan(0);
  const view = model.elements[IDS_CHECK_SHOWCASE_TABLE] as { props?: { scheduleV2?: { source?: { rows?: unknown } } } } | undefined;
  expect(view?.props?.scheduleV2?.source?.rows).toEqual(showcaseIdsCheckRows());
}, 600_000);
