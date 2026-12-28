// SPDX-License-Identifier: Apache-2.0
import { asElementId, elementsOfKind, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import type { StagedUnitResult, UnitControlId } from "@permitzip/bim-pack-thermal";

/** The `staged-unit-run` example with changes its two test files share. */
export const STAGED_UNIT = "RTU-S1";

export const change = (model: ModelState, edit: (e: BimElement) => BimElement | null): ModelState => ({
  ...model, elements: Object.fromEntries(Object.entries(model.elements).flatMap(([id, e]) => { const next = edit(e); return next ? [[id, next] as const] : []; })),
});

/** The unit's control settings by purpose: a new value, or null for a setting nobody states. */
export const withSettings = (model: ModelState, settings: Partial<Record<UnitControlId, string | null>>): ModelState =>
  change(model, (e) => {
    if (String(e.kind) !== "mechanical.control_point") return e;
    const { values } = e as unknown as { readonly values: Readonly<Record<string, unknown>> };
    const value = settings[String(values["mechanical.point_purpose"]) as UnitControlId];
    return value === undefined ? e : value === null ? null : ({ ...e, values: { ...values, "mechanical.point_setpoint": value } } as unknown as BimElement);
  });

type Section = { readonly role?: string; readonly order?: number; readonly params?: Readonly<Record<string, unknown>> };
type Definition = { readonly scheduleKey?: string; readonly typeValues?: Readonly<Record<string, unknown>>; readonly curves?: Readonly<Record<string, unknown>>; readonly sections?: readonly Section[] };
/** The unit's part type, edited. */
export const withType = (model: ModelState, edit: (definition: Definition) => Definition): ModelState =>
  change(model, (e) => (e.kind === "part_type" && String(e.id) === "example.staged-rtu" ? ({ ...e, definition: edit(e.definition as unknown as Definition) } as unknown as BimElement) : e));

/** A unit that dries with both compressors only: its table has no subcooling or hot gas reheat at stage 1. */
export const driesAtStage2 = (model: ModelState): ModelState =>
  withType(model, (d) => ({ ...d, curves: Object.fromEntries(Object.entries(d.curves ?? {}).filter(([id]) => !/^(subcooling|hot_gas_reheat)_.*_stage_1$/.test(id))) }));

/**
 * With a wall module in the meeting room (S101) on the unit's own controller. Its type has a temperature and a
 * humidity section, and doesn't say "thermostat". Without it the office, the larger room, runs the unit.
 */
export function withRoomSensor(model: ModelState): ModelState {
  const unit = elementsOfKind(model.elements, "part").find((p) => p.mark === STAGED_UNIT);
  if (!unit) throw new Error(`the model has no ${STAGED_UNIT}`);
  const reads = (kind: string, order: number) => ({ id: kind, name: kind, role: "sensor", order, params: { sensor_kind: kind } });
  const base = { version: 1, authoredRev: {} };
  const added = [
    {
      ...base, id: "test.wall-module", kind: "part_type",
      definition: { familyName: "Wall module", typeName: "Sample", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], geometry: [], symbol: [], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "1" }, sections: [reads("temperature", 0), reads("humidity", 1)] },
    },
    // 10 ft and 15 ft into the building, which starts at 3,400 ft and 1,400 ft.
    { ...base, id: "ts-1", kind: "part", typeId: "test.wall-module", levelId: unit.levelId, position: { x: 3410 * 304.8, y: 1415 * 304.8 }, offsetMm: 1500, rotationDeg: 0, mark: "TS-1", values: {} },
    {
      ...base, id: "wire-ts-1", kind: "service_link", trade: "mechanical", adapter: "controls", role: "branch",
      source: { elementId: unit.id, port: "controls", positions: [] }, members: [{ elementId: asElementId("ts-1"), connector: "controls" }], description: "", design: { mechanical: { kind: "control" } },
    },
  ] as unknown as readonly BimElement[];
  return { ...model, elements: { ...model.elements, ...Object.fromEntries(added.map((e) => [e.id, e])) } };
}

/** A day of a staged run, by the start of its name. */
export function dayOf(units: readonly StagedUnitResult[], name: string): StagedUnitResult {
  const found = units.find((u) => u.designDay.startsWith(name));
  if (!found) throw new Error(`the run has no ${name} day`);
  return found;
}
