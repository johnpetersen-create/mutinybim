/**
 * `@permitzip/bim-first-party/add-on-preview`: an add-on's own Showcase sheet on a one-level model.
 * Same commands and checks as the full Showcase, without building the campus around them.
 */
import { DEFAULT_SETTINGS, asRevision, executeCommand, unitSystemOf, withUpgradePolicy, type Command, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { PACK_READ_POINT, PackSet, type Pack } from "@permitzip/bim-kernel/packs";
import { installFirstPartyAddOns } from "../index";
import { addPackSheets } from "./add-on-sheets";

const PREVIEW_ACTOR = { actorId: "add-on-preview", actor: { id: "add-on-preview", name: "Add-on preview", kind: "human" as const } };

function run(model: ModelState, commands: readonly Command[]): ModelState {
  let current = model;
  for (const command of commands) {
    const result = executeCommand(current, command, PREVIEW_ACTOR);
    if (!result.ok) throw new Error(`add-on preview, ${command.type}: ${result.error.message}`);
    current = { ...result.model, revision: asRevision(current.revision + 1) };
  }
  return current;
}

/**
 * A model holding one level, `L1`, plus whatever each pack's `<packId>.showcase_commands` adds.
 * For looking at an add-on's sheet while you work on it. Commands that rely on other Showcase
 * elements fail here; use `createShowcaseDemoModel` for those.
 */
export function createAddOnPreviewModel(modelId: string, options: { optIn: readonly Pack[]; unitSystem?: UnitSystem }): ModelState {
  if (!Array.isArray(options?.optIn) || options.optIn.length === 0 || options.optIn.some((pack: Pack) => !pack?.manifest || !Array.isArray(pack.contributions))) {
    throw new Error("add-on preview: pass one or more add-on pack objects in optIn.");
  }
  if (options.unitSystem !== undefined && options.unitSystem !== "imperial" && options.unitSystem !== "metric") {
    throw new Error('add-on preview: choose "imperial" or "metric" for unitSystem.');
  }
  installFirstPartyAddOns();
  const offered = PackSet.create(options.optIn).rowsByPack(PACK_READ_POINT);
  for (const { manifest: { id } } of options.optIn) {
    if (!offered.some(({ packId, rows }) => packId === id && rows.some((row) => row.id === `${id}.showcase_commands`))) {
      throw new Error(`add-on preview: ${id} has no ${id}.showcase_commands read, so there is nothing to preview.`);
    }
  }
  return withUpgradePolicy(
    () => true,
    () => {
      const empty: ModelState = { modelId, revision: asRevision(0), elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS } };
      const level = run(empty, [{ type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }]);
      const model = options.unitSystem && options.unitSystem !== unitSystemOf(level)
        ? run(level, [{ type: "set_model_unit_system", unitSystem: options.unitSystem, expected: unitSystemOf(level) }])
        : level;
      return addPackSheets(model, options.optIn, run);
    },
  );
}
