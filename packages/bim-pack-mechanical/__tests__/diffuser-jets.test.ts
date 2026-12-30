// SPDX-License-Identifier: Apache-2.0
import { diffuserJets, type DiffuserJetsSpec } from "../src/airflow/diffuser-jets";
import { splitDischarge } from "../src/airflow/diffuser-jets";
import { DEFAULT_SETTINGS, asRevision } from "@permitzip/bim-kernel";
const spec: DiffuserJetsSpec = {
  elementId: "s", connectorId: "neck", typeId: "type", manufacturer: "Test", product: "A", source: "Table 1",
  minM3s: 0.1, maxM3s: 0.4, jets: [
    { fraction: 0.25, effectiveAreaM2: 0.05, localDirection: [0,2,0] },
    { fraction: 0.75, effectiveAreaM2: 0.05, localDirection: [0,-1,0] },
  ],
};
it("conserves volume and refuses extrapolation, unmatched parts and bad splits", () => {
  const jets = splitDischarge(spec,0.2).profile?.jets;
  expect(jets?.[0]?.localVelocityMps).toEqual([0,1,0]);
  expect(jets?.[1]?.flowM3s).toBeCloseTo(0.15);
  expect(() => splitDischarge(spec,0.5)).toThrow();
  expect(() => splitDischarge({ ...spec, jets: spec.jets.slice(1) },0.2)).toThrow();
  expect(() => diffuserJets({ modelId: "a", revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS },spec)).toThrow();
});

it("rejects sparse discharge profiles without skipping a missing jet", () => {
  const jets = new Array<DiffuserJetsSpec["jets"][number]>(2);
  const jet = { fraction: 1, effectiveAreaM2: 0.05, localDirection: [1, 0, 0] as const };
  jets[0] = jet;
  expect(() => splitDischarge({ ...spec, jets }, 0.2)).toThrow(/discharge fractions/);
  expect(splitDischarge({ ...spec, jets: [jet] }, 0.2).profile?.jets[0]?.localVelocityMps).toEqual([4, 0, 0]);
});
