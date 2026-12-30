/** `bim-pack-pid`: an unofficial, opt-in MutinyBIM add-on for live piping and instrument diagrams. */
export * from "./ids";
export { PID_PACK } from "./pack";
import { PID_PACK } from "./pack";
/** The add-on, under the name a host's opt-in list loads it by (`MUTINYBIM_OPT_IN_ADDONS`). */
export const addOnPack = PID_PACK;
export { pidStatus, type PidStatus } from "./pid";
export { MARKUP_FORMS, PID_FIELDS } from "./records";
export { PID_SYMBOLS, symbolFor, type PidSymbol } from "./symbols";
export { pidShowcaseCommands, PID_SHOWCASE } from "./showcase";
