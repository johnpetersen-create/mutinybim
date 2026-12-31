// SPDX-License-Identifier: Apache-2.0
/** Run again after placement to refresh the report. Pipe envelopes are illustrative only. */
import { building, defineScript, equipment, parts, routes, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "route",
  reads: { levels: true, kinds: ["part_type", "part", "mep_system", "run_segment", "run_fitting"] },
  parameters: {},
  run(ctx) {
    const mm = units.mm;
    const cases = ["A", "B"] as const;
    const roles = ["liquid", "suction"] as const;
    const offset = (letter: string) => letter === "A" ? -600 : 600;
    const lane = (role: string) => role === "liquid" ? -140 : 140;
    // A round envelope is required to model a connection. It is not a selected line size.
    const envelope = units.in(1);
    if (!ctx.model.find("rack-1")) {
      ctx.note({ publicNote: "Connect two display cases to the rack so each liquid and suction line can be traced and scheduled." });
      const level = building.level(ctx, { name: "Level 1", elevation: mm(0) });
      const rack = parts.part("Refrigeration rack", { type: "Two circuits", category: "mechanical_equipment" });
      rack.box({ length: mm(800), width: mm(2000), height: mm(1200) });
      for (const letter of cases) {
        const display = parts.part("Display case", { type: "Case " + letter, category: "mechanical_equipment" });
        display.box({ length: mm(1200), width: mm(900), height: mm(1000) });
        for (const role of roles) {
          const id = letter + "-" + role;
          const common = { domain: "pipe", systemKind: "mechanical.refrigerant_" + role, shape: "round", diameter: envelope } as const;
          rack.connectorAt({ ...common, id, label: id, facing: [1, 0, 0], at: [mm(400), mm(offset(letter) + lane(role)), mm(250)],
            flowDirection: role === "liquid" ? "out" : "in" });
          display.connectorAt({ ...common, id: role, label: role, facing: [-1, 0, 0], at: [mm(-600), mm(lane(role)), mm(750)],
            flowDirection: role === "liquid" ? "in" : "out" });
        }
        ctx.edit({ type: "save_part_types", types: [{ typeId: "display-" + letter, definition: display.build() }] });
        equipment.place(ctx, { level, id: "case-" + letter, type: "display-" + letter, mark: "CASE-" + letter,
          at: { x: mm(6500), y: mm(-5000 + offset(letter)) } });
      }
      ctx.edit({ type: "save_part_types", types: [{ typeId: "rack-type", definition: rack.build() }] });
      equipment.place(ctx, { level, id: "rack-1", type: "rack-type", mark: "RACK-1", at: { x: mm(1500), y: mm(-5000) } });
      for (const letter of cases) for (const role of roles) {
        const id = letter + "-" + role;
        const a = parts.connectorAt(ctx, "rack-1", id);
        const b = parts.connectorAt(ctx, "case-" + letter, role);
        const [from, to] = role === "liquid" ? [a, b] : [b, a];
        routes.along(ctx, {
          level, domain: "pipe", id, size: routes.pipe(envelope, "copper"),
          system: { id: "circuit-" + id, kind: a.systemKind, name: "Case " + letter + " " + role },
          from: routes.atConnector(from.partId, from.connectorId), to: routes.atConnector(to.partId, to.connectorId),
          points: [
            { x: from.x, y: from.y, height: from.z }, { x: mm(3900), y: from.y, height: from.z },
            { x: mm(3900), y: to.y, height: to.z }, { x: to.x, y: to.y, height: to.z },
          ],
        });
      }
    }
    const rows = cases.flatMap(letter => roles.map(role => {
      const a = parts.connectorAt(ctx, "rack-1", letter + "-" + role);
      const b = parts.connectorAt(ctx, "case-" + letter, role);
      // Both ends can remain attached after a middle segment is removed.
      const system = "circuit-" + letter + "-" + role;
      const path = routes.reachableFrom(ctx, { seeds: ["rack-1"], system }).reachable;
      if (!a.joinedTo || !b.joinedTo || a.systemKind !== "mechanical.refrigerant_" + role || a.systemKind !== b.systemKind ||
          !path.includes(a.joinedTo.elementId) || !path.includes(b.joinedTo.elementId) || !path.includes("case-" + letter)) {
        throw new Error("Check connections at " + b.part.mark + " " + role);
      }
      return {
        role: a.systemKind.replace("mechanical.refrigerant_", ""),
        rack: a.part.mark + " / " + a.label, display: b.part.mark + " / " + b.label,
        caseMinusRackMm: units.in_(b.elevation, "mm") - units.in_(a.elevation, "mm"),
        charge: "not set", size: "not set", capacity: "not set",
      };
    }));
    ctx.report("Line schedule", rows);
    ctx.label("Refrigeration rack and two display cases");
  },
});
