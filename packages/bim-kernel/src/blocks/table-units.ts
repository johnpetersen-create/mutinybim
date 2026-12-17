// SPDX-License-Identifier: Apache-2.0
import { UNITS, convert, pinnedForProfile, type Kind, type UnitFor } from "@permitzip/bim-units";
import { displayProfileOf } from "../display-units";
import type { BlockTableModel } from "./table-block";

/**
 * Resolve each numeric column once, using the same pinned unit and precision
 * as schedules. A compact column may limit decimal places after conversion.
 * The source values and precision are unchanged in their original system.
 */
export function tableUnits(model: BlockTableModel) {
  const profile = displayProfileOf(model);
  return function column<K extends Kind>(source: UnitFor<K>, kind: K, digits: number, maxConvertedDigits = 6) {
    const pin = pinnedForProfile(source, { kind: "decimals", digits }, kind, profile);
    // pinnedForProfile restricts the destination to the supplied quantity kind.
    const unit = pin.unit as UnitFor<K>;
    const same = unit === source;
    const places = same ? digits : Math.min(maxConvertedDigits, pin.precision?.kind === "decimals" ? pin.precision.digits : digits);
    const format = new Intl.NumberFormat("en-US", { minimumFractionDigits: places, maximumFractionDigits: places });
    return {
      unit,
      same,
      symbol: UNITS[unit].symbol,
      text(raw: number | null): string {
        if (raw === null) return "—";
        const shown = same ? raw : convert(raw, source, unit);
        return format.format(places === 0 ? Math.round(shown) : shown);
      },
    };
  };
}
