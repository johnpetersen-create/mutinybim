// SPDX-License-Identifier: Apache-2.0
/**
 * 400/230 V three-phase four-wire network (#2727).
 *
 * Sets the project's electrical supply standard to `"iec_400_230"`, places the
 * starter 400Y/230 V panelboard (`builtin:panelboard-250-400-mcb@1`), and
 * circuits both a 230 V single-pole load (one phase and neutral) and a 400 V
 * three-pole load (three phases) from it.
 *
 * Illustrative connectivity and voltage-system example only; does not perform
 * IEC cable or breaker sizing.
 */
import { building, defineScript, electrical, equipment, parts, units } from "@permitzip/bim-script";

const { ft, mm } = units;

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Configure a 400/230 V three-phase network and circuit 230 V 1-pole and 400 V 3-pole loads." },
  reads: { levels: true, kinds: ["part", "part_type", "service_catalog", "service_link"] },
  parameters: {},
  run(ctx) {
    const standard = electrical.setSupplyStandard(ctx, "iec_400_230");
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    // Place the starter 250 A 400Y/230 V 36-circuit panelboard.
    const panel = equipment.place(ctx, {
      level,
      type: "builtin:panelboard-250-400-mcb@1",
      at: { x: ft(2), y: ft(2) },
      mark: "DB-1",
    });

    // Place a 230 V single-pole socket/load and a 400 V three-pole machine load.
    const socketType = parts.part("Socket outlet", { type: "16A 230V 1P+N", category: "electrical_device" });
    socketType.box({ length: mm(80), width: mm(50), height: mm(80) });
    socketType.connector("top", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: 230, poles: 1, flow: 1800 });

    const motorType = parts.part("Industrial machine", { type: "400V 3P 7.5 kVA", category: "mechanical_equipment" });
    motorType.box({ length: mm(600), width: mm(500), height: mm(700) });
    motorType.connector("top", { id: "power", label: "Power", domain: "electrical", systemKind: "power", shape: "none", voltage: 400, poles: 3, flow: 7500 });

    const socket = equipment.place(ctx, { level, type: "example:iec-socket-230v@1", definition: socketType.build(), at: { x: ft(8), y: ft(2) }, mark: "S-1" });
    const motor = equipment.place(ctx, { level, type: "example:iec-motor-400v@1", definition: motorType.build(), at: { x: ft(14), y: ft(2) }, mark: "M-1" });

    // Circuit the 230 V 1-pole load on phase A + neutral (slot 1) and the 400 V 3-pole load on phases A-B-C (slots 2, 4, 6).
    const ckt1 = ctx.id("ckt-230v");
    ctx.edit({
      type: "create_service_link",
      linkId: ckt1,
      sourceId: panel.id,
      positions: [1],
      members: [{ elementId: socket.id, connector: "power" }],
      electrical: { ratingA: 16 },
    });
    const ckt2 = ctx.id("ckt-400v");
    ctx.edit({
      type: "create_service_link",
      linkId: ckt2,
      sourceId: panel.id,
      positions: [2, 4, 6],
      members: [{ elementId: motor.id, connector: "power" }],
      electrical: { ratingA: 20 },
    });

    ctx.report("400/230 V network", {
      supplyStandard: electrical.supplyStandard(ctx),
      appliedStandard: standard,
      panelId: panel.id,
      circuits: [
        { id: ckt1, load: socket.id, voltageV: 230, poles: 1 },
        { id: ckt2, load: motor.id, voltageV: 400, poles: 3 },
      ],
    });
    ctx.label("Configure 400/230 V supply and circuit 230 V 1P + 400 V 3P loads");
  },
});
