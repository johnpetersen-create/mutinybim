/**
 * @jest-environment node
 *
 * #447, slice 2: the model server reads the same opt-in add-on list as the
 * script runner (`MUTINYBIM_OPT_IN_ADDONS`, checked by the shared reader in
 * `@permitzip/bim-kernel/packs`), refuses to start on a wrong list or one
 * that differs from the runner's inventory, and a listed add-on stays
 * available, not on: a served model that doesn't pin it is unchanged.
 * No database: `opt-in.ts` and `packs.ts` reach no Postgres.
 */
import { DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { OPT_IN_ADDONS_ENV, OPT_IN_INVENTORY_FILE, activePackSet, definePack, unbindModelPacks, withModelPacks, type OptInAddOn } from "@permitzip/bim-kernel/packs";
import { CLASS_POINT, LIBRARY_ROWS_POINT, PART_TYPE_POINT, TAG_STYLE_PRESET_POINT } from "@permitzip/bim-pack/runtime";
import { FIRST_PARTY_ADDONS } from "@permitzip/bim-first-party";
import { PLANTER_PACK } from "@permitzip/bim-pack-tutorial";
import { OPT_IN_INVENTORY_ENV, inventoryPath, loadOptInAddOns } from "../opt-in";
import { bindServedModelState, installedPacks, setInstalledPacks } from "../packs";

const TUTORIAL = "@permitzip/bim-pack-tutorial";
const GARDEN: OptInAddOn = { package: TUTORIAL, id: PLANTER_PACK.manifest.id, version: PLANTER_PACK.manifest.version };
const env = (list: string, inventory?: string) => ({ [OPT_IN_ADDONS_ENV]: list, ...(inventory === undefined ? {} : { [OPT_IN_INVENTORY_ENV]: inventory }) });
const files = (byPath: Record<string, string>) => async (path: string) => {
  const text = byPath[path];
  if (text === undefined) throw new Error(`ENOENT: ${path}`);
  return text;
};
const quiet = { log: () => undefined };

describe("the model server's opt-in list", () => {
  it("is empty without the variable, and compares nothing", async () => {
    const log = jest.fn();
    await expect(loadOptInAddOns({}, { log })).resolves.toEqual({ packs: [], carried: [], comparedWith: null });
    expect(log).not.toHaveBeenCalled();
  });

  it("loads each listed package's addOnPack, and says when no runner list was named", async () => {
    const log = jest.fn();
    const loaded = await loadOptInAddOns(env(` ${TUTORIAL} , ${TUTORIAL}`), { log });
    expect(loaded.packs).toEqual([PLANTER_PACK]);
    expect(loaded.carried).toEqual([GARDEN]);
    expect(loaded.comparedWith).toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining(`set ${OPT_IN_INVENTORY_ENV}`));
  });

  it("refuses a list that isn't package names", async () => {
    await expect(loadOptInAddOns(env("../escape"), quiet)).rejects.toThrow(`[config] ${OPT_IN_ADDONS_ENV} lists add-on packages by name, separated by commas. Not a package name: ../escape.`);
  });

  it("refuses, naming each, a module that throws, has no add-on, is first-party or reuses an id", async () => {
    const first = FIRST_PARTY_ADDONS[0]!;
    const modules: Record<string, unknown> = {
      b: { notAPack: true },
      c: { addOnPack: first },
      d: { addOnPack: definePack({ id: first.manifest.id, name: "Clash", version: "1.0.0", kernel: "^1.0.0" }, []) },
      e: { addOnPack: definePack({ id: "garden", name: "Other garden", version: "9.0.0", kernel: "^1.0.0" }, []) },
    };
    const importModule = async (name: string) => {
      if (name === TUTORIAL) return { addOnPack: PLANTER_PACK };
      if (name === "a") throw new Error("boom");
      return modules[name];
    };
    await expect(loadOptInAddOns(env(`${TUTORIAL},a,b,c,d,e`), { importModule, ...quiet })).rejects.toThrow(
      `[config] the model server's opt-in add-on list (${OPT_IN_ADDONS_ENV}) is wrong: a threw while loading (boom); b has no add-on (its package needs an addOnPack export); c's add-on ${first.manifest.id} is first-party, and every host already carries it; d's add-on uses the id ${first.manifest.id}, which a first-party add-on has; e's add-on uses the id garden, as ${TUTORIAL} does`,
    );
  });
});

describe("the drift check against the script runner's inventory", () => {
  const dir = "/usr/local/lib/mutinybim/script-runner";
  const file = `${dir}/${OPT_IN_INVENTORY_FILE}`;
  const inventory = (entries: readonly OptInAddOn[]) => `${JSON.stringify(entries, null, 2)}\n`;

  it("names the inventory by folder or file", () => {
    expect(inventoryPath(dir)).toBe(file);
    expect(inventoryPath(file)).toBe(file);
  });

  it("starts when the runner carries the same add-ons", async () => {
    const loaded = await loadOptInAddOns(env(TUTORIAL, dir), { readText: files({ [file]: inventory([GARDEN]) }), ...quiet });
    expect(loaded.comparedWith).toBe(file);
    expect(loaded.carried).toEqual([GARDEN]);
  });

  it("refuses another version, another package, an add-on only the runner carries, or one only the server carries", async () => {
    await expect(loadOptInAddOns(env(TUTORIAL, dir), { readText: files({ [file]: inventory([{ ...GARDEN, version: "0.2.0" }]) }), ...quiet })).rejects.toThrow(
      `[config] the model server's opt-in add-ons don't match the script runner's (${file}): the model server carries garden ${GARDEN.version} (${TUTORIAL}) and the script runner carries garden 0.2.0 (${TUTORIAL}). Build both from the same ${OPT_IN_ADDONS_ENV}.`,
    );
    await expect(loadOptInAddOns(env(TUTORIAL, dir), { readText: files({ [file]: inventory([{ ...GARDEN, package: "@acme/garden" }]) }), ...quiet })).rejects.toThrow("and the script runner carries garden");
    await expect(loadOptInAddOns(env("", file), { readText: files({ [file]: inventory([GARDEN]) }), ...quiet })).rejects.toThrow(`the script runner carries garden ${GARDEN.version} (${TUTORIAL}) and the model server doesn't`);
    await expect(loadOptInAddOns(env(TUTORIAL, dir), { readText: files({ [file]: inventory([]) }), ...quiet })).rejects.toThrow(`the model server carries garden ${GARDEN.version} (${TUTORIAL}) and the script runner doesn't`);
  });

  it("refuses an inventory it can't read", async () => {
    await expect(loadOptInAddOns(env(TUTORIAL, dir), { readText: files({}), ...quiet })).rejects.toThrow(`[config] ${OPT_IN_INVENTORY_ENV} names ${file}, which can't be read as the script runner's opt-in list (ENOENT`);
    await expect(loadOptInAddOns(env(TUTORIAL, dir), { readText: files({ [file]: '{"id":"garden"}' }), ...quiet })).rejects.toThrow(`${OPT_IN_INVENTORY_FILE} isn't a list of { package, id, version }`);
  });
});

describe("available, not on (negative control)", () => {
  const model = (modelId: string, packs?: ModelState["settings"]["packs"]): Pick<ModelState, "modelId" | "settings" | "elements" | "connections"> => ({ modelId, settings: packs ? { ...DEFAULT_SETTINGS, packs } : DEFAULT_SETTINGS, elements: {}, connections: [] });
  // Every point a first-party or the listed add-on contributes to: classes, kinds, lint rules, schedule providers, templates and the rest.
  const points = [...new Set([...FIRST_PARTY_ADDONS, PLANTER_PACK].flatMap((p) => p.contributions.map((c) => c.pointId)))].map((id) => ({ id }));
  const view = (modelId: string) =>
    withModelPacks(modelId, () => {
      const set = activePackSet();
      return {
        pins: set.pins(),
        garden: set.has("garden"),
        contributors: points.map((p) => [p.id, set.contributors(p).map((c) => c.packId)] as const),
        items: [set.packItems(CLASS_POINT), set.packItems(PART_TYPE_POINT), set.packItems(LIBRARY_ROWS_POINT), set.packItems(TAG_STYLE_PRESET_POINT)].map((found) => found.length),
      };
    });

  afterEach(() => {
    setInstalledPacks([]);
    for (const id of ["oi-baseline", "oi-unpinned", "oi-pinned"]) unbindModelPacks(id);
  });

  it("leaves a model that doesn't pin the listed add-on as it was without the list, and gives it to one that does", async () => {
    bindServedModelState(model("oi-baseline"));
    const baseline = view("oi-baseline");

    setInstalledPacks((await loadOptInAddOns(env(TUTORIAL), quiet)).packs);
    expect(installedPacks()).toEqual([PLANTER_PACK]);
    bindServedModelState(model("oi-unpinned"));
    expect(view("oi-unpinned")).toEqual(baseline);
    expect(baseline.garden).toBe(false);
    expect(baseline.contributors.every(([, ids]) => !ids.includes("garden"))).toBe(true);

    bindServedModelState(model("oi-pinned", [{ id: GARDEN.id, version: GARDEN.version }]));
    const pinned = view("oi-pinned");
    expect(pinned.garden).toBe(true);
    expect(pinned.pins).toEqual([{ id: GARDEN.id, version: GARDEN.version }]);
    expect(pinned.contributors.find(([id]) => id === CLASS_POINT.id)?.[1]).toContain("garden");
  });
});
