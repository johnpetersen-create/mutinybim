// SPDX-License-Identifier: Apache-2.0
/**
 * Does each plug on a piece of equipment line up with its place in the
 * enclosure? You name the pairs; a name alone never makes one. On the
 * equipment, the connector is the mouth of the plug, looking out. On the
 * enclosure, it is where that mouth belongs: an opening's looks out the same
 * way, and a socket's looks back at the plug.
 *
 * It checks where a plug lands and which way it faces, and nothing else.
 */
import { defineScript, parts, units, type ConnectorPoseRead, type ScriptContext } from "@permitzip/bim-script";

/** The two boards in their boxes on Showcase sheet G-457. */
const SHOWCASE = [["showcase-plug-board-a", "showcase-plug-box-a"], ["showcase-plug-board-b", "showcase-plug-box-b"]] as const;
const ALLOWED = { mm: 0.1, degrees: 1 };
const NOT_CHECKED = "Size and roll of the plug, the opening itself, wiring, how deep it goes in, tolerances, room under a lid, and the way in.";
/** What needs a look comes first. */
const ORDER = ["fail", "unknown", "pass"] as const;

/** To 0.001 mm, as the kit reads it: converting back to millimeters leaves noise far below that. */
const mm = (m: ConnectorPoseRead["x"]) => Math.round(units.in_(m, "mm") * 1000) / 1000;
/** A blank keeps its place, so what comes after it still pairs with what you put across from it. */
const names = (text: string) => text.split(",").map((name) => name.trim());
const place = ({ x, y, elevation }: ConnectorPoseRead) => [mm(x), mm(y), mm(elevation)];

function check(ctx: ScriptContext, partId: string, plug: string, hostId: string, home: string, facing: "same" | "opposed") {
  if (!plug || !home) return { result: "unknown" as const, reason: `The ${plug ? "enclosure" : "equipment"}'s list is blank here.` };
  const { result, reason, offBy, turnedDeg, from, to } = parts.connectorFit(ctx, {
    from: { partId, connectorId: plug }, to: { partId: hostId, connectorId: home }, facing, within: units.mm(ALLOWED.mm), withinDeg: ALLOWED.degrees,
  });
  return {
    result, ...(reason ? { reason } : {}),
    ...(offBy && from && to ? { offByMm: mm(offBy), turnedDeg, landsAtMm: place(from), belongsAtMm: place(to) } : {}),
  };
}

export default defineScript({
  kind: "layout",
  reads: { kinds: ["part", "part_type", "level"] },
  parameters: {
    equipment_id: { type: "text", label: "Equipment part ID (empty: the boards on Showcase G-457)", default: "", maxLength: 160 },
    equipment_connectors: { type: "text", label: "Its connector IDs, with commas between", default: "power, network, sensors", maxLength: 400 },
    host_id: { type: "text", label: "Enclosure part ID", default: "", maxLength: 160 },
    host_connectors: { type: "text", label: "The enclosure's connector IDs, in the same order", default: "power, network, sensors", maxLength: 400 },
    facing: {
      type: "choice", label: "The enclosure's connectors look", default: "same",
      choices: [{ value: "same", label: "Out, the same way as the plug (an opening)" }, { value: "opposed", label: "Back at the plug (a socket)" }],
    },
  },
  run(ctx, values) {
    const own = values.equipment_id !== "" || values.host_id !== "";
    const pairs = own ? [[values.equipment_id, values.host_id] as const] : SHOWCASE;
    if (!own && !pairs.flat().some((id) => ctx.model.find(id))) {
      ctx.report("Open Showcase", "Use the two boards on G-457, or give the IDs of your own equipment and its enclosure.");
      return;
    }
    const plugs = names(values.equipment_connectors), homes = names(values.host_connectors);
    if (plugs.length !== homes.length || ![...plugs, ...homes].some(Boolean)) {
      ctx.report("Nothing checked", "Give one enclosure connector for each equipment connector, in the same order.");
      return;
    }
    const facing = values.facing === "opposed" ? "opposed" : "same";
    const rows = pairs.flatMap(([partId, hostId]) => {
      const part = ctx.model.find(partId);
      const name = (part?.kind === "part" && part.mark) || partId;
      return plugs.map((id, i) => {
        const plug = id || `(blank, number ${i + 1})`;
        // The plug again beside the label, which is cut at 120 characters and can lose it after a long mark.
        return { label: `${name} ${plug}`, answer: { plug, ...check(ctx, partId, id, hostId, homes[i] ?? "", facing) } };
      });
    });
    const sorted = ORDER.map((result) => rows.filter(({ answer }) => answer.result === result));
    // First, because a run keeps 50 reports: the count is whole even when the list is cut.
    ctx.report("Checked", { ...Object.fromEntries(ORDER.map((result, i) => [result, sorted[i]?.length ?? 0])), allowed: ALLOWED, notChecked: NOT_CHECKED });
    for (const { label, answer } of sorted.flat()) ctx.report(label, answer);
  },
});
