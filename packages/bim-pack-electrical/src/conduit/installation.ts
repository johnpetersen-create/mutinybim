// SPDX-License-Identifier: Apache-2.0
import type { PackParameterSet } from "@permitzip/bim-kernel";

export const RACEWAY_GRADE = "electrical.raceway_grade";
export const PVC_SCHEDULE = "electrical.pvc_schedule";

/** Physical facts belong to the segment, even where several feeders share it. */
export const RACEWAY_INSTALLATION: PackParameterSet = {
  id: "electrical.raceway_installation",
  label: "Raceway installation",
  parameters: [
    {
      key: RACEWAY_GRADE, label: "Raceway grade", group: "Electrical", classes: ["mep.conduit"],
      valueType: "choice", choices: ["above", "below"],
      description: "Declare the whole segment above or below grade. Split at grade changes. Recheck this choice after moving the run.",
    },
    {
      key: PVC_SCHEDULE, label: "PVC schedule", group: "Electrical", classes: ["mep.conduit"],
      valueType: "choice", choices: ["40", "80"],
      description: "Declare the schedule of this PVC conduit. Leave blank for other materials or an unknown schedule.",
    },
  ],
};
