/**
 * @jest-environment node
 *
 * #447: a host that opens models without binding them by id (the local tool
 * server) registers its binder with `resolveSettingsPins`, so a model whose
 * only setup is `settings.packs` resolves to the pinned add-on the host
 * lists. Only that exact listed version resolves; a pin the host doesn't list,
 * or another version of it, leaves the add-on out. Without the option the
 * binder keeps saying nothing about such a model, as before, so a host's own
 * binding by id stays in force.
 */
import { DEFAULT_SETTINGS, createModelStateBinder, installModelSetupHost, type ModelState, type ResolvedModelPacks } from "../src";
import { PACK_READ_POINT, PackSet, bindModelPacks, contribute, definePack, modelStatePackSet, unbindModelPacks, type Pack, type PackPin } from "../src/packs";

const LISTED: Pack = definePack({ id: "zsp", name: "Settings pin test", version: "1.0.0", kernel: "^1.5.0" }, [contribute(PACK_READ_POINT, [{ id: "zsp.answer", label: "Answer", run: () => 42 }])]);

function pinned(modelId: string, packs: readonly PackPin[]): ModelState {
  return { modelId, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, packs: [...packs] } };
}

const PIN: PackPin = { id: "zsp", version: "1.0.0" };

describe("the model-state binder with resolveSettingsPins", () => {
  const problems: { modelId: string; missing: readonly PackPin[] }[] = [];
  const onProblem = (modelId: string, resolved: ResolvedModelPacks) => problems.push({ modelId, missing: resolved.missing });
  beforeEach(() => {
    problems.length = 0;
  });

  it("resolves a settings-only pin of a listed add-on to that add-on", () => {
    const bind = createModelStateBinder(() => [LISTED], { resolveSettingsPins: true, onProblem });
    const set = bind(pinned("sp-listed", [PIN]));
    expect(set?.has("zsp")).toBe(true);
    expect(set?.rowsByPack(PACK_READ_POINT).flatMap((r) => r.rows.map((row) => row.id))).toContain("zsp.answer");
    expect(problems).toEqual([]);
  });

  it("leaves out a pin the host doesn't list, and another version of a listed one, saying which", () => {
    const bind = createModelStateBinder(() => [LISTED], { resolveSettingsPins: true, onProblem });
    const unlisted = bind(pinned("sp-unlisted", [{ id: "zother", version: "1.0.0" }]));
    const wrong = bind(pinned("sp-wrong", [{ id: "zsp", version: "0.9.0" }]));
    expect(unlisted?.has("zother")).toBe(false);
    expect(wrong?.has("zsp")).toBe(false);
    expect(problems).toEqual([
      { modelId: "sp-unlisted", missing: [{ id: "zother", version: "1.0.0" }] },
      { modelId: "sp-wrong", missing: [{ id: "zsp", version: "0.9.0" }] },
    ]);
  });

  it("says nothing about a model with no pins, so a host's binding by id stays in force", () => {
    const bind = createModelStateBinder(() => [LISTED], { resolveSettingsPins: true, onProblem });
    expect(bind(pinned("sp-none", []))).toBeNull();
  });

  it("without the option, says nothing about a settings-only pin (the default for hosts that bind by id)", () => {
    const bind = createModelStateBinder(() => [LISTED], { onProblem });
    expect(bind(pinned("sp-default", [PIN]))).toBeNull();
  });

  it("through installModelSetupHost: the pinned model's state resolves to the add-on; the undo restores the id binding", () => {
    const byId = PackSet.create([]);
    bindModelPacks("sp-host", byId);
    try {
      const undo = installModelSetupHost(() => [LISTED], { resolveSettingsPins: true, onProblem });
      try {
        expect(modelStatePackSet(pinned("sp-host", [PIN]))?.has("zsp")).toBe(true);
        expect(modelStatePackSet(pinned("sp-host", [{ ...PIN, version: "2.0.0" }]))?.has("zsp")).toBe(false);
      } finally {
        undo();
      }
      expect(modelStatePackSet(pinned("sp-host", [PIN]))).toBe(byId);
    } finally {
      unbindModelPacks("sp-host");
    }
  });
});
