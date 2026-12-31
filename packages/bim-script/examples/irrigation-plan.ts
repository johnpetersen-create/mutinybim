/**
 * Two irrigation zones: two heads that throw over a lawn, and a drip line along a planting bed. Each has a valve on
 * one supply.
 *
 * `civil.irrigationPlan` follows the pipes from each head back to its valve, adds up the flows you state, looks where
 * the throw lands, and times the controller. Then a head is moved: its pipe follows, and the plan is read again.
 * What isn't stated is listed as unknown. Pressure, pipe sizes and backflow protection are not checked.
 *
 * Run it: `npm run example -- irrigation-plan`.
 */
import { building, civil, defineScript, parts, units, type IrrigationPlanSpec } from "@permitzip/bim-script";

const { mm, m } = units;
const SAMPLE = "Made-up figures for this example";
const SYSTEM = { id: "irr-water", kind: "domestic_cold_water", name: "Irrigation" } as const;

export default defineScript({
  kind: "layout",
  // The plan follows every pipe and looks past every wall.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Lay out two sample irrigation zones, then read their valves, flows, throw and timing." });
    const level = building.level(ctx, { name: "Irrigation sample grade", elevation: m(-300) });
    const at = (x: number, y: number) => ({ x: 720_000 + x, y: 420_000 + y });
    const outline = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];

    // One small part for each job. A connector faces along x, so pipes meet it square.
    const kind = (type: string, ports: readonly { id: string; faces: 1 | -1; role: "source" | "load" | "passthrough" }[]) => {
      const part = parts.part(type === "Head" ? "Irrigation sample" : "Sample water part", { category: "pipe_accessory", type });
      part.cylinder({ diameter: mm(100), height: mm(100) });
      for (const p of ports) part.connectorAt({
        id: p.id, label: p.id, domain: "pipe", systemKind: SYSTEM.kind, shape: "round", diameter: units.in(1),
        at: [mm(50 * p.faces), mm(0), mm(50)], facing: [p.faces, 0, 0], flowDirection: p.faces === 1 ? "out" : "in", role: p.role,
      });
      return part.build();
    };
    const supply = kind("Supply", [{ id: "out", faces: 1, role: "source" }]);
    const valve = kind("Zone valve", [{ id: "in", faces: -1, role: "passthrough" }, { id: "out", faces: 1, role: "passthrough" }]);
    // Keeps lawn water out of the drinking water. Which device, and how high it stands, is for the project.
    const breaker = kind("Pressure vacuum breaker", [{ id: "in", faces: -1, role: "passthrough" }, { id: "out", faces: 1, role: "passthrough" }]);
    const head = kind("Head", [{ id: "in", faces: -1, role: "load" }]);
    const place = (partId: string, partType: ReturnType<typeof kind>, typeId: string, x: number, y: number) =>
      ctx.edit({ type: "place_part", partId, mark: partId.toUpperCase(), typeId, partType, levelId: level, position: at(x, y), offsetMm: -50, discipline: "civil" });
    const pipe = (idPrefix: string, points: readonly (readonly [number, number])[], from?: { kind: "run_branch"; segmentId: string }) =>
      ctx.edit({ type: "route_run", idPrefix, levelId: level, domain: "pipe", system: SYSTEM, size: { shape: "pipe", nominalMm: 25.4, material: "pvc" }, elevationMm: 0, points: points.map(([x, y]) => at(x, y)), ...(from ? { from } : {}) });
    const join = (run: string, end: "start" | "end", part: string, port: string) => ctx.edit({ type: "connect_runs", a: { elementId: run, port: end }, b: { elementId: part, port } });

    ctx.edit({ type: "create_zone", zoneId: "irr-lawn", name: "Lawn", purpose: "civil.irrigation_zone", outline: { levelId: level, outline: outline(4000, 0, 16_000, 6000) } });
    ctx.edit({ type: "create_zone", zoneId: "irr-bed", name: "Planting bed", purpose: "civil.irrigation_zone", outline: { levelId: level, outline: outline(4000, -4000, 16_000, -2500) } });

    place("irr-supply", supply, "irr-type-supply", 0, 3000);
    place("irr-pvb", breaker, "irr-type-breaker", 700, 3000);
    place("irr-v1", valve, "irr-type-valve", 2500, 3000);
    place("irr-v2", valve, "irr-type-valve", 2500, -3250);
    place("irr-h1", head, "irr-type-head", 13_000, 3000);
    place("irr-h2", head, "irr-type-head", 7000, 4500);
    pipe("irr-in", [[50, 3000], [650, 3000]]);
    join("irr-in-s1", "start", "irr-supply", "out");
    join("irr-in-s1", "end", "irr-pvb", "in");
    pipe("irr-main", [[750, 3000], [2450, 3000]]);
    join("irr-main-s1", "start", "irr-pvb", "out");
    join("irr-main-s1", "end", "irr-v1", "in");
    pipe("irr-lat", [[2550, 3000], [12_950, 3000]]);
    join("irr-lat-s1", "start", "irr-v1", "out");
    join("irr-lat-s1", "end", "irr-h1", "in");
    pipe("irr-arm", [[5000, 3000], [5000, 4500], [6950, 4500]], { kind: "run_branch", segmentId: "irr-lat-s1" });
    join("irr-arm-s2", "end", "irr-h2", "in");
    pipe("irr-feed", [[1600, 3000], [1600, -3250], [2450, -3250]], { kind: "run_branch", segmentId: "irr-main-s1" });
    join("irr-feed-s2", "end", "irr-v2", "in");
    pipe("irr-drip", [[2550, -3250], [15_500, -3250]]);
    join("irr-drip-s1", "start", "irr-v2", "out");

    const spec: IrrigationPlanSpec = {
      zones: [
        { zoneId: "irr-lawn", valveId: "irr-v1", heads: [{ ids: ["irr-h1", "irr-h2"], flow: units.of("flow_liquid", 8, "L/min"), radius: m(4), arcDeg: 360, source: SAMPLE }], runMinutes: 20, runSource: SAMPLE },
        { zoneId: "irr-bed", valveId: "irr-v2", drip: [{ ids: ["irr-drip-s1"], emitterFlow: units.of("flow_liquid", 2 / 60, "L/min"), emitterSpacing: mm(300), source: SAMPLE }], runMinutes: 45, runSource: SAMPLE },
      ],
      supply: { partId: "irr-supply", flow: units.of("flow_liquid", 15, "L/min"), source: SAMPLE },
      controller: { stations: 4, windowMinutes: 60, source: SAMPLE },
    };
    const tell = (title: string) => {
      const plan = civil.irrigationPlan(ctx, spec), round = (v: number | null | undefined) => (typeof v === "number" ? Math.round(v * 10) / 10 : null);
      ctx.report(title, plan.zones.map((z) => ({
        zone: z.name, fed: z.devices.map((d) => `${d.id}: ${d.feed}`), supply: z.supply, demandLPerMin: round(z.demandLPerMin), overSupply: z.overSupply, litresPerRun: round(z.litresPerRun),
        coveredM2: round(z.throw?.coveredM2), valveConnectedM2: round(z.throw?.valveConnectedM2), overlapM2: round(z.throw?.overlapM2), outsideM2: round(z.throw?.outsideM2), from: z.run?.fromMin ?? null, unknown: [...new Set(z.devices.flatMap((d) => d.unknown))],
      })));
      return plan;
    };
    const first = tell("As laid out");
    // The head moves back along its pipe, and the pipe shortens with it.
    ctx.edit({ type: "move_elements", ids: ["irr-h1"], delta: { x: -1000, y: 0 } });
    tell("With the first head moved 1 m west");
    ctx.report("Controller", { cycleMinutes: first.cycleMinutes, overWindow: first.overWindow, stationsShort: first.stationsShort });
    ctx.report("Not checked", first.notVerified);
  },
});
