// SPDX-License-Identifier: Apache-2.0
/**
 * `electrical.loadBasis` (#2348): one row per consumer, keeping what the part says in the model, what a pinned
 * source declares and what is missing apart. Read-only, on a saved revision.
 */
import { builtinPartType, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, electrical, runScript, sliceModel, units, type LoadBasisReport, type LoadBasisSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const pin = (id: string, value: string) => ({ underlayId: id, digest: "sha256:" + value.repeat(64), locator: "Consumer schedule, row 1" });
const schedule = pin("schedule-page", "1");
const RECEPTACLE = builtinPartType("builtin:duplex-receptacle@1") ?? (() => { throw new Error("Missing builtin receptacle"); })();
const READS = ["rec-1", "rec-2", "schedule-page", "gone-page", "rec-gone"];
const PUMP = {
  connectedW: units.of("power_real", 2, "kW"), connectedVa: units.of("power_apparent", 2.5, "kVA"), frequency: units.of("frequency", 60, "Hz"),
  coincidence: units.of("ratio", 0.8, "1"), inrush: units.of("current", 18, "A"), phase: "three_phase" as const,
};

async function fixture() {
  let head: ModelState = { modelId: "load-basis-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.m(0) });
      ctx.edit({ type: "place_part", partId: "rec-1", typeId: RECEPTACLE.id, partType: RECEPTACLE.definition, levelId: L1, position: { x: 0, y: 0 } });
      ctx.edit({ type: "place_part", partId: "rec-2", typeId: RECEPTACLE.id, levelId: L1, position: { x: 2000, y: 0 }, values: { load: 360 } });
      ctx.edit({ type: "place_underlay", underlayId: schedule.underlayId, levelId: L1,
        source: { format: "pdf", provider: "example.synthetic", ref: schedule.underlayId, name: schedule.underlayId, page: 1, sourceDigest: schedule.digest } });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "load-basis-setup" });
  if (out.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

function review(head: ModelState, spec: LoadBasisSpec, ids = READS) {
  const script = defineScript({
    kind: "layout", reads: { ids, levels: true }, parameters: {},
    run(ctx) { ctx.report("Load basis", electrical.loadBasis(ctx, spec)); },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "load-basis" });
}

async function reportOf(head: ModelState, spec: LoadBasisSpec): Promise<LoadBasisReport> {
  const result = await review(head, spec);
  if (result.kind !== "edits") throw new Error(`Expected a read-only report, got ${result.kind}: ${JSON.stringify(result).slice(0, 300)}`);
  expect(result.steps).toBe(0);
  return result.report?.[0]?.value as LoadBasisReport;
}

describe("electrical.loadBasis", () => {
  it("reads a receptacle's connector and never fills what the model doesn't say", async () => {
    const head = await fixture();
    const report = await reportOf(head, { consumers: [{ id: "R-1", label: "Receptacle", native: { partId: "rec-1", connectorId: "power" } }] });
    const [row] = report.rows;
    expect(row).toMatchObject({
      id: "R-1", state: "unverified", source: null,
      native: { partId: "rec-1", connectorId: "power", state: "read", voltage: { kind: "voltage", value: 120, unit: "V" }, poles: 1 },
      modeled: { connectedVa: { kind: "power_apparent", value: 180, unit: "VA" } },
      counted: { connectedVa: { value: 180 } },
    });
    expect(row?.modeled).not.toHaveProperty("connectedW");
    expect(row?.missing).toEqual(["Not supplied: real power (W), frequency (Hz), coincidence, inrush (A), phase."]);
    expect(report.connectedSubtotals).toEqual({ real: null, realRows: 0, apparent: { kind: "power_apparent", unit: "VA", value: 180 }, apparentRows: 1, includedRows: 1 });
    expect(report.snapshot).toEqual({ modelId: head.modelId, revision: head.revision });
  });

  it("counts a pinned declaration, in its reporting units, and says how many rows fed each subtotal", async () => {
    const head = await fixture();
    const report = await reportOf(head, { consumers: [
      { id: "P-1", label: "Pump", declared: { source: schedule, facts: PUMP } },
      { id: "R-2", label: "Receptacle", native: { partId: "rec-2", connectorId: "power" } },
      { id: "F-1", label: "Future line", exclusion: "Later phase" },
    ] });
    expect(report.rows.map((r) => [r.id, r.state])).toEqual([["P-1", "ready_for_review"], ["R-2", "unverified"], ["F-1", "excluded"]]);
    expect(report.rows[0]).toMatchObject({
      source: { status: "pinned" }, missing: [],
      counted: { connectedW: { value: 2000, unit: "W" }, connectedVa: { value: 2500, unit: "VA" } },
      declared: { coincidence: { kind: "ratio", value: 0.8, unit: "1" }, inrush: { value: 18, unit: "A" }, frequency: { value: 60, unit: "Hz" }, phase: "three_phase" },
    });
    expect(report.rows[2]).toMatchObject({ excluded: "Later phase", counted: {}, missing: [] });
    expect(report.connectedSubtotals).toEqual({
      real: { kind: "power_real", unit: "W", value: 2000 }, realRows: 1,
      apparent: { kind: "power_apparent", unit: "VA", value: 2860 }, apparentRows: 2, includedRows: 2,
    });
  });

  it("doesn't count a stale, missing or unverified pin, and accepts sha384 and sha512 pins", async () => {
    const head = await fixture();
    const page = head.elements[schedule.underlayId];
    if (page?.kind !== "drawing_underlay") throw new Error("Missing schedule page");
    const status = async (digest: string, savedDigest = digest, underlayId = schedule.underlayId) => {
      const saved = { ...head, elements: { ...head.elements, [page.id]: { ...page, source: { ...page.source, sourceDigest: savedDigest } } } };
      const report = await reportOf(saved, { consumers: [{ id: "P-1", label: "Pump", declared: { source: { ...schedule, underlayId, digest }, facts: PUMP } }] });
      return [report.rows[0]?.source?.status, report.connectedSubtotals.realRows];
    };
    expect(await status("sha384:" + "c".repeat(96))).toEqual(["pinned", 1]);
    expect(await status("sha512:" + "c".repeat(128))).toEqual(["pinned", 1]);
    expect(await status(schedule.digest, "sha256:" + "9".repeat(64))).toEqual(["stale", 0]);
    expect(await status(schedule.digest, schedule.digest, "gone-page")).toEqual(["missing", 0]);
    expect(await status("sha1:" + "c".repeat(40), "sha256:" + "1".repeat(64))).toEqual(["unverified", 0]);
    expect(await status("md5:" + "c".repeat(32), "sha256:" + "1".repeat(64))).toEqual(["unverified", 0]);
  });

  it("lists a disagreement between the source and the model instead of picking one", async () => {
    const head = await fixture();
    const report = await reportOf(head, { consumers: [{
      id: "R-1", label: "Receptacle", native: { partId: "rec-1", connectorId: "power" },
      declared: { source: schedule, facts: { ...PUMP, connectedVa: units.of("power_apparent", 200, "VA"), phase: "single_phase" } },
    }] });
    expect(report.rows[0]?.counted).toEqual({ connectedW: { kind: "power_real", value: 2000, unit: "W" } });
    expect(report.rows[0]?.missing).toEqual([
      "The declared and modeled apparent power (VA) disagree (200 and 180).",
      "Not supplied: apparent power (VA).",
    ]);
    expect(report.connectedSubtotals.apparentRows).toBe(0);
  });

  it("says when the part isn't there or has no such electrical connector", async () => {
    const head = await fixture();
    const report = await reportOf(head, { consumers: [
      { id: "X", label: "Gone", native: { partId: "rec-gone", connectorId: "power" } },
      { id: "Y", label: "Wrong connector", native: { partId: "rec-1", connectorId: "supply" } },
      { id: "Z", label: "Nothing given" },
    ] });
    expect(report.rows.map((r) => [r.native?.state ?? null, r.missing[0]])).toEqual([
      ["not_in_model", "rec-gone isn't in the model."],
      ["not_electrical", "rec-1 has no electrical connector supply."],
      [null, "No part or declared source was given."],
    ]);
    expect(report.connectedSubtotals).toMatchObject({ real: null, apparent: null, includedRows: 3 });
  });

  it("refuses edits in the same script, a changed revision, a part outside the reads and malformed rows", async () => {
    const head = await fixture();
    const consumer = { id: "R-1", label: "Receptacle", native: { partId: "rec-1", connectorId: "power" } };
    await expect(review(head, { expected: { modelId: head.modelId, revision: 0 }, consumers: [consumer] })).rejects.toThrow(/revision changed/);
    await expect(review(head, { consumers: [consumer] }, ["schedule-page"])).rejects.toThrow(/rec-1.*reads.ids/);
    await expect(review(head, { consumers: [consumer, consumer] })).rejects.toThrow(/listed twice/);
    await expect(review(head, { consumers: [consumer, { ...consumer, id: "R-2" }] })).rejects.toThrow(/named by two consumers/);
    await expect(review(head, { consumers: [{ ...consumer, exclusion: " " }] })).rejects.toThrow(/reason/);
    await expect(review(head, { consumers: [] })).rejects.toThrow(/one to 50/);
    await expect(review(head, { consumers: [{ ...consumer, nativ: {} } as never] })).rejects.toThrow(/nativ/);
    await expect(review(head, { consumers: [{ id: "P", label: "Pump", declared: { source: schedule, facts: { ...PUMP, phase: "two_phase" as never } } }] }))
      .rejects.toThrow(/single_phase, three_phase or dc/);
    const edited = defineScript({
      kind: "layout", reads: { ids: READS, levels: true }, parameters: {},
      run(ctx) {
        ctx.edit({ type: "set_parameters", id: "rec-1", scope: "instance", values: { load: 200 } });
        electrical.loadBasis(ctx, { consumers: [consumer] });
      },
    });
    await expect(runScript(edited, { slice: sliceModel(head, edited.manifest.reads, [], FEATURES), values: {}, scriptHash: "load-basis-edit" }))
      .rejects.toThrow(/saved model without proposing edits/);
  });
});

const consumer = { id: "R-1", label: "Receptacle", native: { partId: "rec-1", connectorId: "power" } };
function withPorts(head: ModelState, connectors: typeof RECEPTACLE.definition.connectors, load?: number): ModelState {
  const part = head.elements["rec-1"], type = head.elements[RECEPTACLE.id];
  if (part?.kind !== "part" || type?.kind !== "part_type") throw new Error("Missing fixture type");
  return { ...head, elements: { ...head.elements, [part.id]: { ...part, values: load === undefined ? {} : { load_va: load } },
    [type.id]: { ...type, definition: { ...type.definition, connectors, instanceParams: [
      ...type.definition.instanceParams, { name: "load_va", label: "Apparent power", kind: "number", unit: "VA" },
      { name: "airflow", label: "Air flow", kind: "number" },
    ] } },
  } };
}

it("distinguishes missing optional load from explicit zero", async () => {
  const head = await fixture();
  const port = { ...RECEPTACLE.definition.connectors[0]!, flow: { param: "load_va" } };
  const missing = await reportOf(withPorts(head, [port]), { consumers: [consumer] });
  expect(missing.connectedSubtotals).toMatchObject({ apparentRows: 0, apparent: null });
  expect(missing.rows[0]?.missing.join(" ")).toContain("apparent power");
  const zero = await reportOf(withPorts(head, [port], 0), { consumers: [consumer] });
  expect(zero.connectedSubtotals).toMatchObject({ apparentRows: 1, apparent: { value: 0 } });
});

it("resolves just the named electrical connector on a mixed-service part", async () => {
  const head = await fixture();
  const port = { ...RECEPTACLE.definition.connectors[0]!, flow: 425 };
  const other = { ...port, id: "duct", domain: "duct" as const, flow: { formula: "airflow" } };
  const result = await reportOf(withPorts(head, [other, port]), { consumers: [consumer] });
  expect(result.connectedSubtotals.apparent?.value).toBe(425);
});

it("isolates an unset connector formula without losing the other consumers", async () => {
  const head = await fixture();
  const port = { ...RECEPTACLE.definition.connectors[0]!, flow: { formula: "load_va" } };
  const report = await reportOf(withPorts(head, [port]), { consumers: [
    consumer,
    { id: "P-1", label: "Pump", declared: { source: schedule, facts: PUMP } },
  ] });
  expect(report.rows[0]).toMatchObject({ state: "unverified", native: { state: "formula_error" }, counted: {} });
  expect(report.rows[0]?.missing.join(" ")).toMatch(/formula/);
  expect(report.rows[1]?.state).toBe("ready_for_review");
  expect(report.connectedSubtotals).toMatchObject({ includedRows: 2, apparentRows: 1, apparent: { value: 2500 } });
});

it("does not present physically inconsistent declarations as ready for review", async () => {
  const head = await fixture();
  for (const facts of [
    { ...PUMP, connectedW: units.of("power_real", 3, "kW") },
    { ...PUMP, frequency: units.of("frequency", 0, "Hz") },
    { ...PUMP, phase: "dc" as const },
    { ...PUMP, connectedW: { kind: "power_real" as const, value: 2, unit: "kW" } },
  ]) {
    const result = await reportOf(head, { consumers: [{ id: "P", label: "Pump", declared: {source: schedule, facts} }] });
    expect(result.rows[0]?.state).toBe("unverified");
    expect(result.rows[0]?.missing.length).toBeGreaterThan(0);
    if ("unit" in facts.connectedW) expect(result.connectedSubtotals.real).toBeNull();
  }
});

it("refuses a nonfinite subtotal instead of serializing it as null", async () => {
  const head = await fixture();
  const facts = { connectedW: units.of("power_real", Number.MAX_VALUE, "W") };
  await expect(review(head, {consumers: ["P1","P2"].map(id => ({ id, label: id, declared: {source: schedule, facts} }))})).rejects.toThrow(/subtotal/i);
});

it("keeps a planned one-line load without presenting it as installed", async () => {
  const head = await fixture();
  const part = head.elements["rec-1"];
  if (part?.kind !== "part") throw new Error("Expected a receptacle");
  const plan = { ...head, elements: { ...head.elements, "rec-1": { ...part, planned: { note: "Future branch" } } } };
  const result = await reportOf(plan, { consumers: [consumer] });
  expect(result.connectedSubtotals.apparent?.value).toBe(180);
  expect(result.rows[0]?.missing.join(" ")).toContain("planned");
});
