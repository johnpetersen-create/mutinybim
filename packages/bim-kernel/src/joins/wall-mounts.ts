import { authoredFieldValue, refuse, type AuthoredWrite } from "../command-core";
import type { TrackedReader } from "../model";
import { wallRecessOf } from "../parts";
import { partsHostedOnWalls } from "../spatial";
import { asElementId, type BimElement, type ElementId } from "../types";
import { slidLines } from "./slid-lines";

/**
 * Keep face-mounted parts in place when a wall end slides along its line,
 * whether dragged directly or carried by a joined wall. Author the station
 * before finish-face propagation so connected runs don't move spuriously.
 */
export function rebaseWallMounts(
  reader: TrackedReader,
  working: Record<string, BimElement>,
  touched: { add(id: ElementId): unknown },
  authored: AuthoredWrite[],
  ids: readonly ElementId[],
  moved?: ReadonlyMap<string, unknown>,
): void {
  const base = reader.model.elements;
  const trims = slidLines(base, working, ids.filter((id) => base[id]?.kind === "wall"), moved);
  if (!trims.size) return;
  // A selected part may have snapped to a carried wall before the corner
  // followed. Rebase its requested position, not its original one.
  const selected = moved && Array.from(moved.keys(), id => asElementId(id));
  for (const part of partsHostedOnWalls(base, working, new Set(trims.keys()), selected)) {
    if (part.host?.kind !== "wall_face") continue;
    const wallId = asElementId(part.host.elementId);
    const trim = trims.get(wallId);
    if (!trim) continue;
    reader.get(part.id);
    const type = reader.get(part.typeId);
    const recess = type.kind === "part_type" ? wallRecessOf(type.definition) : null;
    const half = (recess?.widthMm ?? 0) / 2;
    const station = part.host.stationMm - trim.shift;
    if (trim.flipped || station < half - 1e-9 || station + half > trim.span + 1e-9) {
      refuse("invalid_value", `${part.mark || part.id} would no longer fit on Wall ${wallId}. Move the part first or shorten the wall less.`, [wallId, part.id]);
    }
    const stationMm = Math.max(0, station);
    if (stationMm === part.host.stationMm) continue;
    const next = { ...part, host: { ...part.host, stationMm } };
    const value = authoredFieldValue(next, "host");
    if (value === undefined) throw Error("Missing wall-face host value");
    working[part.id] = next;
    touched.add(part.id);
    authored.push({ elementId: part.id, field: "host", value });
  }
}
