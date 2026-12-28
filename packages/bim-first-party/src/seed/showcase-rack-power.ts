// SPDX-License-Identifier: Apache-2.0
import { resolveConnectors, type Command } from "@permitzip/bim-kernel";
import { DC_UPS_1000KVA } from "./showcase-data-hall-parts";
import { DC_SERVER_RACK_42U, feedX } from "./showcase-rack";
import { RACK_XFMR, RACK_RPP, RACK_TAP, RACK_FIBER } from "./showcase-rack-distribution";

type Route = Extract<Command, { type: "route_run" }>;
type Edit = Extract<Command, { type: "batch_edits" }>["commands"][number];
type Path = "a" | "b";
const ft = (n: number) => Math.round(304.8 * n);
const point = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

// Three poles in one breaker column. Positions 1–72 are hall taps,
// 73–84 serve the meet-me room, 85–108 are available for reserve taps.
function positions(index: number) {
  const start = Math.floor(index / 2) * 6 + index % 2 + 1;
  return [start, start + 2, start + 4];
}

function busway(path: Path, prefix: string, points: Route["points"]): Route & { readonly elevationMm: number } {
  return {
    type: "route_run", idPrefix: prefix, domain: "profile", levelId: "L1",
    system: { id: path === "a" ? "show-hall-busway" : "show-hall-busway-b", kind: "electrical.busway_path",
      name: "2N Busway " + path.toUpperCase() + " — UPS distribution" },
    size: { shape: "rect", width: 200, height: 120 },
    elevationMm: path === "a" ? 3150 : 3285,
    points,
  };
}

// Profile runs cannot directly attach to equipment. Each tap is located
// under its busway and assigned the busway segments up to that row. The
// final cord paths use flexible conduit envelopes between real ports.
export function rackPower(equipment: Command[]): Command[] {
  const racks = new Map(equipment.flatMap(c => c.type === "place_part" && c.typeId === DC_SERVER_RACK_42U.id ? [[c.partId, c] as const] : []));
  const feederPort = resolveConnectors(DC_UPS_1000KVA.definition).find(p => p.id === "feeder");
  if (!feederPort) throw new Error("UPS requires a feeder port");
  const routes: Route[] = [];
  const batches: Command[] = [];
  for (const [path, hall, prefix, sourceX, startX, endX, returnX] of [
    ["a", 1, "busway", 120, 117, 151, 117],
    ["a", 2, "busway-a-dh2", 130, 161, 210, 177],
    ["b", 1, "busway-b-dh1", 192, 174, 115, 151],
    ["b", 2, "busway-b-main", 202, 210, 177, 210],
  ] as const) {
    const links: Edit[] = [];
    const bank = path + hall;
    const ups = "dc-ups-" + bank;
    const transformer = "dc-step-" + bank;
    const sourceId = "dc-rpp-" + bank;
    const route = busway(path, "show-hall-" + prefix, [point(sourceX, 54), point(startX, 54)]);
    const tie = "show-hall-busway-feeder-" + path + hall;
    const swbd = path === "a" ? 124 : 198;
    const entry = ft(sourceX) + feederPort.position[0];
    const y = ft(hall === 1 ? 66 : 68);
    routes.push(busway(path, tie, [point(swbd, 71), { x: ft(swbd), y }, { x: entry, y }, { x: entry, y: ft(60) }]));
    const feeder = "fdr-dc-" + path + hall;
    links.push(
      { type: "create_service_link", linkId: feeder, sourceId: "dc-swbd-" + path, members: [{ elementId: ups, connector: "feeder" }],
        positions: positions(hall - 1), electrical: { ratingA: 1600 }, description: "UPS-" + path.toUpperCase() + hall + " input" },
      { type: "edit_service_link", linkId: feeder, realizedBy: [tie + "-s1", tie + "-s2", tie + "-s3"] },
    );
    for (const [partId, typeId, mark, y, from, connector, shift] of [
      [transformer, RACK_XFMR.id, "TX-", 57, ups, "primary", -100],
      [sourceId, RACK_RPP.id, "RPP-", 54, transformer, "feeder", 100],
    ] as const) {
      const id = "fdr-" + partId;
      const x = ft(sourceX) + shift;
      const fromY = ft(y + 3);
      const points = [{ x, y: fromY }, { x, y: ft(y) }];
      if (from === ups) points[0] = { x: ft(sourceX), y: fromY };
      routes.push(busway(path, id, points));
      links.push(
        { type: "place_part", partId, typeId, levelId: "L1", discipline: "electrical", position: point(sourceX, y),
          offsetMm: 0, rotationDeg: 0, mark: mark + bank.toUpperCase() },
        { type: "create_service_link", linkId: id, sourceId: from, members: [{ elementId: partId, connector }],
          ...(from === ups ? { positions: positions(0) } : {}) },
        { type: "edit_service_link", linkId: id, realizedBy: [id + "-s1"] },
      );
    }
    const tap = (elementId: string, slot: number, rowY: number) => {
      const rack = racks.get(elementId);
      if (rack?.mark === undefined) throw new Error("Missing rack placement or mark " + elementId);
      const tapId = "tap-" + path + "-" + elementId;
      const feeder = "fdr-" + tapId;
      const sign = rack.rotationDeg === 180 ? -1 : 1;
      const x = rack.position.x + sign * (path === "a" ? -feedX : feedX);
      const realizedBy = route.points.slice(1).map((_, i) => route.idPrefix + "-s" + (i + 1));
      const mark = rack.mark + "-" + path.toUpperCase();
      links.push(
        { type: "place_part", partId: tapId, typeId: RACK_TAP.id, levelId: "L1", discipline: "electrical",
          position: { x, y: ft(rowY) }, rotationDeg: rack.rotationDeg, offsetMm: route.elevationMm - 60 - 240,
          mark: "T-" + mark, values: { rack: rack.mark } },
        { type: "create_service_link", linkId: feeder, sourceId, positions: positions(slot),
          description: "Tap " + mark, members: [{ elementId: tapId, connector: "feeder" }] },
        { type: "edit_service_link", linkId: feeder, realizedBy },
      );
      for (const suffix of ["", "2"]) {
        const linkId = "ckt-" + elementId + "-power-" + path + suffix;
        const connector = "power_" + path + suffix;
        const idPrefix = "whip-" + path + suffix + "-" + elementId;
        const label = "PDU " + mark + (suffix || "1");
        links.push(
          { type: "route_run", domain: "conduit", idPrefix, levelId: "L1", points: [], elevationMm: 2420,
            size: { shape: "conduit", tradeSizeMm: 25.4, conduitType: "fmc" },
            system: { id: idPrefix + "-system", kind: "power", name: label + " · cord path" },
            from: { kind: "part", partId: tapId, connectorId: "load" + suffix },
            to: { kind: "part", partId: elementId, connectorId: connector } },
          { type: "create_service_link", linkId, sourceId: tapId, description: label, members: [{ elementId, connector }] },
          { type: "edit_service_link", linkId, realizedBy: [1, 2, 3].map(n => idPrefix + "-s" + n) },
        );
      }
      if (path === "a") {
        const box = "fiber-" + elementId;
        links.push(
          { type: "place_part", partId: box, typeId: RACK_FIBER.id, levelId: "L1", discipline: "electrical",
            position: rack.position, offsetMm: 2900 - 50 - 120, rotationDeg: 0, mark: "FO-" + rack.mark, values: { rack: rack.mark } },
          { type: "route_run", domain: "conduit", idPrefix: box, levelId: "L1", points: [],
            size: { shape: "conduit", tradeSizeMm: 19.05, conduitType: "emt" },
            system: { id: box + "-system", kind: "data", name: rack.mark + " · fiber drop" },
            from: { kind: "part", partId: box, connectorId: "drop" },
            to: { kind: "part", partId: elementId, connectorId: "data" } },
        );
      }
    };
    let x: number = startX;
    for (let i = 0; i < 4; i++) {
      const yRow = (path === "a" ? 43 : 39) - i * 12;
      route.points.push(point(x, yRow));
      x = i % 2 ? returnX : endX;
      route.points.push(point(x, yRow));
      const row = String.fromCharCode((hall === 1 ? 68 : 72) - i);
      for (let c = 1; c <= 6; c++) tap("dc-rack-dh" + hall + "-" + row + c, (3 - i) * 6 + c - 1, yRow);
      if (i === 0 && ((path === "a" && hall === 2) || (path === "b" && hall === 1))) {
        for (let c = 1; c <= 4; c++) tap("dc-mmr-rack-" + c, 23 + c, yRow);
      }
    }
    routes.push(route);
    batches.push({ type: "batch_edits", label: "Connect rack feeds · " + bank.toUpperCase(), commands: links });
  }
  return [...routes, ...batches];
}
