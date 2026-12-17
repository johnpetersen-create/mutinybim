import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, electrical, equipment, runScript, sliceModel, units, type PowerScenarioSpec, type PowerVariantComparisonSpec } from "@permitzip/bim-script";

const FEATURES = serverProtocol().features;
const source = { underlayId: "power-sheet", digest: "sha256:" + "1".repeat(64), locator: "Page 1, operating-mode table" };
const stale = { ...source, digest: "sha256:" + "2".repeat(64) };
const receptacle = "builtin:duplex-receptacle@1";
const at = (x: number, y: number) => ({ x: units.m(x), y: units.m(y) });
const kWh = (value: number) => units.of("energy", value, "kWh");
const kW = (value: number) => units.of("power_real", value, "kW");

async function fixture() {
  let head: ModelState = { modelId: "power-scenario-demo", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const setup = defineScript({
    kind: "layout", reads: { levels: true, partTypes: [receptacle] }, parameters: {},
    run(ctx) {
      const L1 = building.level(ctx, { id: "L1", name: "Level 1", elevation: units.m(0) });
      building.roof(ctx, { level: L1, id: "roof", points: [at(0, 0), at(8, 0), at(8, 6), at(0, 6)], form: "flat" });
      equipment.place(ctx, { id: "receptacle", level: L1, type: receptacle, at: at(3, 3) });
      ctx.edit({ type: "place_underlay", underlayId: source.underlayId, levelId: L1,
        source: { format: "pdf", provider: "example.synthetic", ref: "power", name: "Synthetic power scenario", page: 1, sourceDigest: source.digest } });
    },
  });
  const out = await runScript(setup, { slice: sliceModel(head, setup.manifest.reads, [], FEATURES), values: {}, scriptHash: "power-setup" });
  if (out.kind !== "edits") throw new Error("The scenario did not create its fixture.");
  for (const batch of out.batches) {
    const r = withUpgradePolicy(() => true, () => executeCommand(head, batch));
    if (!r.ok) throw new Error(r.error.message);
    head = { ...r.model, revision: (head.revision + 1) as Revision };
  }
  return head;
}

function review(head: ModelState, spec: PowerScenarioSpec) {
  const script = defineScript({
    kind: "layout", reads: { ids: ["roof", "receptacle", "power-sheet"], levels: true, partTypes: [receptacle] }, parameters: {},
    run(ctx) { ctx.report("On-site power evidence", electrical.powerScenario(ctx, spec)); },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "power-review" });
}

const devices: PowerScenarioSpec["devices"] = [
  { id: "pv", role: "pv_string", source, ports: [{ id: "out", side: "dc", direction: "output" }],
    roof: { id: "roof", conditions: "Synthetic shade and tilt basis", moduleArea: units.of("area", 16, "m2"), source } },
  { id: "inv", role: "inverter", source, ports: [{ id: "dc", side: "dc", direction: "input" }, { id: "ac", side: "ac", direction: "output" }] },
  { id: "batt", role: "storage", source, ports: [{ id: "dc", side: "dc", direction: "both" }], continuousPower: kW(5), usableStorage: kWh(13) },
  { id: "gen", role: "generator", source, ports: [{ id: "out", side: "ac", direction: "output" }], continuousPower: kW(10) },
  { id: "transfer", role: "transfer", source, ports: [{ id: "input", side: "ac", direction: "input" }, { id: "output", side: "ac", direction: "output" }] },
  { id: "load", role: "load", source, partId: "receptacle", ports: [{ id: "input", side: "ac", direction: "input", nativeConnector: "power" }] },
  { id: "grid", role: "grid", source, ports: [{ id: "out", side: "ac", direction: "output" }] },
];
const link = (id: string, from: string, output: string, to: string, receiving: string, activeIn: PowerScenarioSpec["connections"][number]["activeIn"]) =>
  ({ id, from: { device: from, port: output }, to: { device: to, port: receiving }, activeIn, source });

describe("electrical.powerScenario", () => {
  it("checks the full digest on a saved underlay and refuses unsupported pins", async () => {
    const head = await fixture();
    const sheet = head.elements[source.underlayId];
    if (sheet?.kind !== "drawing_underlay") throw new Error("Missing source sheet.");
    // Model the saved read directly. The drawing command has its own upload format.
    const digest = "sha512:" + "a".repeat(128);
    const saved: ModelState = { ...head, elements: { ...head.elements,
      [sheet.id]: { ...sheet, source: { ...sheet.source, sourceDigest: digest } },
    } };
    const pins = [digest, "sha384:" + "a".repeat(96), "sha512:" + "a".repeat(64), "sha1:" + "b".repeat(40)];
    const result = await review(saved, {
      devices: pins.map((value, i) => ({ ...devices[1]!, id: "inverter-" + i, source: { ...source, digest: value } })),
      connections: [],
    });
    if (result.kind !== "edits") throw new Error("Expected a read-only report.");
    expect(result.steps).toBe(0);
    expect(result.report?.[0]?.value).toMatchObject({
      devices: ["pinned", "stale", "unverified", "unverified"].map((status) => ({ source: { status } })),
    });
  });

  it("reports pinned connections by stated mode, separates battery power from energy, and retains missing calendar months", async () => {
    const head = await fixture(), before = JSON.stringify(head);
    const result = await review(head, {
      expected: { modelId: head.modelId, revision: head.revision }, devices,
      connections: [
        link("pv-inverter", "pv", "out", "inv", "dc", ["normal"]),
        link("storage-inverter", "batt", "dc", "inv", "dc", ["backup"]),
        link("generator-transfer", "gen", "out", "transfer", "input", ["backup", "island"]),
        link("transfer-receptacle", "transfer", "output", "load", "input", ["normal", "backup", "island"]),
        link("grid-island", "grid", "out", "transfer", "input", ["island"]),
        link("dc-to-ac", "pv", "out", "load", "input", ["normal"]),
      ],
      energy: { name: "Synthetic scenario", year: 2030, source, months: [{ month: 1, production: kWh(0), consumption: kWh(1100) },
        { month: 3, production: units.of("energy", 720000000, "J"), consumption: kW(5) }] },
    });
    if (result.kind !== "edits") throw new Error("Expected an edit-free report.");
    expect(result.steps).toBe(0);
    expect(result.report?.[0]?.value).toMatchObject({
      schema: "onsite-power-scenario/1", purpose: "scenario_evidence_only", snapshot: { modelId: head.modelId, revision: head.revision },
      devices: expect.arrayContaining([
        { id: "pv", role: "pv_string", partId: null, partState: "reference_only", source: expect.objectContaining({ status: "pinned" }),
          ports: [{ id: "out", direction: "output", side: "dc", native: "not_claimed" }], continuousPower: null, usableStorage: null,
          roof: { id: "roof", conditions: "Synthetic shade and tilt basis", moduleArea: { kind: "area", unit: "m2", value: 16 },
            source: expect.objectContaining({ status: "pinned" }) }, unresolved: [] },
        expect.objectContaining({ id: "batt", continuousPower: { kind: "power_real", unit: "kW", value: 5 }, usableStorage: { kind: "energy", unit: "kWh", value: 13 } }),
        expect.objectContaining({ id: "load", partState: "read", ports: [{ id: "input", side: "ac", direction: "input", native: "read" }] }),
      ]),
      modes: [
        { mode: "normal", referencedConnectionIds: ["pv-inverter", "transfer-receptacle"], unresolvedConnectionIds: ["dc-to-ac"] },
        { mode: "backup", referencedConnectionIds: ["storage-inverter", "generator-transfer", "transfer-receptacle"], unresolvedConnectionIds: [] },
        { mode: "island", referencedConnectionIds: ["generator-transfer", "transfer-receptacle"], unresolvedConnectionIds: ["grid-island"] },
      ],
      energy: { name: "Synthetic scenario", year: 2030, purpose: "supplied_assumptions",
        months: expect.arrayContaining([{ month: 1, production: { kind: "energy", unit: "kWh", value: 0 }, consumption: { kind: "energy", unit: "kWh", value: 1100 } },
          { month: 3, production: { kind: "energy", unit: "kWh", value: 200 }, consumption: null }]),
        missingProductionMonths: [2, 4, 5, 6, 7, 8, 9, 10, 11, 12], missingConsumptionMonths: [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
    });
    expect(JSON.stringify(head)).toEqual(before);
  });

  it("does not turn a stale series into production or a missing claimed part into a referenced connection", async () => {
    const head = await fixture();
    const spec: PowerScenarioSpec = { devices: devices.map((device) => device.id === "gen" ? { ...device, partId: "missing-generator" } : device),
      connections: [link("gen-transfer", "gen", "out", "transfer", "input", ["island"])],
      energy: { name: "Stale energy data", year: 2030, source: stale, months: [{ month: 1, production: kWh(100) }] } };
    const result = await review(head, spec);
    if (result.kind !== "edits") throw new Error("Expected an edit-free report.");
    expect(result.report?.[0]?.value).toMatchObject({
      connections: [{ state: "unresolved", unresolved: [expect.stringMatching(/matching pins/)] }],
      energy: { source: { status: "stale" }, missingProductionMonths: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] },
    });
    await expect(review(head, { ...spec, energy: { ...spec.energy!, months: [{ month: 4 }, { month: 4 }] } })).rejects.toThrow(/unique month numbers/);
    await expect(review(head, { ...spec, expected: { modelId: head.modelId, revision: 0 } })).rejects.toThrow(/revision changed/);
  });
});


const variantSpec = (head: ModelState): PowerVariantComparisonSpec => {
  const sources = [
    { id: "utility", at: { device: "grid", port: "out" } },
    { id: "backup", at: { device: "gen", port: "out" } },
    { id: "storage", at: { device: "batt", port: "dc" } },
  ];
  const declared = { id: "documented-transfer", device: "transfer", inputPort: "input", outputPort: "output", source };
  return { expected: { modelId: head.modelId, revision: head.revision }, devices, sources,
    loads: [{ id: "selected", at: { device: "load", port: "input" } }],
    variants: [
      { id: "normal", mode: "normal", loads: [{ loadId: "selected", permittedSourceIds: ["utility"] }], transfers: [declared],
        connections: [link("utility-to-transfer", "grid", "out", "transfer", "input", ["normal"]),
          link("transfer-to-load", "transfer", "output", "load", "input", ["normal", "island"])] },
      { id: "island", mode: "island", loads: [{ loadId: "selected", permittedSourceIds: ["backup"] }], transfers: [declared],
        connections: [link("backup-to-transfer", "gen", "out", "transfer", "input", ["island"]),
          link("proposed-utility-bypass", "grid", "out", "transfer", "input", ["island"]),
          link("transfer-to-load", "transfer", "output", "load", "input", ["normal", "island"])] },
    ] };
};
function compare(head: ModelState, spec: PowerVariantComparisonSpec) {
  const script = defineScript({
    kind: "layout", reads: { ids: ["roof", "receptacle", "power-sheet"], levels: true, partTypes: [receptacle] }, parameters: {},
    run(ctx) { ctx.report("Declared topology", electrical.comparePowerVariants(ctx, spec)); },
  });
  return runScript(script, { slice: sliceModel(head, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "power-paths" });
}

test("reports the exact prohibited declared path even when a permitted island source also reaches the load", async () => {
  const head = await fixture(), before = JSON.stringify(head);
  const spec = variantSpec(head);
  const result = await compare(head, spec);
  if (result.kind !== "edits") throw new Error("Missing topology report.");
  expect(result.steps).toBe(0);
  expect(result.report?.[0]?.value).toMatchObject({
    snapshot: spec.expected,
    loads: [{ loadId: "selected", before: { status: "permitted_path_declared", permitted: { sourceId: "utility",
      steps: [{ id: "utility-to-transfer" }, { id: "documented-transfer", kind: "transfer" }, { id: "transfer-to-load" }], blocked: [] } },
    after: { status: "prohibited_path_declared", permitted: { sourceId: "backup", blocked: [] }, prohibited: { sourceId: "utility",
      steps: [{ id: "proposed-utility-bypass" }, { id: "documented-transfer" }, { id: "transfer-to-load" }],
      blocked: [{ id: "proposed-utility-bypass", reason: expect.stringMatching(/grid connection listed during island/) }] } } }],
  });
  expect(JSON.stringify(head)).toEqual(before);
  await expect(compare(head, { ...spec, expected: { modelId: head.modelId, revision: 0 } })).rejects.toThrow(/revision changed/);
});

test("does not infer an internal AC/DC transition and will not use stale declared transfer evidence", async () => {
  const head = await fixture();
  const spec = variantSpec(head);
  const storage = { ...spec.variants[1], loads: [{ loadId: "selected", permittedSourceIds: ["storage"] }],
    connections: [link("storage-dc", "batt", "dc", "inv", "dc", ["island"]), link("inverter-ac", "inv", "ac", "load", "input", ["island"])] };
  const declared = { id: "explicit-inverter-mode", device: "inv", inputPort: "dc", outputPort: "ac", source };
  const result = async (after: typeof storage) => {
    const run = await compare(head, { ...spec, variants: [spec.variants[0], after] });
    if (run.kind !== "edits") throw new Error("Missing topology report.");
    return run.report?.[0]?.value;
  };
  expect(await result({ ...storage, transfers: [] })).toMatchObject({ loads: [{ after: { status: "no_declared_path" } }] });
  await expect(result({ ...storage, transfers: [], connections: [...storage.connections,
    link("pretend-link", "inv", "dc", "inv", "ac", ["island"])] })).rejects.toThrow(/connections between declared device ports/);
  expect(await result({ ...storage, transfers: [declared] })).toMatchObject({ loads: [{ after: { status: "permitted_path_declared",
    permitted: { steps: [{ id: "storage-dc" }, { id: "explicit-inverter-mode" }, { id: "inverter-ac" }] } } }] });
  expect(await result({ ...storage, transfers: [{ ...declared, source: stale }] })).toMatchObject({ loads: [{ after: { status: "path_unresolved",
    unresolved: { blocked: [{ id: "explicit-inverter-mode", reason: expect.stringMatching(/matching saved evidence/) }] } } }] });
  expect(await result({ ...storage, transfers: [declared], connections: storage.connections.map((item) => ({ ...item, activeIn: ["normal"] })) }))
    .toMatchObject({ loads: [{ after: { status: "no_declared_path" } }] });
});
