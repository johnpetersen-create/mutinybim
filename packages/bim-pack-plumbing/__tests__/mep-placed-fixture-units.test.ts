/**
 * @jest-environment node
 *
 * Plumbing follow-ups (Nov 7): a water closet placed from the starter library
 * carries its fixture units at once, for the fixture schedule and for pipe
 * sizing, with no Connection types step: DFU 4 on its waste connector and
 * 5 WSFU on its cold water connector (the pack's WC-FT row). SC15 added the
 * adoption on placement; this pins the sizing side of it (the load the
 * drainage and Hunter water sizing read per connector).
 */
import { executeCommand, partConnectionTypeLoad, partConnectionTypeName, type ModelState, type PartInstance, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { resolvePlumbingField } from "../src/fields/plumbing";
import { partTypeSnapshots } from "../../bim-kernel/__tests__/fixtures/part-type-snapshots";
import { plumbingAdapter } from "../src/connections/plumbing/adapter";
import { fixtureConnectSources } from "../src/connect/fixtures";
import { fixtureLoad } from "../src/load-points/fixture-load";
import { isHeaterInlet, isHeaterOutlet, waterHeaterKind } from "../src/load-points/water-heater";
import { gasInputOf, gasSourceNode, isRegulatorPart } from "../src/routing/pipe/gas-zones";
import { pipeSystemReportOf } from "../src";
import { CLOSETS, starter, toiletRoom } from "./p15-fixtures";

describe("a placed water closet carries its fixture units straight away", () => {
  it("schedule fields and sizing loads read DFU 4 / WSFU 5 with no extra step", () => {
    const m = toiletRoom();
    const wc = m.head.elements["wc-1"] as PartInstance;
    expect(wc.kind).toBe("part");
    expect(resolvePlumbingField(m.head.elements, "wc-1", "load.dfu")?.value).toBe(4);
    expect(resolvePlumbingField(m.head.elements, "wc-1", "load.wsfu_total")?.value).toBe(5);
    expect(partConnectionTypeLoad(m.head.elements, wc, "sanitary")).toBe(4);
    expect(partConnectionTypeLoad(m.head.elements, wc, "domestic_cold_water")).toBe(5);
  });
});

it("removes and restores a shared fixture definition on a routed sanitary branch", () => {
  const m = toiletRoom();
  m.ok({ type: "connect_into", from: CLOSETS.map(elementId => ({ elementId, port: "w" })), into: "nearest", idPrefix: "drain" });
  const { missing, deleted, restored } = partTypeSnapshots(m.head, "wc-1");
  const total = ({ elements }: ModelState) => pipeSystemReportOf(elements, "sys-san");
  for (const wc of CLOSETS.map(id => m.part(id))) {
    for (const { elements } of [m.head, restored]) {
      expect(fixtureLoad(elements, wc, "w", "drainage", "sanitary")).toEqual({ value: 4, found: true });
      expect(fixtureLoad(elements, wc, "cw", "water", "domestic_cold_water")).toEqual({ value: 5, found: true });
    }
    for (const { elements } of [deleted, missing]) {
      expect(fixtureLoad(elements, wc, "w", "drainage", "sanitary")).toEqual({ value: 0, found: false });
      expect(fixtureLoad(elements, wc, "cw", "water", "domestic_cold_water")).toEqual({ value: 0, found: false });
      expect(partConnectionTypeName(elements, { typeId: wc.typeId, values: {} })).toBeNull();
      expect(partConnectionTypeName(elements, { typeId: wc.typeId, values: { connection_type: "WC-FT" } })).toBe("WC-FT");
    }
  }
  for (const model of [m.head, restored]) expect(total(model)).toMatchObject({ kind: "drainage", totalFixtureUnits: 16 });
  for (const model of [deleted, missing]) expect(total(model)).toMatchObject({ kind: "drainage", totalFixtureUnits: 0 });
});

it("does not carry hot water across a heater with no available type", () => {
  const m = toiletRoom();
  m.place("heater", starter("water-heater-tank"), 0, 0, 0, "WH-1");
  const { part, missing, deleted, restored } = partTypeSnapshots(m.head, "heater");
  const coupling = ({ elements }: ModelState) => [
    waterHeaterKind(elements, part), isHeaterInlet(elements, part, "cw"), isHeaterOutlet(elements, part, "hw"),
  ];
  for (const model of [m.head, restored]) expect(coupling(model)).toEqual(["tank", true, true]);
  for (const model of [deleted, missing]) expect(coupling(model)).toEqual([null, false, false]);
});

it("ignores soft-deleted plumbing types in plumbingAdapter, fixtureConnectSources, and gas helpers", () => {
  const m = toiletRoom();
  m.place("heater", starter("water-heater-tank"), 0, 0, 0, "WH-1");
  const heater = partTypeSnapshots(m.head, "heater");
  const wc = partTypeSnapshots(m.head, "wc-1");

  for (const model of [m.head, heater.restored]) {
    expect(plumbingAdapter.source(model.elements, heater.part)).not.toBeNull();
    expect(plumbingAdapter.connectors(model.elements, heater.part).length).toBeGreaterThan(0);
  }
  for (const model of [heater.deleted, heater.missing]) {
    expect(plumbingAdapter.source(model.elements, heater.part)).toBeNull();
    expect(plumbingAdapter.connectors(model.elements, heater.part)).toEqual([]);
    const res = executeCommand(model, { type: "create_service_link", linkId: "hw-link", sourceId: "heater", members: [{ elementId: "wc-1" }] });
    expect(res.ok).toBe(false);
  }
  for (const model of [m.head, wc.restored]) {
    expect(fixtureConnectSources(model.elements, ["wc-1"], "drain")).toEqual([{ elementId: "wc-1", port: "w" }]);
  }
  for (const model of [wc.deleted, wc.missing]) {
    expect(fixtureConnectSources(model.elements, ["wc-1"], "drain")).toEqual([]);
  }

  const gasReg: PartTypeDefinition = {
    familyName: "Gas Pressure Regulator",
    typeName: "Line Regulator",
    category: "pipe_accessory",
    typeParams: [{ name: "outlet_in_wc", label: "Outlet", kind: "number" }],
    typeValues: { outlet_in_wc: 7 },
    instanceParams: [],
    connectors: [
      { id: "in", label: "In", domain: "pipe", systemKind: "natural_gas", position: [-100, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 25.4, flowDirection: "in" },
      { id: "out", label: "Out", domain: "pipe", systemKind: "natural_gas", position: [100, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 25.4, flowDirection: "out" },
    ],
    geometry: [{ kind: "box", center: [0, 0, 0], size: [200, 100, 100] }],
    symbol: [{ kind: "rect", center: [0, 0], size: [200, 100] }],
    tagFields: ["mark"],
    source: { kind: "builtin", libraryVersion: "1.0.0" },
  };
  const gasApp: PartTypeDefinition = {
    ...gasReg,
    familyName: "Gas Furnace",
    typeName: "Furnace 100 MBH",
    category: "mechanical_equipment",
    typeParams: [{ name: "input_mbh", label: "Input", kind: "number" }],
    typeValues: { input_mbh: 100 },
    connectors: [
      { id: "gas", label: "Gas", domain: "pipe", systemKind: "natural_gas", position: [0, 0, 0], direction: [-1, 0, 0], shape: "round", diameter: 25.4, flowDirection: "in" },
    ],
  };
  const gasMeter: PartTypeDefinition = {
    ...gasReg,
    familyName: "Gas Meter",
    typeName: "Meter",
    category: "mechanical_equipment",
    typeParams: [],
    typeValues: {},
    connectors: [
      { id: "out", label: "Out", domain: "pipe", systemKind: "natural_gas", position: [0, 0, 0], direction: [1, 0, 0], shape: "round", diameter: 25.4, flowDirection: "out" },
    ],
  };
  m.ok({ type: "place_part", partId: "reg", typeId: "pt-reg", partType: gasReg, levelId: "lvl-1", position: { x: 500, y: 0 }, offsetMm: 0, mark: "REG-1" });
  m.ok({ type: "place_part", partId: "furnace", typeId: "pt-furnace", partType: gasApp, levelId: "lvl-1", position: { x: 1000, y: 0 }, offsetMm: 0, mark: "F-1" });
  m.ok({ type: "place_part", partId: "meter", typeId: "pt-meter", partType: gasMeter, levelId: "lvl-1", position: { x: 1500, y: 0 }, offsetMm: 0, mark: "GM-1" });
  const regSnaps = partTypeSnapshots(m.head, "reg");
  const appSnaps = partTypeSnapshots(m.head, "furnace");
  const meterSnaps = partTypeSnapshots(m.head, "meter");
  for (const model of [m.head, regSnaps.restored]) expect(isRegulatorPart(model.elements, regSnaps.part)).toBe(true);
  for (const model of [regSnaps.deleted, regSnaps.missing]) expect(isRegulatorPart(model.elements, regSnaps.part)).toBe(false);
  for (const model of [m.head, appSnaps.restored]) expect(gasInputOf(model.elements, appSnaps.part, "gas", {})).toEqual({ mbh: 100, found: true });
  for (const model of [appSnaps.deleted, appSnaps.missing]) expect(gasInputOf(model.elements, appSnaps.part, "gas", {})).toEqual({ mbh: 0, found: false });
  for (const model of [m.head, meterSnaps.restored]) expect(gasSourceNode(model.elements, ["meter#out"], {})).toBe("meter#out");
  for (const model of [meterSnaps.deleted, meterSnaps.missing]) expect(gasSourceNode(model.elements, ["meter#out"], {})).toBeUndefined();
});
