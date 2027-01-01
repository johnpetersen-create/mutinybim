import type { Vec2 } from "@permitzip/bim-kernel";
import { GEOTECH_COMMAND } from "./ids";
import type { BoringLog } from "./log";

/** Command builders for scripts. Each returns a plain command; the add-on checks it when it runs. */
export const geotechKit = {
  /** A boring at `position` (the collar in plan, model mm), with its log as written. */
  placeBoring(input: { readonly id: string; readonly levelId: string; readonly position: Vec2; readonly log: BoringLog }) {
    return { ...input, type: GEOTECH_COMMAND.placeBoring } as const;
  },
  /** The whole log of a boring already in the model, corrected. It keeps its position. */
  reviseBoring(input: { readonly id: string; readonly log: BoringLog }) {
    return { ...input, type: GEOTECH_COMMAND.reviseBoring } as const;
  },
};

type GeotechCommand = ReturnType<(typeof geotechKit)[keyof typeof geotechKit]>;
type GeotechCommandByType = { [C in GeotechCommand as C["type"]]: C };
declare module "@permitzip/bim-kernel/commands" {
  interface PackCommandTypes extends GeotechCommandByType {}
}
