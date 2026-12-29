// SPDX-License-Identifier: Apache-2.0
import { measureIn, type Measure } from "@permitzip/bim-units";
import { BUILTIN_SPACE_USES } from "./space-uses";

/**
 * Independent US customary comparison for an office building with ordinary
 * single or duplex receptacles only. The space-use VA bag includes lighting,
 * so evaluate just the receptacle rate. Demand belongs to the supply calculation.
 */
export function officeReceptacleMinimum2020(area: Measure, yokes: number) {
  if (area?.kind !== "area" || !Number.isFinite(area.value) || area.value <= 0) {
    throw new Error("Give a positive floor area for the office building receptacle check.");
  }
  const vaPerYoke = 180;
  if (!Number.isSafeInteger(yokes) || yokes < 0 || !Number.isSafeInteger(yokes * vaPerYoke)) {
    throw new Error("Give a nonnegative whole number of single or duplex receptacle yokes within the safe calculation range.");
  }
  const office = BUILTIN_SPACE_USES.find(row => row.id === "office_space");
  const rate = office?.rates.find(r => r.key === "receptacles");
  if (!office || !rate || rate.unit !== "VA/ft2" || rate.cite.edition !== "2020") {
    throw new Error("Check the NEC 2020 office receptacle rate in the space use library.");
  }
  const areaFt2 = measureIn(area, "ft2");
  const areaVa = areaFt2 * rate.value;
  if (!Number.isFinite(areaVa) || areaVa <= 0) throw new Error("Check the office floor area and receptacle rate.");
  const yokeVa = yokes * vaPerYoke;
  return {
    areaFt2,
    vaPerFt2: rate.value,
    areaVa,
    areaCitation: `${rate.cite.code} ${rate.cite.edition} ${rate.cite.clause}${rate.cite.verified ? "" : " (not verified)"}`,
    yokes,
    vaPerYoke,
    yokeVa,
    yokeCitation: "NEC 2020 220.14(I) (not verified)",
    minimumVa: Math.max(areaVa, yokeVa),
    verified: false,
  };
}
