import { COMMAND_POINT, contribute, definePack, DIAGRAM_GRAPH_POINT, DIAGRAM_LAYOUT_POINT, ELEMENT_KIND_POINT, LINT_RULE_POINT, PACK_READ_POINT, PARAMETER_SET_POINT, type Pack } from "@permitzip/bim-pack/runtime";
import { PACK_ID, PACK_VERSION } from "./ids";
import { PID_GRAPH, PID_LAYOUT } from "./layout";
import { PID_PARAMETERS } from "./parameters";
import { PID_READS } from "./reads";
import { PID_KIND_ROWS, PLACE_COMMAND } from "./records";
import { PID_RULES } from "./rules";

export const PID_PACK: Pack = definePack(
  {
    id: PACK_ID,
    name: "P&IDs",
    version: PACK_VERSION,
    kernel: "^1.43.0",
    description: "Live piping and instrument diagrams: tags, sizes and normal positions come from the model (unofficial, opt-in).",
  },
  [
    contribute(PARAMETER_SET_POINT, [PID_PARAMETERS]),
    contribute(ELEMENT_KIND_POINT, PID_KIND_ROWS),
    contribute(COMMAND_POINT, [PLACE_COMMAND]),
    contribute(DIAGRAM_GRAPH_POINT, [PID_GRAPH]),
    contribute(DIAGRAM_LAYOUT_POINT, [PID_LAYOUT]),
    contribute(LINT_RULE_POINT, PID_RULES),
    contribute(PACK_READ_POINT, PID_READS),
  ],
);
