// SPDX-License-Identifier: Apache-2.0
/**
 * `electrical.utilityBoundary` (#2348): the service point as a native part and connector, both sides' stated scope,
 * the receiving equipment, outstanding inputs, and the estimate and the utility's charge kept apart. Read-only, on a
 * saved revision.
 */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { utilityAmountText } from "@permitzip/bim-pack-electrical";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, electrical, equipment, runScript, sliceModel, units, type UtilityBoundaryReport, type UtilityBoundarySpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const pin = (id: string, digest: string) => ({ underlayId: id, digest, locator: "Page 1, noted line" });
const sha256 = (c: string) => "sha256:" + c.repeat(64);
const letter = pin("letter-page", sha256("1"));
const estimate = pin("estimate-page", sha256("2"));
const charge = pin("charge-page", sha256("3"));
const XFMR = "builtin:transformer-75kva@1", PANEL = "builtin:panelboard-225@1";
const READS = ["service", "receiving", "feeder", "letter-page", "estimate-page", "charge-page", "gone-page"];

async function fixture() {
  let head: ModelState = { modelId: "utility-boundary-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true, partTypes: [XFMR, PANEL] }, parameters: {},
    run(ctx) {
      const L1 = building.level(ctx, { id: "L1", name: "Service level", elevation: units.m(1) });
      equipment.place(ctx, { id: "service", level: L1, type: XFMR, at: { x: units.m(2), y: units.m(0) }, mark: "T-1" });
      equipment.place(ctx, { id: "receiving", level: L1, type: PANEL, at: { x: units.m(5), y: units.m(0) }, mark: "L-1" });
      ctx.edit({ type: "create_service_link", linkId: "feeder", sourceId: "service", members: [{ elementId: "receiving" }] });
      for (const p of [letter, estimate, charge]) ctx.edit({ type: "place_underlay", underlayId: p.underlayId, levelId: L1,
        source: { format: "pdf", provider: "example.synthetic", ref: p.underlayId, name: p.underlayId, page: 1, sourceDigest: p.digest } });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "utility-setup" });
  if (out.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

function review(head: ModelState, spec: UtilityBoundarySpec, ids = READS, edit = false) {
  const script = defineScript({
    kind: "layout", reads: { ids, levels: true }, parameters: {},
    run(ctx) {
      if (edit) ctx.edit({ type: "set_parameters", id: "receiving", scope: "instance", values: { aic: 10000 } });
      ctx.report("Utility boundary", electrical.utilityBoundary(ctx, spec));
    },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "utility-boundary" });
}

async function reportOf(head: ModelState, spec: UtilityBoundarySpec): Promise<UtilityBoundaryReport> {
  const result = await review(head, spec);
  if (result.kind !== "edits") throw new Error(`Expected a read-only report, got ${result.kind}: ${JSON.stringify(result).slice(0, 300)}`);
  expect(result.steps).toBe(0);
  return result.report?.[0]?.value as UtilityBoundaryReport;
}

const FULL: UtilityBoundarySpec = {
  servicePoint: { identifier: "T-1 primary", endpoint: { partId: "service", connectorId: "primary" },
    utilitySide: "Primary cable to the T-1 primary terminals", customerSide: "T-1 and everything downstream", source: letter },
  receiving: { partId: "receiving", connectorId: "feeder" },
  feederId: "feeder",
  estimate: { reference: "Estimate 01", amount: { minor: 250000, currency: "USD" }, source: estimate },
  utilityCharge: { reference: "Charge notice 7", amount: { minor: 210000, currency: "EUR" }, issuedBy: "Example utility", source: charge },
  requiredInputs: [{ id: "scope", description: "Demarcation drawing", source: letter }],
};

describe("electrical.utilityBoundary", () => {
  it("keeps a planned panel's electrical facts without reporting placeholder coordinates", async () => {
    const head = await fixture();
    const saved = withUpgradePolicy(() => true, () => executeCommand(head, { type: "unplace_part", partId: "receiving" }));
    if (!saved.ok) throw new Error(saved.error.message);
    const planned = { ...saved.model, revision: (head.revision + 1) as Revision };
    const report = await reportOf(planned, FULL);
    expect(report.receiving).toMatchObject({ state: "read", levelId: null, at: null, voltage: { value: 208, unit: "V" } });
    expect(report.servicePoint.endpoint.at?.z.value).toBe(1000);
    expect(report.feeder?.state).toBe("ties_them");
    expect(report.state).toBe("unverified");
    expect(report.missing).toEqual(["The receiving equipment receiving is planned but not yet placed."]);
    const same = await reportOf(planned, { ...FULL, servicePoint: { ...FULL.servicePoint, endpoint: FULL.receiving }, feederId: undefined });
    expect(same.servicePoint.endpoint.at).toBeNull();
    expect(same.missing).toEqual(["The service point receiving is planned but not yet placed."]);
  });

  it("refuses unsupported money options on either side before an amount can look evidenced", async () => {
    const head = await fixture();
    const amount = { minor: 100, currency: "USD", major: 5000 };
    await expect(review(head, { ...FULL, estimate: { ...FULL.estimate!, amount } })).rejects.toThrow(/estimate amount.*major/);
    await expect(review(head, { ...FULL, utilityCharge: { ...FULL.utilityCharge!, amount } })).rejects.toThrow(/utilityCharge amount.*major/);
  });

  it("identifies missing pin fields before trying to read a page", async () => {
    const head = await fixture();
    const bad = { ...FULL, estimate: { ...FULL.estimate, source: undefined } } as unknown as UtilityBoundarySpec;
    await expect(review(head, bad)).rejects.toThrow(/estimate source.*locator/);
    const partial = { ...letter, locator: undefined };
    const incomplete = { ...FULL, servicePoint: { ...FULL.servicePoint, source: partial } } as unknown as UtilityBoundarySpec;
    await expect(review(head, incomplete)).rejects.toThrow(/servicePoint source.*locator/);
    const blank = await reportOf(head, { ...FULL, servicePoint: { ...FULL.servicePoint, source: { ...letter, locator: " " } } });
    expect(blank.servicePoint.source?.status).toBe("unverified");
  });

  it("prints every quoted minor unit with the currency's own precision", () => {
    expect(utilityAmountText({ minor: Number.MAX_SAFE_INTEGER, currency: "USD" })).toBe("90,071,992,547,409.91 USD");
    expect(utilityAmountText({ minor: 1250, currency: "JPY" })).toBe("1,250 JPY");
    expect(utilityAmountText({ minor: 3, currency: "KWD" })).toBe("0.003 KWD");
  });

  it("reads both endpoints and keeps the estimate and the utility's charge apart, in their own currencies", async () => {
    const head = await fixture(), before = JSON.stringify(head);
    const report = await reportOf(head, { ...FULL, expected: { modelId: head.modelId, revision: head.revision } });
    expect(report).toMatchObject({
      schema: "electrical-utility-boundary/1", purpose: "boundary_only", snapshot: { modelId: head.modelId, revision: head.revision },
      servicePoint: {
        identifier: "T-1 primary", utilitySide: "Primary cable to the T-1 primary terminals", source: { status: "pinned" },
        endpoint: { state: "read", mark: "T-1", levelId: "L1", voltage: { value: 480, unit: "V" }, at: { x: { value: 2000, unit: "mm" }, z: { value: 1000, unit: "mm" } } },
      },
      receiving: { state: "read", mark: "L-1", voltage: { value: 208, unit: "V" } },
      sameEquipment: false,
      feeder: { id: "feeder", state: "ties_them" },
      estimate: { reference: "Estimate 01", amount: { minor: 250000, currency: "USD" }, source: { status: "pinned" }, evidenced: true },
      utilityCharge: { reference: "Charge notice 7", amount: { minor: 210000, currency: "EUR" }, issuedBy: "Example utility", evidenced: true },
      requiredInputs: [{ id: "scope", status: "supplied" }],
      state: "ready_for_review", missing: [],
    });
    // Nothing adds, converts or compares the two amounts.
    expect(Object.keys(report)).not.toEqual(expect.arrayContaining(["total"]));
    expect(JSON.stringify(head)).toBe(before);
  });

  it("withholds a missing level reference without losing electrical facts", async () => {
    const head = await fixture();
    const { L1: _level, ...rest } = head.elements;
    const report = await reportOf({ ...head, elements: rest }, FULL);
    expect(report).toMatchObject({
      state: "unverified",
      servicePoint: { endpoint: { state: "read", levelId: null, at: null, voltage: { value: 480 } } },
      receiving: { state: "read", levelId: null, at: null, voltage: { value: 208 } },
    });
    expect(report.missing).toEqual([
      "The service point service is on a level that isn't in the model.",
      "The receiving equipment receiving is on a level that isn't in the model.",
    ]);
  });

  it("withholds both positions when the saved level is deleted", async () => {
    const head = await fixture();
    const level = head.elements.L1;
    if (level?.kind !== "level") throw new Error("Expected the service level");
    const removed = { ...level, deleted: true };
    const report = await reportOf({ ...head, elements: { ...head.elements, L1: removed } }, FULL);
    expect(report).toMatchObject({
      state: "unverified",
      servicePoint: { endpoint: { state: "read", at: null } },
      receiving: { state: "read", at: null },
    });
    expect(report.missing).toEqual([
      "The service point service is on a level that isn't in the model.",
      "The receiving equipment receiving is on a level that isn't in the model.",
    ]);
  });

  it("uses an unstored built-in type but never revives a deleted model definition", async () => {
    const head = await fixture();
    const { [XFMR]: type, ...rest } = head.elements;
    if (type?.kind !== "part_type") throw new Error("Expected the saved transformer type");
    const builtin = await reportOf({ ...head, elements: rest }, FULL);
    expect(builtin).toMatchObject({ state: "ready_for_review", servicePoint: { endpoint: { state: "read", voltage: { value: 480 } } } });
    const removed = { ...type, deleted: true };
    const deleted = await reportOf({ ...head, elements: { ...rest, [XFMR]: removed } }, FULL);
    expect(deleted).toMatchObject({
      state: "unverified", servicePoint: { endpoint: { state: "not_in_model", at: null } },
      missing: ["The service point service has no available part type."],
    });
  });

  it("lists a stale charge, a wrong connector, a feeder to other ends and outstanding inputs, without filling them in", async () => {
    const head = await fixture();
    const report = await reportOf(head, {
      ...FULL,
      receiving: { partId: "receiving", connectorId: "load" },
      utilityCharge: { ...FULL.utilityCharge!, source: pin("charge-page", sha256("9")) },
      estimate: { ...FULL.estimate!, amount: { minor: 12.5, currency: "usd" } },
      requiredInputs: [{ id: "route", description: "Utility route" }, { id: "gone", description: "Old page", source: pin("gone-page", sha256("4")) }],
    });
    expect(report).toMatchObject({
      state: "unverified", receiving: { state: "not_electrical" }, feeder: { state: "different_ends" },
      estimate: { amount: null, evidenced: false, source: { status: "pinned" } },
      utilityCharge: { amount: { minor: 210000, currency: "EUR" }, evidenced: false, source: { status: "stale" } },
      requiredInputs: [{ id: "route", status: "outstanding", source: null }, { id: "gone", status: "outstanding", source: { status: "missing" } }],
    });
    expect(report.missing).toEqual([
      "The receiving equipment receiving has no electrical connector load.",
      "Feeder feeder doesn't run from service to receiving connector load.",
      "The estimate isn't a whole number of minor units in a currency code.",
      "The utility's charge's page is stale, so its amount isn't evidenced.",
      "Outstanding inputs: route, gone.",
    ]);
  });

  it("accepts a service point on the receiving equipment's own connector, and says what is not supplied", async () => {
    const head = await fixture();
    const report = await reportOf(head, {
      servicePoint: { identifier: "L-1 line terminals", endpoint: { partId: "receiving", connectorId: "feeder" },
        utilitySide: "Service conductors", customerSide: "L-1 onward" },
      receiving: { partId: "receiving", connectorId: "feeder" },
    });
    expect(report).toMatchObject({ sameEquipment: true, feeder: null, estimate: null, utilityCharge: null, servicePoint: { source: null }, state: "unverified" });
    expect(report.missing).toEqual([
      "No page names the service point.",
      "No project estimate was supplied.",
      "No charge issued by the utility was supplied. An estimate is not that charge.",
    ]);
    const apart = await reportOf(head, { ...FULL, feederId: undefined });
    expect(apart.missing).toEqual(["No modeled feeder was named from service to the receiving equipment receiving."]);
  });

  it("refuses an edited model, another revision, a malformed spec and reads that leave a page out", async () => {
    const head = await fixture();
    await expect(review(head, FULL, READS, true)).rejects.toThrow(/saved model without proposing edits/);
    await expect(review(head, { ...FULL, expected: { modelId: head.modelId, revision: 0 } })).rejects.toThrow(/revision changed/);
    await expect(review(head, { ...FULL, servicePoint: { ...FULL.servicePoint, customerSide: " " } })).rejects.toThrow(/customer side/);
    await expect(review(head, { ...FULL, requiredInputs: [{ id: "a", description: "x" }, { id: "a", description: "y" }] })).rejects.toThrow(/listed twice/);
    await expect(review(head, { ...FULL, total: 1 } as UtilityBoundarySpec)).rejects.toThrow(/total/);
    await expect(review(head, FULL, READS.filter((id) => id !== "charge-page"))).rejects.toThrow(/Include "charge-page" in reads.ids/);
  });
});
