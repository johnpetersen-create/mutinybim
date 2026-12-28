// SPDX-License-Identifier: Apache-2.0
import type { CommissioningTemplate } from "@permitzip/bim-kernel";

/** Illustrative steps for the M-710 worked example. Project teams supply their own criteria. */
export const SHOWCASE_PUMP_CHECKLIST: CommissioningTemplate = {
  id: "showcase.pump-functional",
  label: "Pump functional checklist",
  applies: { families: ["Recirculation pump", "Domestic water booster pump"] },
  steps: [
    { key: "installed", text: "Installed, isolation valves open, strainer clean" },
    { key: "rotation", text: "Rotation correct on bump start", when: [{ connector: "electrical" }] },
    { key: "flow", text: "Flow at design", target: { param: "pump_rated_gpm", unit: "gpm" } },
    { key: "head", text: "Head at design", target: { param: "pump_rated_head_ft", unit: "ft" } },
    { key: "shutoff", text: "Shutoff head on a closed valve", target: { param: "pump_shutoff_head_ft", unit: "ft" } },
    { key: "drive", text: "Drive speed at design", when: [{ param: "drive" }], target: { param: "drive_speed_pct" } },
  ],
};
