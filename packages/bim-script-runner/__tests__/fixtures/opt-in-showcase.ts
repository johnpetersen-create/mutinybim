import { PACK_READ_POINT, activePackSet, contribute, definePack } from "@permitzip/bim-pack/runtime";
import { addOnPack as readPack } from "./opt-in-addon";

export const addOnPack = definePack(readPack.manifest, [
  ...readPack.contributions,
  contribute(PACK_READ_POINT, [{
    id: "optintest.showcase_commands", label: "Opt-in test sheet",
    run(model, input) {
      const levelId = (input as { levelId?: string }).levelId;
      if (!levelId || model.elements[levelId]?.kind !== "level" || !activePackSet().has("optintest")) {
        return { refused: "Pass a Showcase level and enable Opt-in test." };
      }
      return { commands: [{ type: "create_sheet", sheetId: "optintest-sheet", number: "OPT-101", name: "Opt-in sheet" }] };
    },
  }]),
]);
