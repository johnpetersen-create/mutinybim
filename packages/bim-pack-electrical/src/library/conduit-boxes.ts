// SPDX-License-Identifier: Apache-2.0
import type { Dim, LibraryEntry, ParamDef, PartConnector } from "@permitzip/bim-kernel";
import { ELECTRICAL_MATERIAL } from "../materials";

/**
 * Boxes a conduit run ends at and leaves again: a pull point, where the bend
 * count starts over. Each side has one hub at one trade size. A box takes
 * conduit only, and conduit still has no tee: a run that splits, splits here.
 *
 * Pull boxes are at least 8 times the trade size between opposite hubs, the
 * straight-pull length of NEC 2023 314.28(A)(1) for one conduit a side. Angle
 * pulls, more than one conduit a side, box fill and support aren't checked.
 */
const IN = 25.4;
const steel = ELECTRICAL_MATERIAL.emtConduit;
const p = (param: string): Dim => ({ param });
const f = (formula: string): Dim => ({ formula });
const length = (name: string, label: string): ParamDef => ({ name, label, kind: "length", unit: "mm", min: 10 });

const HUBS: readonly { readonly id: string; readonly label: string; readonly axis: "x" | "y"; readonly side: 1 | -1 }[] = [
  { id: "a", label: "Conduit hub A", axis: "x", side: -1 },
  { id: "b", label: "Conduit hub B", axis: "x", side: 1 },
  { id: "c", label: "Conduit hub C", axis: "y", side: -1 },
  { id: "d", label: "Conduit hub D", axis: "y", side: 1 },
];

/** Trade size, then width, depth and height, in. */
const BOXES = [
  ["junction", '1/2"', 0.5, 4.6875, 4.6875, 2.125], ["junction", '3/4"', 0.75, 4.6875, 4.6875, 2.125], ["junction", '1"', 1, 8, 8, 4],
  ["pull", '1-1/4"', 1.25, 12, 12, 4], ["pull", '1-1/2"', 1.5, 12, 12, 4], ["pull", '2"', 2, 18, 18, 6], ["pull", '2-1/2"', 2.5, 24, 24, 6],
  ["pull", '3"', 3, 24, 24, 8], ["pull", '4"', 4, 36, 36, 8],
] as const;

export function conduitBoxes(version: string): LibraryEntry[] {
  return BOXES.map(([role, trade, tradeIn, w, d, h]): LibraryEntry => {
    const connectors = HUBS.map(({ id, label, axis, side }): PartConnector => ({
      id, label, domain: "electrical", systemKind: "power", flowDirection: "bidirectional", role: "passthrough", shape: "round", diameter: p("conduit_size"),
      position: axis === "x" ? [f(`${side} * width / 2`), 0, 0] : [0, f(`${side} * depth / 2`), 0],
      direction: axis === "x" ? [side, 0, 0] : [0, side, 0],
      // A hub nothing uses keeps its knockout, so an empty one isn't an open end.
      openAsDesigned: true,
    }));
    return {
      id: `builtin:conduit-${role}-box-${String(Math.round(tradeIn * 100)).padStart(3, "0")}@1`,
      definition: {
        familyName: role === "pull" ? "Pull box, conduit" : "Junction box, conduit", typeName: `${trade} hubs, ${w === 4.6875 ? '4-11/16"' : `${w}"`} square`,
        category: "electrical_device",
        description: role === "pull"
          ? "Generic screw-cover box with one hub a side. Straight-pull length per NEC 2023 314.28(A)(1). Angle pulls, fill and support aren't checked."
          : "Generic box with one hub a side. Box fill and support aren't checked.",
        typeParams: [length("width", "Width"), length("depth", "Depth"), length("height", "Height"), length("conduit_size", "Conduit trade size"), { name: "enclosure", label: "Enclosure", kind: "text" }],
        typeValues: { width: w * IN, depth: d * IN, height: h * IN, conduit_size: tradeIn * IN, enclosure: "NEMA 1" },
        instanceParams: [{ name: "serves", label: "Serves", kind: "text" }],
        connectors,
        geometry: [
          { kind: "box", center: [0, 0, 0], size: [p("width"), p("depth"), p("height")], material: steel },
          { kind: "box", center: [0, 0, f("-height / 2 - 1")], size: [f("width - 6"), f("depth - 6"), 2], material: steel },
        ],
        symbol: [
          { kind: "rect", center: [0, 0], size: [p("width"), p("depth")], fill: "mask", pen: "medium" },
          { kind: "text", at: [0, 0], text: role === "pull" ? "PB" : "J", heightMm: 1.8, units: "paper" },
        ],
        tagFields: ["mark"], source: { kind: "builtin", libraryVersion: version },
      },
    };
  });
}
