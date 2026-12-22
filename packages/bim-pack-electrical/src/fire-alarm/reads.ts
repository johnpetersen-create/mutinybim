import { z } from "zod";
import { elementsOfKind, type ModelState } from "@permitzip/bim-kernel";
import type { PackReadScope } from "@permitzip/bim-kernel/packs";
import type { ElectricalPackRead } from "../agent-tools";
import { fireAlarmRoleOf, fireAlarmCircuits } from "./model";
import { FIRE_ALARM_BATTERY_METHOD, FIRE_ALARM_LOAD_NOTE, FIRE_ALARM_VOLTAGE_DROP_METHOD, fireAlarmBatteryCapacity, fireAlarmPanelLoads, fireAlarmVoltageDrop } from "./power";

/**
 * The fire-alarm power reads, for scripts: `ctx.read("fire_alarm.loads")`,
 * `ctx.read("fire_alarm.voltage_drop", ...)` and `ctx.read("fire_alarm.battery", ...)`.
 * They read declared data only and never edit the model.
 */

const KINDS = ["part", "part_type", "service_link"] as const;
const num = (what: string) => z.number().finite().describe(what);

const LOADS_INPUT = z.object({ panel: z.string().min(1).max(200).optional().describe("One fire-alarm panel (mark or id); absent: every panel.") }).strict();
const DROP_INPUT = z.object({
  circuit: z.string().min(1).max(200).describe("A fire-alarm circuit id."),
  state: z.enum(["standby", "alarm"]).describe("Which declared current to carry."),
  supplyV: num("Voltage at the panel end, volts.").positive(),
  lengthFt: num("One-way length from the panel to the farthest device, feet.").nonnegative(),
  ohmPerKft: num("The conductor's DC resistance, ohms per 1000 ft.").nonnegative(),
}).strict();
const BATTERY_INPUT = z.object({
  panel: z.string().min(1).max(200).describe("A fire-alarm panel (mark or id)."),
  standbyHours: num("Hours on battery before an alarm, as the project states it.").nonnegative(),
  alarmHours: num("Hours carrying the alarm load, as the project states it.").nonnegative(),
  margin: num("A multiplier of 1 or more; 1 means none.").min(1),
}).strict();

const issues = (error: z.ZodError) => ({ refused: error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") });

function missingKinds(scope: PackReadScope | undefined): string | null {
  const missing = scope ? KINDS.filter((k) => !scope.holdsAll(k)) : [];
  return missing.length === 0 ? null : `Fire-alarm loads follow every circuit and device, and this script's reads don't bring every ${missing.join(", ")}. Add them to reads.kinds, or read the whole model.`;
}

/** An exact id wins. Marks are not unique, so never take the first match. */
function panelKey(elements: ModelState["elements"], key: string): string | null {
  const exact = elements[key];
  if (exact?.kind === "part" && fireAlarmRoleOf(elements, exact) === "panel") return exact.id;
  const k = key.trim().toLowerCase();
  if (!k) return null;
  const hits = elementsOfKind(elements, "part").filter((el) => el.mark.trim().toLowerCase() === k && fireAlarmRoleOf(elements, el) === "panel");
  return hits.length === 1 ? hits[0]?.id ?? null : null;
}

export const FIRE_ALARM_READS: readonly ElectricalPackRead[] = [
  {
    id: "fire_alarm.loads",
    label: "Fire-alarm circuit and panel loads from the currents each part declares; incomplete where a part states none",
    run(model, input, scope) {
      const parsed = LOADS_INPUT.safeParse(input ?? {});
      if (!parsed.success) return issues(parsed.error);
      const gap = missingKinds(scope);
      if (gap) return { refused: gap };
      const els = model.elements;
      const key = parsed.data.panel;
      const id = key === undefined ? null : panelKey(els, key);
      if (key !== undefined && id === null) return { refused: `No unique fire-alarm panel "${key}". Use its exact ID.` };
      const all = fireAlarmPanelLoads(els);
      const panels = all.filter((p) => id === null || p.panelId === id);
      const known = new Set(all.map((p) => p.panelId));
      const unassigned = fireAlarmCircuits(els).filter((c) => !known.has(c.source.elementId)).map((c) => c.id);
      return { note: FIRE_ALARM_LOAD_NOTE, panels, circuitsWithoutPanel: id === null ? unassigned : [] };
    },
  },
  {
    id: "fire_alarm.voltage_drop",
    label: "DC voltage drop to the far end of one fire-alarm circuit, from a stated supply voltage, length and conductor resistance",
    run(model, input, scope) {
      const parsed = DROP_INPUT.safeParse(input);
      if (!parsed.success) return issues(parsed.error);
      const gap = missingKinds(scope);
      if (gap) return { refused: gap };
      const { circuit, ...rest } = parsed.data;
      return fireAlarmVoltageDrop(model.elements, { circuitId: circuit, ...rest });
    },
  },
  {
    id: "fire_alarm.battery",
    label: "Battery amp-hours a fire-alarm panel's declared load needs for stated standby and alarm hours and margin",
    run(model, input, scope) {
      const parsed = BATTERY_INPUT.safeParse(input);
      if (!parsed.success) return issues(parsed.error);
      const gap = missingKinds(scope);
      if (gap) return { refused: gap };
      const id = panelKey(model.elements, parsed.data.panel);
      if (id === null) return { refused: `No unique fire-alarm panel "${parsed.data.panel}". Use its exact ID.` };
      const { panel: _panel, ...rest } = parsed.data;
      return fireAlarmBatteryCapacity(model.elements, { panelId: id, ...rest });
    },
  },
];

export { FIRE_ALARM_BATTERY_METHOD, FIRE_ALARM_VOLTAGE_DROP_METHOD };
