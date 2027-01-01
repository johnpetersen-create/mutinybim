// SPDX-License-Identifier: Apache-2.0
import { diffuserJets, diffuserJetsRead, splitDischarge, type DiffuserJetsSpec } from "../src/airflow/diffuser-jets";
import { WHOLE_MODEL_READ_SCOPE } from "@permitzip/bim-kernel/packs";
import { DIFFUSER, FT, K15Model } from "../../bim-kernel/__tests__/k15-fixtures";
import { DEFAULT_SETTINGS, asRevision, type PartInstance } from "@permitzip/bim-kernel";
const spec: DiffuserJetsSpec = {
  elementId: "s", connectorId: "neck", typeId: "type", manufacturer: "Test", product: "A", source: "Table 1",
  minM3s: 0.1, maxM3s: 0.4, jets: [
    { fraction: 0.25, effectiveAreaM2: 0.05, localDirection: [0,2,0] },
    { fraction: 0.75, effectiveAreaM2: 0.05, localDirection: [0,-1,0] },
  ],
};
const placedSpec: DiffuserJetsSpec = {
  ...spec, typeId: DIFFUSER.id, minM3s: 0, maxM3s: 0.4,
  jets: [{ fraction: 1, effectiveAreaM2: 0.05, localDirection: [0, 0, -1] }],
};
function placed() {
  const model = new K15Model();
  model.place("s", DIFFUSER, 0, 0, 8 * FT, "SD-1");
  return model;
}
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

it("refuses malformed profile input at the read boundary with plain messages", () => {
  const model = { modelId: "a", revision: asRevision(1), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const run = (input: unknown) => diffuserJetsRead.run(model, input, WHOLE_MODEL_READ_SCOPE);
  const jet = { fraction: 1, effectiveAreaM2: 0.05, localDirection: [1, 0, 0] };
  for (const [input, message] of [
    [null, /Check the diffuser profile/],
    [42, /Check the diffuser profile/],
    [{ ...spec, elementId: "  " }, /elementId: Enter a non-empty value/],
    [{ ...spec, manufacturer: 1 }, /manufacturer/],
    [{ ...spec, typeId: undefined }, /typeId/],
    [{ ...spec, minM3s: NaN }, /minM3s/],
    [{ ...spec, minM3s: 0.5, maxM3s: 0.4 }, /minM3s at or below maxM3s/],
    [{ ...spec, jets: [] }, /jets/],
    [{ ...spec, jets: Array.from({ length: 33 }, () => jet) }, /jets/],
    [{ ...spec, jets: [{ ...jet, fraction: 0.5 }] }, /discharge fractions summing to one/],
    [{ ...spec, jets: [{ ...jet, localDirection: [0, 0, 0] }] }, /non-zero jet direction/],
    [{ ...spec, jets: [{ ...jet, effectiveAreaM2: 0 }] }, /effectiveAreaM2/],
    [{ ...spec, jets: [{ ...jet, localDirection: [1, 2] }] }, /localDirection/],
  ] as const) {
    expect(run(input)).toMatchObject({ refused: expect.stringMatching(message) });
  }
});

it("reports only the first three problems with clean punctuation", () => {
  const model = new K15Model().head;
  const jets = Array.from({ length: 32 }, () => ({ fraction: 1 / 32, effectiveAreaM2: 0.05, localDirection: [0, 0, 0] }));
  expect(diffuserJetsRead.run(model, { ...spec, jets }, WHOLE_MODEL_READ_SCOPE)).toEqual({
    refused: "Check the diffuser profile: jets.0.localDirection: Set a non-zero jet direction. " +
      "jets.1.localDirection: Set a non-zero jet direction. jets.2.localDirection: Set a non-zero jet direction.",
  });
});

it("splits a placed diffuser's default 150 CFM despite extra fields from a newer caller", () => {
  const model = new K15Model();
  model.place(spec.elementId, DIFFUSER, 0, 0, 8 * FT, "SD-1");
  const input = { ...spec, typeId: DIFFUSER.id, minM3s: 0, extra: "newer field" };
  const flow = 150 * 0.3048 ** 3 / 60;
  expect(diffuserJetsRead.run(model.head, input, WHOLE_MODEL_READ_SCOPE)).toMatchObject({
    profile: {
      elementId: spec.elementId, connectorId: "neck", flowM3s: expect.closeTo(flow, 8),
      jets: [
        { flowM3s: expect.closeTo(flow / 4, 8), localVelocityMps: [0, expect.closeTo(flow / 4 / 0.05, 8), 0] },
        { flowM3s: expect.closeTo(3 * flow / 4, 8), localVelocityMps: [0, expect.closeTo(-3 * flow / 4 / 0.05, 8), 0] },
      ],
    },
  });
});

it("splits a placed diffuser's default 150 CFM and follows an edited 225.5 CFM value", () => {
  const model = placed();
  const read = diffuserJetsRead.run(model.head, placedSpec, WHOLE_MODEL_READ_SCOPE);
  expect(read).toMatchObject({
    profile: {
      elementId: "s", connectorId: "neck", flowM3s: expect.closeTo(0.07079211648, 12),
      jets: [{ flowM3s: expect.closeTo(0.07079211648, 12) }],
    },
  });
  model.ok({ type: "set_parameters", id: "s", scope: "instance", values: { airflow: 225.5 } });
  const edited = diffuserJets(model.head, placedSpec);
  expect(edited.profile?.flowM3s).toBeCloseTo(225.5 * 0.3048 ** 3 / 60, 12);
  expect(edited.profile?.jets[0]?.flowM3s).toBeCloseTo(225.5 * 0.3048 ** 3 / 60, 12);
});

it("refuses planned, demolished and linked diffusers with a valid profile and complete scope", () => {
  const model = placed();
  const part = model.part("s");
  const linkedCopy = { linkId: "link", globalId: "other", version: "1", fingerprint: "test" };
  const cases: readonly [string, Partial<PartInstance>, RegExp][] = [
    ["planned", { planned: {} }, /^Place the diffuser/],
    ["demolished", { phaseDemolished: "removal" }, /not demolished/],
    ["linked copy", { provenance: { linkedCopy } }, /linked copy/],
  ];
  for (const [, patch, message] of cases) {
    const modelWithPatch = { ...model.head, elements: { ...model.head.elements, s: { ...part, ...patch } } };
    expect(() => diffuserJets(modelWithPatch, placedSpec)).toThrow(message);
    const read = diffuserJetsRead.run(modelWithPatch, placedSpec, WHOLE_MODEL_READ_SCOPE);
    expect(read).toEqual({ refused: expect.stringMatching(message) });
    expect(read).not.toHaveProperty("profile");
  }
});

it("keeps the complete-model scope guard and valid custom diffuser types", () => {
  const model = placed();
  expect(diffuserJetsRead.run(model.head, placedSpec)).toEqual({ refused: "Use reads.all on the complete model." });
  const custom = {
    id: "custom:diffuser-18", definition: {
      ...DIFFUSER.definition, typeName: "Custom 18-inch", source: { kind: "script" as const },
    },
  };
  const customModel = new K15Model();
  customModel.place("s", custom, 0, 0, 8 * FT, "SD-1");
  expect(diffuserJets(customModel.head, { ...placedSpec, typeId: custom.id }).profile?.flowM3s)
    .toBeCloseTo(0.07079211648, 12);
});
