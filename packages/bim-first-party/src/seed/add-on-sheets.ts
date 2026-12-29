import { commandIssueMessage, commandSchema, installModelSetupHost, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PACK_READ_POINT, PackSet, WHOLE_MODEL_READ_SCOPE, isPackRefusal, withModelStatePacks, type Pack } from "@permitzip/bim-kernel/packs";

/** Pins the packs on the model, then applies each pack's own `<packId>.showcase_commands` through `run`. */
export function addPackSheets(
  model: ModelState,
  packs: readonly Pack[],
  run: (model: ModelState, commands: readonly Command[]) => ModelState,
): ModelState {
  const set = PackSet.create(packs);
  let current: ModelState = { ...model, settings: { ...model.settings, packs: set.pins() } };
  const restore = installModelSetupHost(() => packs, { resolveSettingsPins: true });
  try {
    return withModelStatePacks(current, () => {
      for (const { packId, rows } of set.rowsByPack(PACK_READ_POINT)) {
        if (!packs.some((p) => p.manifest.id === packId)) continue;
        const hook = rows.find((r) => r.id === `${packId}.showcase_commands`);
        if (!hook) continue;
        const answer = hook.run(current, { levelId: "L1" }, WHOLE_MODEL_READ_SCOPE);
        if (isPackRefusal(answer)) throw new Error(`${hook.id}: ${answer.refused}`);
        if (!answer || typeof answer !== "object" || !("commands" in answer) || !Array.isArray(answer.commands)) {
          throw new Error(`${hook.id}: return { commands } with an array of edits for the Showcase.`);
        }
        const commands = answer.commands.map((raw: unknown, index: number) => {
          const result = commandSchema.safeParse(raw);
          if (!result.success) throw new Error(`${hook.id}, command ${index + 1}: ${commandIssueMessage(result.error, raw)}`);
          return result.data;
        });
        current = run(current, commands);
      }
      return current;
    });
  } finally {
    restore();
  }
}
