import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { PID_VALUE } from "./ids";

const DEVICES = ["mep.equipment", "mep.mechanical_equipment", "mep.pipe_accessory", "mep.plumbing_fixture", "gen.generic_model"];

/** What a P&ID reads that a device or a pipe has no other field for. Typed once, on the device itself. */
export const PID_PARAMETERS: PackParameterSet = {
  id: "pid.values",
  label: "P&ID",
  parameters: [
    { key: PID_VALUE.drawnOn, label: "Drawn on P&ID", classes: DEVICES, valueType: "text", maxLength: 60, group: "P&ID", description: "The P&ID this device belongs on: its name, or its sheet's number. The P&ID lists devices that name it and aren't placed yet." },
    { key: PID_VALUE.normalPosition, label: "Normal position", classes: DEVICES, valueType: "choice", choices: ["Open", "Closed"], group: "P&ID", description: "How this valve stands in normal running. A normally closed valve draws black, with NC after its tag." },
    { key: PID_VALUE.lineNumber, label: "Line number", classes: ["mep.pipe"], valueType: "text", maxLength: 60, group: "P&ID", description: "The line this piece of pipe belongs to. The P&ID prints the line's sizes from every piece that carries its number." },
  ],
};
