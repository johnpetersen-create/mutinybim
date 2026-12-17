import { convert } from "@permitzip/bim-units";
import { paperLengthText, type UnitSystem } from "@permitzip/bim-kernel";

/**
 * Site text in the model's units. The civil add-on computes in US survey
 * quantities (square feet, linear feet, acres, inches of caliper); these
 * print them as a sheet in that system reads: `42,000 SF` or `3 902 m²`,
 * `35 LF` or `10.7 m`, `0.964 ac` or `0.390 ha`. Imperial text is exactly
 * what the add-on printed before units reached it.
 */

/** Whole numbers grouped as the system writes them: `42,000` or `42 000`. */
function whole(n: number, units: UnitSystem): string {
  const text = Math.round(n).toLocaleString("en-US");
  return units === "metric" ? text.replace(/,/g, " ") : text;
}

/** A plan area held in square feet: `42,000 SF` or `3 902 m²`. */
export function siteAreaText(sqFt: number, units: UnitSystem): string {
  return units === "metric" ? `${whole(convert(sqFt, "ft2", "m2"), units)} m²` : `${whole(sqFt, units)} SF`;
}

/** A site length held in feet, as a run or a spacing: `35 LF` or `10.7 m`. */
export function siteRunText(ft: number, units: UnitSystem): string {
  return units === "metric" ? `${convert(ft, "ft", "m").toFixed(1)} m` : `${ft} LF`;
}

/** A surveyed distance held in feet: `300.0'` or `91.44 m`. */
export function siteDistanceText(ft: number, units: UnitSystem): string {
  return units === "metric" ? `${convert(ft, "ft", "m").toFixed(2)} m` : `${ft.toFixed(1)}'`;
}

/** An elevation or head held in feet: `102.00'` or `31.090 m` (two decimals of a foot are about three of a metre). */
export function siteElevationText(ft: number, units: UnitSystem, style: "mark" | "word" = "mark"): string {
  if (units === "metric") return `${convert(ft, "ft", "m").toFixed(3)} m`;
  return style === "mark" ? `${ft.toFixed(2)}'` : `${ft.toFixed(2)} ft`;
}

/** A land area held in acres: `0.964 ac` or `0.390 ha`. */
export function siteAcresText(acres: number, units: UnitSystem): string {
  return units === "metric" ? `${convert(acres, "acre", "ha").toFixed(3)} ha` : `${acres.toFixed(3)} ac`;
}

/** A rate per 1,000 SF of floor area, as the metric code writes it per 100 m²: `4.0/1k SF` or `4.3/100 m²`. */
export function perFloorAreaText(perThousandSqFt: number, units: UnitSystem): string {
  return units === "metric" ? `${(perThousandSqFt / (convert(1000, "ft2", "m2") / 100)).toFixed(1)}/100 m²` : `${perThousandSqFt.toFixed(1)}/1k SF`;
}

/**
 * A plant's install size: trunk caliper, else height, else its container.
 * `2.5" caliper` / `64 mm caliper`; `8' Ht.` / `2.4 m Ht.`.
 */
export function plantSizeText(caliperIn: number | null, heightFt: number | null, container: string, units: UnitSystem): string {
  if (caliperIn !== null) return units === "metric" ? `${paperLengthText(convert(caliperIn, "in", "mm"), units)} caliper` : `${caliperIn}" caliper`;
  if (heightFt !== null) return units === "metric" ? `${convert(heightFt, "ft", "m").toFixed(1)} m Ht.` : `${heightFt}' Ht.`;
  return container;
}
