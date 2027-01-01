// SPDX-License-Identifier: Apache-2.0
import {
  asElementId, elementsOfKind, isLiveElement, linkAdapterId, livePartType, paramNamed, paramValue, partNode, zonesOfSpace,
  type ModelState, type PartInstance, type PartTypeDefinition,
} from "@permitzip/bim-kernel";
import { convert } from "@permitzip/bim-units";
import { traceAirflow } from "../automation/airflow";
import { CLEAR_DEPTH, CLEAR_WIDTH, EFFECTIVE_AREA, SUPPLY_TEMPERATURE } from "../fields/air-terminal";
import { AIRFLOW_KEY } from "../kinds";
import { unitDescription } from "../units/unit-description";
import type { RoomTerminalFace, RoomTerminalsResult } from "./room-terminals";

interface ModelTerminal {
  readonly id: string;
  readonly clearSizeM: readonly [number, number];
  readonly temperatureK?: number;
}

interface TerminalEvidence {
  readonly id: string;
  readonly openingSource?: string;
  readonly temperatureSource?: string;
  readonly handlerId?: string;
  readonly vavId?: string;
  /** Whole-unit flows. Several terminals can refer to the same equipment. */
  readonly supplyM3s?: number;
  readonly outdoorM3s?: number;
}

export interface RoomHVACResult {
  readonly modelId: string;
  readonly issues: readonly string[];
  readonly modelTerminals?: readonly ModelTerminal[];
  readonly sources: readonly TerminalEvidence[];
}

type Elements = ModelState["elements"];
type Device = { part: PartInstance; def: PartTypeDefinition };
type Reading = { value: number; source: string };

/** Authored pack fields and unit-bearing family data can coexist on imported equipment. */
function reading({ part, def }: Device, keys: readonly string[]): Reading | undefined {
  let result: Reading | undefined;
  for (const key of keys) {
    if (part.values[key] === undefined && def.typeValues[key] === undefined && !paramNamed(def, key)?.formula) continue;
    const raw = paramValue(def, part.values, key);
    if (typeof raw !== "number" || !Number.isFinite(raw)) throw Error(part.id + " needs a finite " + key + ".");
    const value = key === "supply_temp_f" ? convert(raw, "degF", "degC") : raw;
    const source = (part.values[key] === undefined ? part.typeId : part.id) + "." + key;
    if (result && Math.abs(result.value - value) > 1e-8) throw Error("Reconcile " + result.source + " and " + source + ".");
    result ??= { value, source };
  }
  return result;
}

function opening(device: Device, face: RoomTerminalFace) {
  const width = reading(device, [CLEAR_WIDTH, "clear_width_mm"]);
  const depth = reading(device, [CLEAR_DEPTH, "clear_depth_mm"]);
  const area = reading(device, [EFFECTIVE_AREA, "effective_area_m2"]);
  let x: number, y: number, source: string;
  if (width && depth) {
    x = convert(width.value, "mm", "m");
    y = convert(depth.value, "mm", "m");
    source = width.source + " × " + depth.source;
    if (area && (area.value <= 0 || Math.abs(x * y - area.value) > 1e-9)) throw Error(face.id + " has conflicting clear dimensions and effective area.");
  } else if (!width && !depth && area) {
    // An effective area alone gives no aspect ratio. Flag the approximation for review.
    x = y = Math.sqrt(area.value);
    source = area.source + " (equivalent square)";
  } else {
    throw Error(face.id + " needs both " + CLEAR_WIDTH + " and " + CLEAR_DEPTH + ", or " + EFFECTIVE_AREA + ".");
  }
  const swapped = device.part.mount === "on_side" || Math.round(device.part.rotationDeg / 90) % 2 !== 0;
  const size: [number, number] = swapped ? [y, x] : [x, y];
  if (!(size[0] > 0 && size[1] > 0 && size[0] <= face.toM[0] - face.fromM[0] + 1e-9 &&
        size[1] <= face.toM[1] - face.fromM[1] + 1e-9)) {
    const mount = face.patch === "zMax" ? "ceiling" : face.patch === "zMin" ? "floor" : "wall";
    throw Error(face.id + " needs a positive opening within the " + mount + " plate.");
  }
  return { size, source };
}

/** Duct or explicit service membership takes precedence over a shared zone. */
function roomHandlers(elements: Elements, spaceId: string, faces: readonly RoomTerminalFace[]) {
  const devices = new Map<string, Device>();
  const direct = new Map<string, Set<string>>();
  const add = (id: string, unitId: string) => {
    const ids = direct.get(id) ?? new Set<string>();
    direct.set(id, ids.add(unitId));
  };
  const inlets = new Map<string,string>();
  for (const part of elementsOfKind(elements, "part")) {
    if (!isLiveElement(part) || part.phaseDemolished) continue;
    const def = livePartType(elements, part)?.definition;
    if (def?.category !== "mechanical_equipment" ||
        !def.connectors.some(c => c.domain === "duct" && c.systemKind === "supply_air" && c.flowDirection === "out")) continue;
    devices.set(part.id, { part, def });
    for (const c of def.connectors) {
      if (c.domain === "duct" && c.systemKind === "supply_air" && c.flowDirection === "in") {
        inlets.set(partNode(part.id, c.id), part.id);
      }
    }
  }
  const boxes = new Set(inlets.values());
  for (const {part,def} of devices.values()) {
    const paths = traceAirflow(elements, part, def);
    for (const node of paths.supply.visited) {
      const box = inlets.get(node);
      if (box && box !== part.id) add(box, part.id);
    }
    for (const id of paths.supply.terminals.keys()) add(id, part.id);
    for (const id of paths.returnAir.terminals.keys()) add(id, part.id);
  }
  const crossed = new Set<string>();
  const byId = new Map(faces.map(f => [f.id, f]));
  for (const link of elementsOfKind(elements, "service_link")) {
    if (!isLiveElement(link) || link.phaseDemolished || linkAdapterId(link) !== "mechanical") continue;
    const unit = devices.get(link.source.elementId);
    const port = unit?.def.connectors.find(c => c.id === link.source.port);
    if (port?.domain !== "duct" || (port.systemKind !== "supply_air" && port.systemKind !== "return_air")) continue;
    for (const member of link.members) {
      if (port.systemKind === "supply_air" && port.flowDirection === "out" && member.connector &&
          inlets.has(partNode(member.elementId, member.connector))) add(member.elementId, link.source.elementId);
      const face = byId.get(member.elementId);
      if (!face || face.connectorId !== member.connector || face.kind === "exhaust") continue;
      const supply = face.kind === "supply";
      if (port.systemKind !== (supply ? "supply_air" : "return_air") || port.flowDirection !== (supply ? "out" : "in")) {
        crossed.add(face.id);
      } else add(face.id, link.source.elementId);
    }
  }
  const zoneIds = new Set(zonesOfSpace(elements, asElementId(spaceId)).filter(z => isLiveElement(z) && !z.phaseDemolished)
    .flatMap(z => z.servedBy ?? []).filter(id => devices.has(id)));
  return (face: RoomTerminalFace): { handler: Device; box?: Device } | undefined => {
    if (face.kind === "exhaust") return undefined;
    if (crossed.has(face.id)) throw Error(face.id + " has a mismatched service port. Check the supply and return connections.");
    const ids = direct.get(face.id) ?? zoneIds;
    if (ids.size > 1) throw Error(face.id + " has several possible handlers. Check its duct and service links.");
    const [id] = ids;
    if (!id) return;
    const device = devices.get(id);
    if (!device) return;
    if (!boxes.has(id)) return { handler: device };
    const upstream = direct.get(id);
    if (face.kind !== "supply" || upstream?.size !== 1) {
      throw Error(face.id + " needs a unique air handler connected upstream of " + id + ".");
    }
    const [source] = upstream;
    const handler = source && !boxes.has(source) && devices.get(source);
    if (!handler) throw Error(id + " needs one direct air handler. Check for a cycle or cascaded boxes.");
    return { handler, box: device };
  };
}

function equipmentFlows(elements: Elements, handler: Device) {
  const { id } = handler.part;
  const flow = unitDescription(elements, id)?.airflow;
  const supply = flow?.supply.cfm ?? null;
  const outdoor = flow?.outdoor.cfm ?? null;
  if ((supply !== null && supply <= 0) || (outdoor !== null && (outdoor < 0 || (supply !== null && outdoor > supply)))) {
    throw Error(id + " needs valid outdoor and supply airflows. Check its equipment schedule.");
  }
  return {
    handlerId: id,
    ...(supply !== null && { supplyM3s: convert(supply, "cfm", "m3/s") }),
    ...(outdoor !== null && { outdoorM3s: convert(outdoor, "cfm", "m3/s") }),
  };
}

export function deriveRoomHVAC(model: ModelState, { mapping, refused }: RoomTerminalsResult): RoomHVACResult {
  const { elements, modelId } = model;
  if (!mapping) return { modelId, sources: [], issues: [refused ?? "Check the room shell."] };
  const issues = new Set(mapping.issues);
  const sources: TerminalEvidence[] = [];
  const modelTerminals: ModelTerminal[] = [];
  const handlerOf = roomHandlers(elements, mapping.spaceId, mapping.faces);
  function attempt<T>(id: string, read: () => T): T | undefined {
    try { return read(); }
    catch (error) {
      issues.add(error instanceof Error ? error.message : "Check the model parameters on " + id + ".");
      return undefined;
    }
  }
  for (const face of mapping.faces) {
    const { id } = face;
    const part = elements[id];
    const def = part?.kind === "part" && livePartType(elements, part)?.definition;
    if (part?.kind !== "part" || !def) {
      issues.add("Restore the terminal and type for " + id + ".");
      continue;
    }
    // These ceiling necks read the airflow parameter. A generic library fallback is not a project flow.
    if (part.values[AIRFLOW_KEY] === undefined && part.values.airflow === undefined && def.typeValues.airflow === undefined && !paramNamed(def, "airflow")?.formula) {
      issues.add(id + " needs an authored airflow on the terminal.");
    }
    const packFlow = part.values[AIRFLOW_KEY];
    if (packFlow !== undefined && (typeof packFlow !== "number" || !Number.isFinite(packFlow) ||
        Math.abs(convert(packFlow, "cfm", "m3/s") - face.flowM3s) > 1e-10)) {
      issues.add(id + " has conflicting connector and " + AIRFLOW_KEY + " flows.");
    }
    const terminal = { part, def };
    const clear = attempt(id, () => opening(terminal, face));
    const path = attempt(id, () => handlerOf(face));
    const handler = path?.handler;
    const box = path?.box;
    const flow = handler && attempt(handler.part.id, () => equipmentFlows(elements, handler));
    const temperature = face.kind === "supply" ? attempt(id, () => {
      const keys = [SUPPLY_TEMPERATURE, "supply_temp_c", "supply_temp_f"];
      const stated = reading(terminal, keys) ?? (box && reading(box, keys)) ?? (handler && reading(handler, keys));
      if (!stated) throw Error(id + " needs " + SUPPLY_TEMPERATURE + " on the terminal or its serving equipment.");
      const kelvin = convert(stated.value, "degC", "K");
      if (kelvin < 260 || kelvin > 340) throw Error("Check " + stated.source + " against the supported 260–340 K range.");
      return { kelvin, source: stated.source };
    }) : undefined;
    sources.push({ id, ...flow, ...(box && { vavId: box.part.id }), ...(clear && { openingSource: clear.source }), ...(temperature && { temperatureSource: temperature.source }) });
    if (clear) modelTerminals.push({ id, clearSizeM: clear.size, ...(temperature && { temperatureK: temperature.kelvin }) });
  }
  return { modelId, sources, issues: [...issues].sort(), ...(issues.size === 0 && { modelTerminals }) };
}
