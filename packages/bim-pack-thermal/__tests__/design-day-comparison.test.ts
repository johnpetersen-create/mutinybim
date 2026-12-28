// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { executeCommand, payloadDigest, utf8Bytes, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { compareNativeDesignDayRuns, compileModelToEpJson, nativeDesignDayReceipt, thermalDesignDayBasis, type SavedNativeDesignDayRun, type ThermalDesignDayBasis } from "../src";

const HEADER = ",,Calculated Design Load [W],User Design Load [W],Calculated Design Air Flow [m3/s],User Design Air Flow [m3/s],Design Day Name";
const build = "26.1.0-6f2e40d102";
const report = (basis: ThermalDesignDayBasis, watts: number) => ["Zone Sensible Cooling", "", HEADER,
  ...basis.expectedZones.map(({ zoneName }, i) => `,${zoneName.toUpperCase()},${watts + i},${watts + i + 30},0.01,0.02,Synthetic warm day`),
  "", "Zone Sensible Heating", "", HEADER,
  ...basis.expectedZones.map(({ zoneName }) => `,${zoneName.toUpperCase()},0,0,0,0,Synthetic cold day`), ""].join("\r\n");

function artifact(epJsonText: string, basis: ThermalDesignDayBasis, watts = 150, engineBuild = build): SavedNativeDesignDayRun {
  const nativeCsv = report(basis, watts);
  const nativeErr = `Program Version,EnergyPlus, Version ${engineBuild}, YMD=2026.01.01 00:00,\n`
    + "   EnergyPlus Completed Successfully-- 0 Warning; 0 Severe Errors; Elapsed Time=00hr 00min  0.1sec\n";
  const receipt = nativeDesignDayReceipt(basis, { tabularCsv: nativeCsv, errText: nativeErr, inputDigest: basis.epJsonDigest,
    runMode: "design_day", engineVersion: engineBuild.split("-")[0] });
  if (receipt.state !== "read_back") throw new Error(JSON.stringify(receipt.problems));
  return { declaredOrigin: "synthetic_fixture", receipt, epJsonText, nativeCsv, nativeErr };
}

let original: ModelState;
let basis: ThermalDesignDayBasis;
let doc: Record<string, unknown>;
let baseline: SavedNativeDesignDayRun;

beforeAll(() => {
  original = createShowcaseDemoModel("design-day-comparison-synthetic");
  const compiled = compileModelToEpJson(original);
  basis = thermalDesignDayBasis(original, compiled);
  doc = compiled.epJson;
  baseline = artifact(compiled.jsonText, basis);
});

const nextRevision = () => basis.modelRevision + 1;
function variant(changes: Record<string, unknown>, override: Partial<ThermalDesignDayBasis> = {}) {
  const epJsonText = JSON.stringify({ ...doc, ...changes }, null, 2) + "\n";
  const head = { ...basis, modelRevision: nextRevision(), ...override, epJsonDigest: payloadDigest(utf8Bytes(epJsonText)) };
  return { run: artifact(epJsonText, head, 160), head };
}

it("compares synthetic native readbacks of two actual model compiles", () => {
  const edit = withUpgradePolicy(() => true, () =>
    executeCommand(original, { type: "set_element_values", elementIds: ["sp-102"], values: { "mechanical.plug_load_w_per_m2": 18 } }));
  if (!edit.ok) throw new Error(edit.error.message);
  const updated = { ...edit.model, revision: nextRevision() as Revision };
  const compiled = compileModelToEpJson(updated);
  const head = thermalDesignDayBasis(updated, compiled);
  const differentInput = artifact(compiled.jsonText, head, 160);
  const output = compareNativeDesignDayRuns(baseline, differentInput);
  expect(output.status).toBe("compared");
  expect(output.baseline).toMatchObject({ declaredOrigin: "synthetic_fixture" });
  expect(output.candidate).toMatchObject({ modelRevision: nextRevision() });
  expect(output.drift?.groups.find((x) => x.scope === "loads")?.changedSections).toContain("ElectricEquipment");
  expect(output.drift?.groups.filter((x) => x.changedSections.length).map((x) => x.scope)).toEqual(["loads"]);
  expect(output.rooms).toHaveLength(basis.expectedZones.length);
  expect(output.rooms[0]).toMatchObject({ heating: { calculatedSensible: { baseline: 0, candidate: 0, delta: 0, unit: "W" } },
    cooling: { calculatedSensible: { delta: 10, unit: "W" }, calculatedAirflow: { delta: 0, unit: "m3/s" } } });
  expect(compareNativeDesignDayRuns(baseline, differentInput)).toEqual(output);
});

it("reports exact envelope and schedule drift without attributing observed rooms", () => {
  const names = Object.keys(doc["Schedule:Constant"] as Record<string, unknown>);
  const sets = doc["Schedule:Constant"] as Record<string, Record<string, unknown>>;
  const name = names[0]!;
  const surfaces = doc["BuildingSurface:Detailed"] as Record<string, Record<string, unknown>>;
  const key = Object.keys(surfaces)[0]!;
  const exposure = surfaces[key]?.sun_exposure === "NoSun" ? "SunExposed" : "NoSun";
  const v = variant({ "Schedule:Constant": { ...sets, [name]: { ...sets[name], hourly_value: 0.42 } },
    "BuildingSurface:Detailed": { ...surfaces, [key]: { ...surfaces[key], sun_exposure: exposure } } });
  const output = compareNativeDesignDayRuns(baseline, v.run);
  expect(output.status).toBe("compared");
  expect(output.drift?.groups.filter((x) => x.changedSections.length).map((x) => x.scope)).toEqual(["envelope", "schedules"]);
  expect(output.basis).toBe("descriptive_design_day_sensible_only");
});

it("keeps weather, engine, unclassified inputs, and unmatched IDs explicit without reporting a numeric delta", () => {
  const weather = doc["Site:Location"] as Record<string, Record<string, unknown>>;
  const name = Object.keys(weather)[0]!;
  const v = variant({ "Site:Location": { ...weather, [name]: { ...weather[name], latitude: 51 } } });
  const geographic = compareNativeDesignDayRuns(baseline, v.run);
  expect(geographic).toMatchObject({ status: "blocked", reasons: ["Design-day weather or site inputs differ."], rooms: [] });
  expect(geographic.drift?.groups.find((x) => x.scope === "weather")?.changedSections).toEqual(["Site:Location"]);
  expect(compareNativeDesignDayRuns(baseline, artifact(baseline.epJsonText, basis, 150, "26.1.0-synthetic")))
    .toMatchObject({ status: "blocked", reasons: ["Engine build or epJSON version differs."], rooms: [] });
  const other = variant({ Timestep: { "Timestep 1": { number_of_timesteps_per_hour: 2 } } });
  expect(compareNativeDesignDayRuns(baseline, other.run)).toMatchObject({
    status: "blocked", reasons: ["Other compiled input sections changed and are outside the scoped comparison."], rooms: [],
  });
  const missing = basis.expectedZones[0]!;
  const remap = variant({}, { expectedZones: [{ ...missing, spaceId: "different-space" }, ...basis.expectedZones.slice(1)] });
  expect(compareNativeDesignDayRuns(baseline, remap.run)).toMatchObject({
    status: "blocked", reasons: ["Native space IDs differ."], rooms: [],
    drift: { addedSpaceIds: ["different-space"], removedSpaceIds: [missing.spaceId] },
  });
});

it("does not coerce unresolved, altered, failed, annual or mismatched artifacts to a zero result", () => {
  if (baseline.receipt.state !== "read_back") throw new Error("missing readback");
  const failures: Partial<SavedNativeDesignDayRun>[] = [
    { receipt: { schema: "native-design-day-receipt/1", state: "unresolved", problems: ["No run"], basis } },
    { epJsonText: baseline.epJsonText + " " },
    { nativeCsv: baseline.nativeCsv.replace("150", "151") },
    { nativeErr: baseline.nativeErr.replace("0 Severe", "1 Severe") },
    { receipt: { ...baseline.receipt, normalizedDigest: "sha256:" + "1".repeat(64) } },
  ];
  for (const change of failures) expect(compareNativeDesignDayRuns(baseline, { ...baseline, ...change }))
    .toMatchObject({ status: "blocked", candidate: { state: "unresolved" }, rooms: [] });

  const controls = doc.SimulationControl as Record<string, Record<string, unknown>>;
  const key = Object.keys(controls)[0]!;
  const annual = variant({ SimulationControl: { [key]: { ...controls[key], run_simulation_for_weather_file_run_periods: "Yes" } } });
  expect(compareNativeDesignDayRuns(baseline, annual.run)).toMatchObject({ status: "blocked", candidate: { state: "unresolved" }, rooms: [] });
  expect(compareNativeDesignDayRuns(baseline, { ...baseline, declaredOrigin: "retained_native_artifact" }))
    .toMatchObject({ status: "blocked", reasons: ["Synthetic fixtures and retained native artifacts are not compared."] });
  const competing = variant({ Timestep: { "Timestep 1": { number_of_timesteps_per_hour: 2 } } }, { modelRevision: basis.modelRevision });
  expect(compareNativeDesignDayRuns(baseline, competing.run)).toMatchObject({
    status: "blocked",
    reasons: expect.arrayContaining(["The runs claim one revision but different input bytes."]), rooms: [],
  });
});


it("reports zero change for identical receipts and blocks an omitted room", () => {
  const same = compareNativeDesignDayRuns(baseline, baseline);
  expect(same.status).toBe("compared");
  const evidence = expect.stringMatching(/^sha384:[a-f0-9]{96}$/);
  expect(same.baseline).toMatchObject({ observedErrDigest: evidence });
  expect(same.drift?.groups[0]).toMatchObject({ baselineDigest: evidence, candidateDigest: evidence });
  expect(same.rooms[0]?.cooling.calculatedSensible.delta).toBe(0);
  expect(same.drift?.exactInputBytesChanged).toBe(false);
  if (baseline.receipt.state !== "read_back") throw new Error("missing readback");
  const incomplete = { ...baseline.receipt, zones: baseline.receipt.zones.slice(1) };
  expect(compareNativeDesignDayRuns(baseline, { ...baseline, receipt: incomplete }))
    .toMatchObject({ status: "blocked", rooms: [] });
});

it("blocks a nonfinite quantity in a saved zone before canonicalizing it", () => {
  if (baseline.receipt.state !== "read_back") throw new Error("missing readback");
  const [first, ...rest] = baseline.receipt.zones;
  if (!first) throw new Error("missing zone");
  const cooling = { ...first.cooling, calculatedSensible: { ...first.cooling.calculatedSensible, value: Number("1e999") } };
  const receipt = { ...baseline.receipt, zones: [{ ...first, cooling }, ...rest] };
  expect(compareNativeDesignDayRuns({ ...baseline, receipt }, baseline))
    .toMatchObject({ status: "blocked", baseline: { state: "unresolved", reason: expect.stringContaining("zone rows") }, rooms: [] });
});

it("blocks a nonfinite quantity in the saved input basis before replay", () => {
  const { receipt } = baseline;
  const [first, ...rest] = receipt.basis.zones;
  if (!first) throw new Error("missing basis zone");
  const floorArea = { ...first.floorArea, value: Number("1e999") };
  const damaged = { ...receipt.basis, zones: [{ ...first, floorArea }, ...rest] };
  const candidate = { ...baseline, receipt: { ...receipt, basis: damaged } };
  expect(compareNativeDesignDayRuns(baseline, candidate)).toMatchObject({
    status: "blocked", baseline: { state: "artifact_readback" },
    candidate: { state: "unresolved", reason: expect.stringContaining("basis") }, drift: null, rooms: [],
  });
});
