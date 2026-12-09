/**
 * @jest-environment node
 *
 * #447: a script can't switch an add-on on. Where no host add-on list is
 * registered (the runner child), the kernel refuses `set_model_addon` with
 * "isn't installed on this server", which is untrue when the model already
 * uses the add-on or the script machine carries it (`carriedAddOns`, the
 * host's opt-in list). The run is still refused, with the kernel's code; in
 * those two cases the words say what is so. Otherwise, and wherever a host
 * registered its list, the kernel's words stand.
 */
import { DEFAULT_SETTINGS, ORGANIZATION_SETUP_FEATURE, executeCommand, installModelSetupHost, modelSetupHostPacks, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { defineScript, runScript, scriptRefusalOf, sliceModel, type ModelSlice, type ScriptAddOn } from "@permitzip/bim-script";

const PIN = { id: "optintest", version: "0.1.0" };
const BUILT_IN = { id: "electrical", version: "1.0.0" };

/** A script whose one step switches `addOn` on. */
function switching(addOn: ScriptAddOn) {
  return defineScript({
    kind: "layout",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      ctx.edit({ type: "set_model_addon", packId: addOn.id, version: addOn.version, on: true });
    },
  });
}

function oneLevel(): ModelState {
  const empty: ModelState = { modelId: "switch-words", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

/** The slice a host sends; `uses` joins the add-ons the model uses, as the host's slice does when the model pins them. */
function slice(uses: readonly ScriptAddOn[]): ModelSlice {
  const base = sliceModel(oneLevel(), { levels: true }, [], [ORGANIZATION_SETUP_FEATURE]);
  return uses.length > 0 ? { ...base, addOns: [...(base.addOns ?? []), ...uses] } : base;
}

const NOT_INSTALLED = "Step 1 (set_model_addon) was refused: optintest 0.1.0 isn't installed on this server, so it can't be switched on. Settings › MutinyBIM library › Add-ons lists what is installed";

/** `carried`: the add-ons the script machine carries beside the model's, as the runner child passes them. */
async function refusal(pinned: boolean, addOn: ScriptAddOn = PIN, carried?: readonly ScriptAddOn[]): Promise<{ message: string; code?: string }> {
  try {
    await withUpgradePolicy(() => true, () => runScript(switching(addOn), { slice: slice(pinned ? [addOn] : []), values: {}, scriptHash: "sha256:switch-words", ...(carried ? { carriedAddOns: carried } : {}) }));
  } catch (err) {
    return { message: (err as Error).message, ...(scriptRefusalOf(err) ? { code: scriptRefusalOf(err)?.kernel_code } : {}) };
  }
  throw new Error("the switch wasn't refused");
}

describe("a script that switches an add-on on, with no host add-on list", () => {
  it("runs where no host list is registered, as in the runner child", () => {
    expect(modelSetupHostPacks()).toBeNull();
  });

  it("is refused, saying a script can't switch it on and the model doesn't use it, where the machine carries it", async () => {
    expect(await refusal(false, PIN, [PIN])).toEqual({
      code: "invalid_value",
      message: "Step 1 (set_model_addon) was refused: a script can't switch an add-on on, and optintest 0.1.0 isn't one of this model's add-ons: a script runs with only the add-ons its model already uses. optintest is an opt-in add-on on this server, which the Add-ons switches don't list: pin that version in the model's settings (settings.packs), then run the script again",
    });
  });

  it("is refused, saying the model already uses it, when the slice names it", async () => {
    expect(await refusal(true)).toEqual({
      code: "invalid_value",
      message: "Step 1 (set_model_addon) was refused: optintest 0.1.0 is already one of this model's add-ons, and a script can't switch add-ons on, so leave this step out",
    });
  });

  // Then nothing says the host has it: the kernel's words are true.
  it("keeps the kernel's words where the machine doesn't carry that add-on or that version", async () => {
    expect(await refusal(false)).toEqual({ code: "invalid_value", message: NOT_INSTALLED });
    expect(await refusal(false, PIN, [])).toEqual({ code: "invalid_value", message: NOT_INSTALLED });
    expect(await refusal(false, PIN, [{ ...PIN, version: "0.2.0" }])).toEqual({ code: "invalid_value", message: NOT_INSTALLED });
  });

  // Only the kernel's "isn't installed on this server" gets these words: its other refusals keep their own, even for an add-on the slice names.
  it("keeps the kernel's words for its other refusals of a switch", async () => {
    expect(await refusal(true, BUILT_IN, [BUILT_IN])).toEqual({
      code: "invalid_value",
      message: "Step 1 (set_model_addon) was refused: Electrical is built in: every model has it, so it can't be switched per model",
    });
  });

  it("keeps the kernel's words where a host registered its list", async () => {
    const undo = installModelSetupHost(() => []);
    try {
      expect((await refusal(false, PIN, [PIN])).message).toBe(NOT_INSTALLED);
    } finally {
      undo();
    }
  });
});
