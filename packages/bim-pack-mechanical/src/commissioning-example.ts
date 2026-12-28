// SPDX-License-Identifier: Apache-2.0
import type { CommissioningTemplate } from "@permitzip/bim-kernel";

/** Illustrative steps for the M-710 worked example. Project teams supply their own criteria. */
export const SHOWCASE_FAN_CHECKLIST: CommissioningTemplate = {
  id: "showcase.fan-functional",
  label: "Fan functional checklist",
  applies: { categories: ["mechanical_equipment"], families: ["Exhaust fan, inline cabinet", "Supply fan, cabinet"] },
  steps: [
    { key: "installed", text: "Installed, supports and isolation in place" },
    { key: "duct", text: "Duct connections complete", when: [{ connector: "duct" }] },
    { key: "rotation", text: "Rotation correct on bump start", when: [{ connector: "electrical", systemKind: "power" }] },
    { key: "voltage", text: "Supply voltage matches the motor", when: [{ connector: "electrical", systemKind: "power" }], target: { param: "voltage", unit: "V" } },
    { key: "airflow", text: "Airflow at design", target: { param: ["airflow", "exhaust_cfm"], unit: "cfm" } },
    { key: "static", text: "External static pressure at design", target: { param: "static_pressure", unit: "in_wc" } },
    { key: "proof", text: "Fan proof reported to controls", when: [{ connector: "electrical", systemKind: "electrical.controls" }] },
  ],
};
