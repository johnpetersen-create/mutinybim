// SPDX-License-Identifier: Apache-2.0
/** Example geometry only. The two service names do not size pipe or rate its material. */
import { building, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["part_type", "part", "mep_system", "run_segment"] },
  parameters: {},
  run(ctx) {
    const mm = units.mm;
    const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
    const services = [
      { id: "mechanical.steam_supply", port: "steam", y: -150, flowDirection: "in" },
      { id: "mechanical.steam_condensate_return", port: "return", y: 150, flowDirection: "out" },
    ] as const;
    const kinds = parts.systemKinds("pipe");
    const typeId = "example.steam-unit";
    const body = parts.part("Steam equipment", { type: "Two connections", category: "mechanical_equipment" });
    body.box({ length: mm(500), width: mm(600), height: mm(500) });
    for (const { id, port, y, flowDirection } of services) {
      const row = kinds.find(k => k.id === id);
      if (!row) throw new Error("Load a version of the Mechanical add-on that provides " + id);
      body.connectorAt({ id: port, label: row.label, domain: "pipe", systemKind: id,
        shape: "round", diameter: units.in(2), facing: [1, 0, 0], at: [mm(250), mm(y), mm(250)], flowDirection });
    }
    ctx.note({ publicNote: "Show separate steam supply and steam condensate return ports and runs." });
    ctx.edit({ type: "save_part_types", types: [{ typeId, definition: body.build() }] });
    const x0 = 1500, y0 = -1800; // Place the sample outside the Showcase walls and equipment clearances.
    const unit = equipment.place(ctx, { level, type: typeId, mark: "HX-1", at: { x: mm(x0), y: mm(y0) } });
    for (const { id, port, y, flowDirection } of services) {
      const face = { x: mm(x0 + 250), y: mm(y0 + y) }, end = { x: mm(x0 + 2000), y: mm(y0 + y) };
      const connected = unit.connector(port);
      routes.along(ctx, {
        level, domain: "pipe", id: "sample-" + port, size: routes.pipe(units.in(2), "steel"),
        system: { id: "system-" + port, kind: id, name: port === "steam" ? "Steam supply" : "Steam condensate return" },
        ...(flowDirection === "in" ? { to: connected, points: [end, face] } : { from: connected, points: [face, end] }),
      });
    }
    ctx.report("Pipe services", kinds.filter(k => services.some(s => s.id === k.id)));
    ctx.label("Steam supply and condensate return");
  },
});
