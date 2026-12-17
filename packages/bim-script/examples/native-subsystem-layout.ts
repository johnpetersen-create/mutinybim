/**
 * Two deliberately synthetic layouts share one exact native interface contract.
 * All dimensions, services, locations and pipe materials are fixture inputs,
 * not equipment selections, manufacturer data or engineering recommendations.
 */
import { building, defineScript, equipment, parts, routes, units, type NativeSubsystemRecipe } from "@permitzip/bim-script";

const { mm } = units;
const point = (x: number, y: number) => ({ x: mm(x), y: mm(y) });
const tolerances = { toleranceMm: 0.1, toleranceDeg: 2 };
type Service = "heating_water_supply" | "storm" | "domestic_cold_water" | "supply_air" | "power";
type PortDomain = "pipe" | "duct" | "electrical";
type RecipeMember = NativeSubsystemRecipe["members"][number];

export default defineScript({
  kind: "layout",
  parameters: {},
  reads: { levels: true, kinds: ["part_type", "part", "run_segment", "run_fitting", "mep_system"] },
  run(ctx) {
    ctx.note({ publicNote: "Placed and reviewed synthetic greenhouse services and a separate mechanical room with the same native interface contract." });
    // Separate levels also prove that connector evidence uses the elevation datum.
    const greenhouse = building.level(ctx, { id: "g58-greenhouse", name: "Synthetic greenhouse deck", elevation: mm(1200) });
    const room = building.level(ctx, { id: "g58-room", name: "Synthetic mechanical floor", elevation: mm(4500) });
    const fixture = (typeId: string, label: string, domain: PortDomain, service: Service, face: "front" | "back", size: number) => {
      const part = parts.part(label, { category: "generic", type: "Synthetic geometry only" });
      part.box({ length: mm(200), width: mm(150), height: mm(200) });
      const local: [ReturnType<typeof mm>, ReturnType<typeof mm>, ReturnType<typeof mm>] = [mm(face === "front" ? 100 : -100), mm(0), mm(100)];
      const common = { id: "interface", label: "Authored interface", domain, systemKind: service, at: local, facing: face };
      if (domain === "electrical") part.connectorAt({ ...common, shape: "none" });
      else part.connectorAt({ ...common, shape: "round", diameter: mm(size) });
      return { typeId, definition: part.build() };
    };
    ctx.edit({
      type: "save_part_types",
      label: "Synthetic native subsystem fixture types",
      types: [
        fixture("g58.buffer", "Hydronic buffer", "pipe", "heating_water_supply", "front", 25.4),
        fixture("g58.growpipe", "Growpipe inlet", "pipe", "heating_water_supply", "front", 25.4),
        fixture("g58.gutter", "Gutter outlet", "pipe", "storm", "front", 76.2),
        fixture("g58.drain", "Drain header inlet", "pipe", "storm", "back", 76.2),
        fixture("g58.fertigation", "Fertigation cabinet", "pipe", "domestic_cold_water", "front", 25.4),
        fixture("g58.manifold", "Fertigation manifold", "pipe", "domestic_cold_water", "back", 25.4),
        fixture("g58.screen", "Screen track motor", "electrical", "power", "front", 0),
        fixture("g58.climate", "Climate control disconnect", "electrical", "power", "front", 0),
        fixture("g58.handler", "Air handler", "duct", "supply_air", "front", 150),
        fixture("g58.terminal", "Supply terminal", "duct", "supply_air", "back", 150),
      ],
    });

    const define = (name: string, role: string, levelId: string, zone: string, x: number, y: number, z: number, rotationDeg = 0): RecipeMember => ({
      id: `g58-${name}`, role, typeId: `g58.${name}`, levelId, zone,
      pose: { atMm: { x, y, z }, rotationDeg, ...tolerances },
    });
    const glass = [
      define("buffer", "Hydronic buffer", greenhouse, "plant", 0, 0, 300),
      define("growpipe", "Growpipe inlet", greenhouse, "beds", 1800, 0, 300, 180),
      define("gutter", "Gutter outlet", greenhouse, "roof drainage", 0, 1800, 1700),
      define("drain", "Drain header", greenhouse, "roof drainage", 1420, 1800, 1674.583),
      define("fertigation", "Fertigation cabinet", greenhouse, "wet services", 0, 3600, 400),
      define("manifold", "Fertigation manifold", greenhouse, "wet services", 1800, 3600, 400),
      define("screen", "Screen motor", greenhouse, "canopy", 0, 5400, 2300, 90),
      define("climate", "Climate control disconnect", greenhouse, "canopy", 0, 5600, 2300, -90),
    ];
    const mechanical = [
      define("handler", "Air handler", room, "plant room", 0, 0, 1100),
      define("terminal", "Supply terminal", room, "service bay", 1800, 1000, 1100, 90),
    ];
    equipment.placeSubsystem(ctx, [...glass, ...mechanical].map(({ id, typeId, levelId, zone, pose }) => ({
      id, type: typeId, level: levelId, zone, at: point(pose.atMm.x, pose.atMm.y), height: mm(pose.atMm.z), rotationDeg: pose.rotationDeg,
    })));

    const end = (name: string) => ({ elementId: `g58-${name}`, port: "interface" });
    const at = (name: string) => routes.atConnector(end(name).elementId, end(name).port);
    const heat = routes.along(ctx, {
      id: "g58-heat", level: greenhouse, domain: "pipe", size: routes.pipe(mm(25.4), "copper"),
      system: { id: "g58-heat-system", name: "Fixture hydronic loop", kind: "heating_water_supply" },
      from: at("buffer"), to: at("growpipe"), points: [point(100, 0), point(1700, 0)],
    });
    const drainage = routes.along(ctx, {
      id: "g58-drainage", level: greenhouse, domain: "pipe", size: routes.pipe(mm(76.2), "pvc"),
      system: { id: "g58-storm-system", name: "Fixture gutter drain", kind: "storm" },
      from: at("gutter"), points: [point(100, 1800), point(1320, 1800)],
      slope: { rise: mm(6.35), per: mm(304.8) },
    });
    ctx.edit({ type: "connect_runs", a: { elementId: drainage.segment(1), port: "end" }, b: end("drain") });
    const air = routes.along(ctx, {
      id: "g58-air", level: room, domain: "duct", size: routes.round(mm(150)),
      system: { id: "g58-air-system", name: "Fixture supply air", kind: "supply_air" },
      from: at("handler"), to: at("terminal"), points: [point(100, 0), point(1800, 0), point(1800, 900)],
    });

    const path = (elementId: string) => [{ elementId, enter: "start", exit: "end" }];
    const greenhouseReview = equipment.reviewSubsystem(ctx, {
      id: "g58-greenhouse-layout", members: glass,
      interfaces: [
        { id: "heat-to-growpipe", kind: "route", domain: "pipe", service: "heating_water_supply", systemId: "g58-heat-system", from: end("buffer"), to: end("growpipe"), path: path(heat.segment(1)), ...tolerances },
        { id: "gutter-to-drain", kind: "route", domain: "pipe", service: "storm", systemId: "g58-storm-system", from: end("gutter"), to: end("drain"), path: path(drainage.segment(1)), ...tolerances },
        { id: "fertigation-to-manifold", kind: "route", domain: "pipe", service: "domestic_cold_water", systemId: "g58-fertigation-system", from: end("fertigation"), to: end("manifold"), ...tolerances },
        { id: "screen-climate-reference", kind: "attachment", connectorDomain: "electrical", service: "power", from: end("screen"), to: end("climate"), ...tolerances },
      ],
    });
    const roomReview = equipment.reviewSubsystem(ctx, {
      id: "g58-mechanical-layout", members: mechanical,
      interfaces: [
        { id: "mechanical-supply", kind: "route", domain: "duct", service: "supply_air", systemId: "g58-air-system", from: end("handler"), to: end("terminal"), path: [...path(air.segment(1)), { elementId: "g58-air-f1", enter: "a", exit: "b" }, ...path(air.segment(2))], ...tolerances },
      ],
    });
    if (roomReview.status !== "layouts_verified" ||
        greenhouseReview.interfaces.map((row) => row.status).join("/") !== "native_route_verified/native_route_verified/unresolved/references_aligned") {
      const problems = [...greenhouseReview.interfaces, ...roomReview.interfaces].map((row) => `${row.id}: ${row.issues.map((issue) => `${issue.code} ${issue.subject}`).join(", ")}`);
      throw new Error(`The synthetic subsystem witness changed: ${problems.join(" | ")}`);
    }
    const report = (receipt: typeof roomReview) => ({
      status: receipt.status, digest: receipt.digest,
      interfaces: receipt.interfaces.map(({ id, status, issues }) => ({ id, status, issues })),
    });
    const assemble = (assemblyId: string, fromSubsystem: string, left: RecipeMember, toSubsystem: string, right: RecipeMember,
      boundary: NativeSubsystemRecipe["interfaces"][number]) =>
      equipment.reviewSubsystemAssembly(ctx, { id: assemblyId,
        subsystems: [{ id: fromSubsystem, members: [left] }, { id: toSubsystem, members: [right] }],
        boundaries: [{ fromSubsystem, toSubsystem, interface: boundary }] });
    const heatingAssembly = assemble("greenhouse-heat", "plant", glass[0]!, "growing-area", glass[1]!,
      { id: "heating-connection", kind: "route", domain: "pipe", service: "heating_water_supply", systemId: "g58-heat-system",
        from: end("buffer"), to: end("growpipe"), path: path(heat.segment(1)), ...tolerances });
    const roomAssembly = assemble("room-air", "air-handler-plant", mechanical[0]!, "supply-terminal-zone", mechanical[1]!,
      { id: "supply-boundary", kind: "route", domain: "duct", service: "supply_air", systemId: "g58-air-system", from: end("handler"),
        to: end("terminal"), path: [...path(air.segment(1)), { elementId: "g58-air-f1", enter: "a", exit: "b" }, ...path(air.segment(2))], ...tolerances });
    const screenAssembly = assemble("canopy-reference", "screen", glass[6]!, "climate", glass[7]!,
      { id: "unjoined-canopy-reference", kind: "attachment", connectorDomain: "electrical", service: "power",
        from: end("screen"), to: end("climate"), ...tolerances });
    if (heatingAssembly.status !== "assembly_verified" || roomAssembly.status !== "assembly_verified" || screenAssembly.status !== "unresolved") {
      throw new Error("The authored subsystem boundary evidence changed.");
    }
    const assemblies = [heatingAssembly, roomAssembly, screenAssembly].map(({ assemblyId, status, digest, boundaries }) =>
      ({ assemblyId, status, digest, boundaries: boundaries.map(({ id, geometry, continuity }) => ({ id, geometry, continuity })) }));
    ctx.report("Verified native subsystem boundaries", assemblies);
    ctx.report("Greenhouse subsystem interface evidence", report(greenhouseReview));
    ctx.report("Mechanical space subsystem interface evidence", report(roomReview));
  },
});
