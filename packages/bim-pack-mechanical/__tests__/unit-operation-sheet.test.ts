// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * The control settings a sequence of operation gives a unit's operating model,
 * read from its control points in the units they are written in, and the sheet
 * that prints the model.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { asElementId, type ModelState, type PartInstance, type PartTypeElement } from "@permitzip/bim-kernel";
import { compileModelToEpJson, DEHUMIDIFICATION_SETPOINT_PARAM, unitControlDef, unitOperatingModel, type EpJsonObjects, type UnitControlId } from "@permitzip/bim-pack-thermal";
import { measureIn } from "@permitzip/bim-units";
import { drawOperation } from "../src/automation/drawing-operation";
import { Drawing } from "../src/automation/drawing-paper";
import { POINT } from "../src/controls/points";
import { unitPointsOf } from "../src/sequence/unit";
import { readSetpoint } from "../src/sequence/control-settings";
import { plainNumber, setpointIn } from "../src/sequence/setpoint-number";

const reading = (id: UnitControlId, setpoint: string, units = ""): number | string => {
  const def = unitControlDef(id)!;
  const value = readSetpoint({ setpoint, units }, def);
  return typeof value === "string" ? value : Math.round(measureIn(value, def.unit) * 1000) / 1000;
};

describe("a control point's setpoint as a setting", () => {
  it("reads the unit written with the number, then the point's own, then the one the setting prints in", () => {
    expect(reading("cooling.stage_2_delay", "5 min", "s")).toBe(300);
    expect(reading("cooling.stage_2_delay", "300", "s")).toBe(300);
    expect(reading("cooling.stage_2_delay", "300")).toBe(300);
    expect(reading("space.humidity_setpoint", "60", "% RH")).toBe(60);
    expect(reading("space.humidity_setpoint", "60% RH")).toBe(60);
    expect(reading("economizer.high_limit", "65", "°F")).toBe(65);
    // A temperature and a difference between temperatures convert differently.
    expect(reading("economizer.high_limit", "20", "°C")).toBe(68);
  });

  it("refuses broken grouping with separate or embedded units and preserves valid numbers", () => {
    for (const text of ["5,,5", "5,5", "55,"]) {
      expect(reading("space.humidity_setpoint", text, "% RH")).toMatch(/can't be read/);
      expect(reading("space.humidity_setpoint", text + "% RH")).toMatch(/can't be read/);
    }
    expect(reading("space.humidity_setpoint", "55.5", "% RH")).toBe(55.5);
    expect(reading("cooling.stage_2_delay", "1,200", "s")).toBe(1200);
    expect(reading("economizer.high_limit", "65")).toBe(65);
  });

  it("says what is written when it isn't a value, and doesn't guess", () => {
    expect(reading("cooling.minimum_off", "soon")).toBe(`is "soon", which can't be read as a duration`);
    expect(reading("cooling.minimum_off", "5", "°F")).toMatch(/^is "5" °F, which can't be read as a duration$/);
  });
});

describe("commas in a setpoint", () => {
  const MALFORMED = ["5,,5", "5,5", "1,20", "12,34,567", ",5", "5,", "1,2000", "0,500"];

  it("reads plain decimals and proper groups of three", () => {
    expect(["55", "55.5", ".5", "-4", "1,200", "12,500.5", "1,234,567"].map(plainNumber)).toEqual([55, 55.5, 0.5, -4, 1200, 12500.5, 1234567]);
    expect(setpointIn("1,200", "CFM")).toBe(1200);
    expect(setpointIn("1,200 cfm", "CFM")).toBe(1200);
    expect(reading("space.humidity_setpoint", "55.5", "% RH")).toBe(55.5);
  });

  it.each(MALFORMED)("refuses %s, bare or with a unit, and says why", (text) => {
    const why = "which can't be read as a number: commas only group thousands, as in 1,200.5";
    expect(plainNumber(text)).toBeNull();
    expect(setpointIn(text, "CFM")).toBe(`is "${text}", ${why}`);
    expect(setpointIn(`${text} ppm`, "ppm")).toBe(`is "${text} ppm", ${why}`);
    expect(reading("space.humidity_setpoint", text, "% RH")).toBe(`is "${text}", ${why}`);
    expect(reading("space.humidity_setpoint", `${text} % RH`)).toBe(`is "${text} % RH", ${why}`);
    expect(reading("cooling.stage_2_delay", `${text} s`)).toBe(`is "${text} s", ${why}`);
  });
});

describe("RTU-81 on Showcase", () => {
  const showcase = withShowcaseFixture();
  it("prints its modes, settings, sources and what is missing", () => {
    installFirstPartyAddOns();
    const m = showcase();
    const { model, printed } = withModelStatePacks(m, () => {
      const model = unitOperatingModel(m.elements, "ba201-rtu")!;
      const p = new Drawing("operation");
      drawOperation(p, model);
      return { model, printed: p.items.flatMap((i) => (i.shape === "text" ? i.lines.map((l) => l.text) : [])).join("\n") };
    });
    expect(model.modes.map((x) => x.label)).toEqual([
      "Fan only", "Cooling, stage 1", "Cooling, stage 2", "Subcooling reheat, stage 2", "Hot gas reheat, stage 2", "Heating, stage 1", "Heating, stage 2",
    ]);
    for (const text of ["Hot gas reheat, stage 2", "1,100", "1,600", "ASSUMED", "60% RH", "65 °F"]) expect(printed).toContain(text);
    for (const g of model.gaps) expect(printed.replace(/\n/g, " ")).toContain(g.message.split(" ").slice(0, 6).join(" "));
    expect(printed).toContain("28 Btu/lb");
  });

  it("says which condition a table stops short of, and by how much", () => {
    installFirstPartyAddOns();
    const m = showcase();
    const unit = m.elements[asElementId("ba201-rtu")] as PartInstance;
    const type = m.elements[unit.typeId] as PartTypeElement;
    const typeValues = { ...type.definition.typeValues, cooling_stage_1_airflow_cfm: 600 };
    const low = { ...m, elements: { ...m.elements, [type.id]: { ...type, definition: { ...type.definition, typeValues } } } } as ModelState;
    const printed = withModelStatePacks(low, () => {
      const p = new Drawing("operation");
      drawOperation(p, unitOperatingModel(low.elements, unit.id)!);
      return p.items.flatMap((i) => (i.shape === "text" ? i.lines.map((l) => l.text) : [])).join(" ");
    });
    expect(printed).toMatch(/Stage 1: airflow 600 cfm is outside the published [\d,]+ to [\d,]+ cfm, [\d.]+% under the lowest/);
  });

  it("leaves reheat out of the EnergyPlus model when the only humidity setpoint has misplaced commas, and runs it when the text is a number", () => {
    installFirstPartyAddOns();
    const m = showcase();
    const unit = m.elements[asElementId("ba201-rtu")] as PartInstance;
    const type = m.elements[unit.typeId] as PartTypeElement;
    const point = unitPointsOf(m.elements, unit.id).byPurpose.get("space.humidity_setpoint")!.point;
    const drop = (values: object | undefined) => Object.fromEntries(Object.entries(values ?? {}).filter(([k]) => k !== DEHUMIDIFICATION_SETPOINT_PARAM));
    const run = (setpoint: string) => {
      const typed = m.elements[asElementId(point.id)]!;
      // The unit states no humidity of its own, so its sequence decides.
      const elements = {
        ...m.elements,
        [unit.id]: { ...unit, values: drop(unit.values) },
        [type.id]: { ...type, definition: { ...type.definition, typeValues: drop(type.definition.typeValues) } },
        [typed.id]: { ...typed, values: { ...(typed as { values?: object }).values, [POINT.setpoint]: setpoint } },
      } as ModelState["elements"];
      const model = { ...m, elements };
      return withModelStatePacks(m, () => {
        const out = compileModelToEpJson(model, { hvacMode: "auto" });
        return { row: out.hvacTopology!.equipment.find((e) => e.equipmentId === unit.id)!, humidistats: Object.keys((out.epJson as EpJsonObjects)["ZoneControl:Humidistat"] ?? {}).length, gaps: unitOperatingModel(elements, unit.id)!.gaps };
      });
    };
    const bad = run("5,,5");
    expect(bad.row.coolingTable!.dehumidification).toMatchObject({ simulated: false, setpointRhPct: null });
    expect(bad.gaps.find((g) => g.id === "space.humidity_setpoint")!.message).toContain(`is "5,,5", which can't be read as a number`);
    const good = run("55");
    expect(good.row.coolingTable!.dehumidification).toMatchObject({ simulated: true, setpointRhPct: 55 });
    expect(good.humidistats).toBe(bad.humidistats + 1);
  });
});
