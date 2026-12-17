/**
 * Synthetic, stored equipment witness that uses the native mounting and join
 * commands. The four devices describe test geometry, not selected equipment.
 */
import { building, defineScript, equipment, parts, units, type NativeSubsystemRecipe } from "@permitzip/bim-script";

const { mm } = units;
const tol = { toleranceMm: 0.05, toleranceDeg: 1 };
const port = (id: string) => ({ elementId: id, port: "mate" });
const zones = ["fixture lower service zone", "fixture upper service zone"] as const;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part_type", "part", "run_segment", "run_fitting", "mep_system"] },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Synthetic evidence: compare mounted ports before and after a deliberate native join. Keep incompatible and missing paths distinct." });
    const low = building.level(ctx, { id: "b04-low", name: "Synthetic lower equipment datum", elevation: mm(3200) });
    const high = building.level(ctx, { id: "b04-high", name: "Synthetic upper equipment datum", elevation: mm(4500) });
    const type = (typeId: string, rectangular: boolean) => {
      const fixture = parts.part("Synthetic mounted adapter", { type: typeId, category: "generic" });
      fixture.box({ length: mm(40), width: mm(60), height: mm(80) });
      const common = { id: "mate", label: "Fixture opening", domain: "duct", systemKind: "supply_air", facing: "bottom",
        at: [mm(20), mm(30), mm(40)] } as const;
      if (rectangular) fixture.connectorAt({ ...common, at: [...common.at], shape: "rect", width: mm(100), height: mm(50) });
      else fixture.connectorAt({ ...common, at: [...common.at], shape: "round", diameter: mm(100) });
      const definition = fixture.build();
      return { typeId, definition: rectangular ? {
        ...definition, connectors: definition.connectors.map((c) => ({ ...c, widthAxis: [1, 0, 0] as [number, number, number] })),
      } : definition };
    };
    ctx.edit({ type: "save_part_types", label: "Distinct synthetic mounted connector profiles",
      types: [type("b04.adapter", true), type("b04.round", false)] });

    const member = (id: string, typeId: string, x: number, y: number, upper: boolean): NativeSubsystemRecipe["members"][number] => ({
      id, role: "Test adapter", typeId, levelId: upper ? high : low, zone: upper ? zones[1] : zones[0],
      pose: { atMm: { x, y, z: upper ? 300 : 1600 }, rotationDeg: upper ? 210 : 30, mount: "on_side", ...tol },
    });
    const a = member("b04-a", "b04.adapter", 1000, 2000, false);
    const b = member("b04-b", "b04.adapter", 900.718, 2011.962, true);
    const c = member("b04-c", "b04.adapter", 3000, 2000, false);
    const d = member("b04-d", "b04.round", 2900.718, 2011.962, true);
    const members = [a, b, c, d];
    equipment.placeSubsystem(ctx, members.map(({ id, typeId, levelId, zone, pose }) => ({
      id, type: typeId, level: levelId, zone, at: { x: mm(pose.atMm.x), y: mm(pose.atMm.y) }, height: mm(pose.atMm.z),
      rotationDeg: pose.rotationDeg, mount: "on_side",
    })));
    const recipe: NativeSubsystemRecipe = { id: "b04-mounted-equipment", members, interfaces: [
      { id: "mounted-mates", kind: "attachment", connectorDomain: "duct", service: "supply_air", from: port(a.id), to: port(b.id), ...tol },
      { id: "incompatible-opening", kind: "attachment", connectorDomain: "duct", service: "supply_air", from: port(c.id), to: port(d.id), ...tol },
      { id: "missing-route", kind: "route", domain: "duct", service: "supply_air", systemId: "b04-not-routed", from: port(a.id), to: port(b.id), ...tol },
    ] };
    const before = equipment.reviewSubsystem(ctx, recipe);
    if (before.interfaces[0]?.geometry !== "verified" || before.interfaces[0]?.continuity !== "unjoined"
      || before.interfaces[1]?.geometry !== "incompatible" || before.interfaces[2]?.continuity !== "missing_route") {
      throw new Error("The authored synthetic cases stopped separating alignment, incompatible geometry and a route not supplied.");
    }

    ctx.edit({ type: "join_parts", a: port(a.id), b: port(b.id) });
    const after = equipment.reviewSubsystem(ctx, recipe);
    const witness = after.interfaces[0];
    if (witness?.status !== "native_attachment_verified" || witness.continuity !== "reciprocal" || witness.geometry !== "verified") {
      throw new Error("The saved native join was not independently confirmed by the review.");
    }
    const report = (rows: typeof after.interfaces) => rows.map(({ id, status, geometry, continuity, joints }) => ({ id, status, geometry, continuity, joints }));
    ctx.label("Review mounted native equipment ports and explicit join");
    ctx.report("Native equipment before explicit join", report(before.interfaces));
    ctx.report("Native equipment after explicit join", report(after.interfaces));
  },
});
