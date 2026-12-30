// SPDX-License-Identifier: Apache-2.0
/**
 * #2728: `MUTINYBIM_MISSING_ADDONS` (`"open"` default or `"refuse"`).
 * When `"refuse"`, opening a model that pins or enables an add-on the server
 * lacks throws `MissingAddOnsError` with the exact missing list instead of
 * binding the model without that add-on.
 */
import { DEFAULT_SETTINGS, commandSchema, installModelSetupHost, planCommit, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import {
  MISSING_ADDONS_ENV,
  MissingAddOnsError,
  PACK_CONTRACT_VERSION,
  definePack,
  missingAddOnsMessage,
  missingAddOnsPolicy,
  modelPackSet,
  unbindModelPacks,
} from "@permitzip/bim-kernel/packs";
import { loadConfig } from "../config";
import { bindServedModelPacks, bindServedModelState, installedPacks, missingAddOnsSetting, setMissingAddOnsPolicy } from "../packs";

const GARDEN = definePack(
  { id: "garden", name: "Garden", version: "0.1.0", kernel: `^${PACK_CONTRACT_VERSION}` },
  [],
);

const BASE_ENV: NodeJS.ProcessEnv = {
  MUTINYBIM_AUTH_MODE: "native",
  MUTINYBIM_DB_URL: "postgres://postgres:postgres@127.0.0.1:5432/mutiny",
  BIM_AUTHORITY_SERVED_MODELS: "m-1",
};

describe("MUTINYBIM_MISSING_ADDONS policy (#2728)", () => {
  afterEach(() => {
    setMissingAddOnsPolicy("open");
    for (const id of ["m-open", "m-refuse-pin", "m-refuse-setup", "m-installed", "m-first-party"]) {
      unbindModelPacks(id);
    }
  });

  it("parses MUTINYBIM_MISSING_ADDONS with 'open' default and refuses unknown values", () => {
    expect(missingAddOnsPolicy({})).toBe("open");
    expect(missingAddOnsPolicy({ [MISSING_ADDONS_ENV]: "" })).toBe("open");
    expect(missingAddOnsPolicy({ [MISSING_ADDONS_ENV]: "open" })).toBe("open");
    expect(missingAddOnsPolicy({ [MISSING_ADDONS_ENV]: "refuse" })).toBe("refuse");
    expect(() => missingAddOnsPolicy({ [MISSING_ADDONS_ENV]: "reject" })).toThrow(/MUTINYBIM_MISSING_ADDONS must be "open" or "refuse"/);

    expect(loadConfig(BASE_ENV).missingAddOns).toBe("open");
    expect(loadConfig({ ...BASE_ENV, MUTINYBIM_MISSING_ADDONS: "refuse" }).missingAddOns).toBe("refuse");
    expect(() => loadConfig({ ...BASE_ENV, MUTINYBIM_MISSING_ADDONS: "strict" })).toThrow(/\[config\]/);
  });

  it("formats the exact person-facing refusal sentence", () => {
    expect(missingAddOnsMessage([{ id: "garden", version: "0.1.0" }])).toBe(
      "This model uses add-ons this server doesn't have: garden 0.1.0. Ask whoever runs the server to add them.",
    );
    expect(
      missingAddOnsMessage([
        { id: "garden", version: "0.1.0" },
        { id: "pool", version: "2.3.0" },
      ]),
    ).toBe("This model uses add-ons this server doesn't have: garden 0.1.0, pool 2.3.0. Ask whoever runs the server to add them.");
  });

  it("opens models with missing pins under 'open' (default) and refuses without binding under 'refuse'", () => {
    const warn = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
      const settings = { ...DEFAULT_SETTINGS, packs: [{ id: "garden", version: "0.1.0" }] };

      // Default "open": logs and binds without the missing pack.
      bindServedModelPacks("m-open", settings, [], "open");
      expect(modelPackSet("m-open")).not.toBeNull();

      // Policy "refuse": throws MissingAddOnsError and does NOT bind the model.
      expect(() => bindServedModelPacks("m-refuse-pin", settings, [], "refuse")).toThrow(MissingAddOnsError);
      expect(() => bindServedModelPacks("m-refuse-pin", settings, [], "refuse")).toThrow(
        "This model uses add-ons this server doesn't have: garden 0.1.0. Ask whoever runs the server to add them.",
      );
      expect(modelPackSet("m-refuse-pin")).toBeNull();

      // Same via global policy setter and bindServedModelState with setup-addon entries.
      setMissingAddOnsPolicy("refuse");
      expect(missingAddOnsSetting()).toBe("refuse");
      const empty: ModelState = { modelId: "m-refuse-setup", revision: 0 as Revision, settings: DEFAULT_SETTINGS, connections: [], elements: {} };
      const undoHost = installModelSetupHost(() => [GARDEN]);
      let head: ModelState;
      try {
        const committed = withUpgradePolicy(
          () => true,
          () =>
            planCommit(
              empty,
              [],
              {
                idempotencyKey: "missing-addons-2728-setup",
                baseRevision: empty.revision,
                actor: { id: "tester", name: "Tester", kind: "human" },
                command: commandSchema.parse({ type: "set_model_addon", packId: "garden", version: "0.1.0", on: true }),
              },
              () => "2026-12-29T12:00:00.000Z",
            ),
        );
        if (!committed.ok) throw new Error(committed.error.message);
        head = committed.model;
      } finally {
        undoHost();
        installModelSetupHost(installedPacks);
      }
      expect(() => bindServedModelState(head, [])).toThrow(
        "This model uses add-ons this server doesn't have: garden 0.1.0. Ask whoever runs the server to add them.",
      );
      expect(modelPackSet("m-refuse-setup")).toBeNull();

      // When the server HAS the pinned opt-in add-on, "refuse" opens and binds cleanly.
      bindServedModelPacks("m-installed", settings, [GARDEN], "refuse");
      expect(modelPackSet("m-installed")?.packs.map((p) => p.manifest.id)).toContain("garden");

      // A model pinning a first-party add-on also opens cleanly under "refuse".
      bindServedModelPacks("m-first-party", { ...DEFAULT_SETTINGS, packs: [{ id: "civil", version: "1.0.0" }] }, [], "refuse");
      expect(modelPackSet("m-first-party")).not.toBeNull();
    } finally {
      warn.mockRestore();
    }
  });
});
