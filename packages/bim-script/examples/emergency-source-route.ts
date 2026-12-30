// SPDX-License-Identifier: Apache-2.0
/**
 * Conduit from a generator through a transfer switch to a transformer, joined at every connection.
 *
 * GEN-1's output runs to the emergency side of ATS-1, and the load side of ATS-1 runs to the primary of XFMR-1. The
 * switch and transformer are turned a quarter to show the connections turn with them. Each conduit is recorded as a
 * circuit too, and the script reads back what every connection is joined to. The normal side is left open.
 *
 * This is the route a fire pump's or another emergency supply can use. It checks voltage, phases and what joins what.
 * It doesn't check NEC 695 or 700: source reliability, a listed fire pump transfer switch, transformer size,
 * overcurrent protection, separation or fire rating. Run it: `npm run example -- emergency-source-route`.
 */
import { building, defineScript, equipment, parts, routes, units, type PlacedPart } from "@permitzip/bim-script";

const ft = units.ft;
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Sample emergency power", elevation: ft(0) });
    const place = (type: string, mark: string, x: number, y: number, rotationDeg: number) =>
      equipment.place(ctx, { level, type, at: at(x, y), rotationDeg, mark, values: { panel_name: mark } });
    const gen = place("builtin:generator-150kw-480@2", "GEN-1", 0, 0, 0);
    const ats = place("builtin:ats-400-480@2", "ATS-1", 20, 10, 90);
    const xfmr = place("builtin:transformer-75kva@2", "XFMR-1", 34, 20, 90);
    const system = { id: "sample-emergency", kind: "power", name: "Sample emergency power" } as const;

    const feed = (id: string, from: PlacedPart, out: string, to: PlacedPart, into: string, heightFt: number) => {
      const a = parts.connectorAt(ctx, from.id, out), b = parts.connectorAt(ctx, to.id, into);
      const run = routes.along(ctx, {
        id, level, domain: "conduit", system, size: routes.conduit(units.in(2), "emt"), height: ft(heightFt),
        from: routes.atConnector(from.id, out), to: routes.atConnector(to.id, into), points: [{ x: b.x, y: a.y }],
      });
      ctx.edit({ type: "create_service_link", linkId: `${id}-circuit`, sourceId: from.id, members: [{ elementId: to.id, connector: into }], electrical: { ratingA: 100 } });
      routes.assignServiceRuns(ctx, `${id}-circuit`, [run.segment(1)]);
    };
    feed("sample-gen-ats", gen, "output", ats, "emergency", 10);
    feed("sample-ats-xfmr", ats, "load", xfmr, "primary", 11);

    const joined = (part: PlacedPart, port: string) => (parts.connectorAt(ctx, part.id, port).joinedTo ? "joined" : "open");
    ctx.report("Connections", {
      "GEN-1 output": joined(gen, "output"), "ATS-1 normal": joined(ats, "normal"), "ATS-1 emergency": joined(ats, "emergency"),
      "ATS-1 load": joined(ats, "load"), "XFMR-1 primary": joined(xfmr, "primary"), "XFMR-1 secondary": joined(xfmr, "secondary"),
    });
    ctx.label("Generator, transfer switch and transformer joined by conduit");
  },
});
