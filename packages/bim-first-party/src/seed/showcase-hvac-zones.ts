// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, type Command, type ElementId, type ModelState } from "@permitzip/bim-kernel";
import { compileModelToEpJson, type HvacTopologyEquipmentSummary } from "@permitzip/bim-pack-thermal";

/**
 * M-305: which thermal zone each HVAC unit goes to in the energy export,
 * compiled at seed time from the finished Showcase with the same compiler a
 * script runs through `thermal.compileEpJson(ctx, { hvacMode: "auto" })`
 * (the hvac-zone-map example). Every unit is listed: the zones it serves, or
 * why it is not in the simulation. Every figure is the compiler's output.
 */
export const HVAC_ZONES_SHEET = "sheet-m305";
export const HVAC_ZONES_NOTE = "note-m305-hvac-zones";

const MAX_LISTED = 10;

const BY_WORDS: Record<NonNullable<HvacTopologyEquipmentSummary["mappedBy"]>, string> = {
  served: "by what it serves",
  location: "by the room it sits in",
  only_air_handler: "the only air handler, so every zone",
};

export interface ShowcaseHvacZones {
  readonly mapped: readonly HvacTopologyEquipmentSummary[];
  readonly unmapped: readonly HvacTopologyEquipmentSummary[];
  readonly roomOfZone: ReadonlyMap<string, string>;
}

export function showcaseHvacZones(model: ModelState): ShowcaseHvacZones {
  const compiled = compileModelToEpJson(model, { hvacMode: "auto" });
  const equipment = compiled.hvacTopology?.equipment ?? [];
  const spaces = new Map(elementsOfKind(model.elements, "space").map((sp) => [sp.id as string, sp]));
  const roomOfZone = new Map<string, string>();
  for (const [spaceId, zoneName] of compiled.spaceToZoneName) {
    const sp = spaces.get(spaceId as ElementId);
    roomOfZone.set(zoneName, sp ? `${sp.number} ${sp.name}`.trim() || spaceId : spaceId);
  }
  return { mapped: equipment.filter((e) => e.zoneNames.length > 0), unmapped: equipment.filter((e) => e.zoneNames.length === 0), roomOfZone };
}

/** The M-305 sheet and its note. Run on the finished model. */
export function showcaseHvacZonesSheet(model: ModelState): readonly Command[] {
  const { mapped, unmapped, roomOfZone } = showcaseHvacZones(model);
  const rooms = (zones: readonly string[]): string => {
    const named = zones.map((z) => roomOfZone.get(z) ?? z);
    return named.length <= 4 ? named.join(", ") : `${named.slice(0, 4).join(", ")} and ${named.length - 4} more`;
  };
  const marks = unmapped.map((e) => e.equipmentMark || e.equipmentId);
  const listed = marks.length <= MAX_LISTED ? marks.join(", ") : `${marks.slice(0, MAX_LISTED).join(", ")} and ${marks.length - MAX_LISTED} more`;
  return [
    { type: "create_sheet", sheetId: HVAC_ZONES_SHEET, number: "M-305", name: "ENERGY MODEL HVAC ZONES", discipline: "mechanical", group: "Mechanical", sortOrder: 405 },
    {
      type: "create_text_note",
      itemId: HVAC_ZONES_NOTE,
      ownerId: HVAC_ZONES_SHEET,
      at: { x: 45, y: 45 },
      width: 720,
      textSize: 3.1,
      paragraphs: [
        { runs: [{ bold: true, text: "SHOWCASE: HVAC UNITS IN THE ENERGY MODEL (epJSON, hvacMode auto)  |  Snapshot at model creation." }] },
        { runs: [{ text: "Each air handler and zone unit goes to the zones it serves: its service links, a zone's servedBy, or the diffusers connected to its ducts. A zone unit that serves nothing listed (a PTAC or a VPAK) goes to the room it sits in. An air handler is never placed by where it hangs." }] },
        { runs: [{ bold: true, text: `IN THE SIMULATION (${mapped.length})` }] },
        ...mapped.map((e) => ({ runs: [{ text: `${e.equipmentMark || e.equipmentId} (${e.kind.toUpperCase()}): ${rooms(e.zoneNames)}, ${e.mappedBy ? BY_WORDS[e.mappedBy] : "served"}.` }] })),
        { runs: [{ bold: true, text: `NOT IN THE SIMULATION (${unmapped.length})` }] },
        { runs: [{ text: unmapped.length === 0 ? "None." : `${listed}. Review each unit's reason in the export. Check service connections, assigned zones and the selected level before relying on the model.` }] },
        { runs: [{ text: "The roof assemblies are roof types (architecture.roof), like the wall and slab types. Run the hvac-zone-map example for a ducted split air handler and a VPAK in adjacent rooms of one apartment." }] },
        { runs: [{ text: "Verify zone assignments with a licensed professional. PTHP is a heat-pump proxy for packaged terminals. A single zone unit serving several rooms can produce independently sized objects, one per thermal zone. Verify shared capacity and controls." }] },
      ],
    },
  ];
}
