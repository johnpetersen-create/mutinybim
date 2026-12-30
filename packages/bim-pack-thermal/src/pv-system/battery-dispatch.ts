// SPDX-License-Identifier: Apache-2.0

import type {
  BatteryConfig,
  BatteryDispatchStrategy,
  BatterySummary,
} from "./types";

/**
 * Deterministic hourly battery storage dispatch engine supporting:
 *  - `self_consumption`: store surplus PV first, discharge on building deficit.
 *  - `tou_arbitrage`: self-consumption priority plus off-peak grid charging and peak-tariff discharge.
 *  - `peak_shaving`: self-consumption priority plus discharge to cap grid import power.
 *
 * Guarantees exact hourly AC energy conservation:
 *   pvAc + gridImport + battDischarge == totalDemand + battCharge + gridExport + curtailment
 */

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function roundN(v: number, digits = 3): number {
  const f = 10 ** digits;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
}

export interface BatteryDispatchResult {
  readonly summary: BatterySummary;
  readonly batteryChargeKw: Float64Array;
  readonly batteryDischargeKw: Float64Array;
  readonly batterySocKwh: Float64Array;
  readonly gridImportKw: Float64Array;
  readonly gridExportKw: Float64Array;
  readonly curtailmentKw: Float64Array;
  readonly pvServedLoadKwh: number;
  readonly directPvSelfConsumedKwh: number;
  readonly totalSelfConsumedKwh: number;
  readonly totalGridImportKwh: number;
  readonly totalGridExportKwh: number;
  readonly totalCurtailmentKwh: number;
  readonly peakGridImportKw: number;
  readonly peakGridExportKw: number;
  readonly energyConservationMaxErrorKw: number;
  readonly energyBalanced: boolean;
}

export function dispatchBatteryTimeline(
  pvAcKw: Float64Array,
  totalDemandKw: Float64Array,
  importPricePerKwh: Float64Array,
  config?: BatteryConfig,
): BatteryDispatchResult {
  const n = totalDemandKw.length;
  const capacityKwh = Math.max(0, config?.capacityKwh ?? 0);
  const strategy: BatteryDispatchStrategy = config?.strategy ?? "self_consumption";
  const minSocFrac = clamp(config?.minSocFraction ?? 0.1, 0, 0.95);
  const maxSocFrac = clamp(config?.maxSocFraction ?? 0.95, minSocFrac + 0.01, 1.0);
  const initSocFrac = clamp(config?.initialSocFraction ?? 0.5, minSocFrac, maxSocFrac);

  const rte = clamp(config?.roundTripEfficiency ?? 0.9, 0.5, 1.0);
  const etaC = clamp(config?.chargeEfficiency ?? Math.sqrt(rte), 0.5, 1.0);
  const etaD = clamp(config?.dischargeEfficiency ?? Math.sqrt(rte), 0.5, 1.0);
  const effectiveRte = etaC * etaD;

  const maxChargeKw = capacityKwh > 0 ? Math.max(0, config?.maxChargeKw ?? capacityKwh * 0.5) : 0;
  const maxDischargeKw = capacityKwh > 0 ? Math.max(0, config?.maxDischargeKw ?? capacityKwh * 0.5) : 0;
  const selfDischarge = clamp(config?.selfDischargePerHour ?? 0, 0, 0.05);
  const exportLimitKw = config?.exportLimitKw !== undefined ? Math.max(0, config.exportLimitKw) : Infinity;

  const minSocKwh = capacityKwh * minSocFrac;
  const maxSocKwh = capacityKwh * maxSocFrac;
  const usableCapacityKwh = Math.max(0, maxSocKwh - minSocKwh);
  const startSocKwh = capacityKwh > 0 ? capacityKwh * initSocFrac : 0;

  // Determine unbuffered peak import & tariff price range for TOU/peak-shaving thresholds
  let unbufferedPeakImportKw = 0;
  let minImportPrice = Infinity;
  let maxImportPrice = -Infinity;
  for (let t = 0; t < n; t += 1) {
    const netDef = Math.max(0, (totalDemandKw[t] ?? 0) - (pvAcKw[t] ?? 0));
    if (netDef > unbufferedPeakImportKw) unbufferedPeakImportKw = netDef;
    const price = importPricePerKwh[t] ?? 0;
    if (price < minImportPrice) minImportPrice = price;
    if (price > maxImportPrice) maxImportPrice = price;
  }

  const peakShavingThresholdKw =
    config?.peakShavingThresholdKw !== undefined
      ? Math.max(0, config.peakShavingThresholdKw)
      : unbufferedPeakImportKw * 0.75;

  const touArbitrageProfitable =
    strategy === "tou_arbitrage" &&
    Number.isFinite(minImportPrice) &&
    Number.isFinite(maxImportPrice) &&
    minImportPrice < maxImportPrice * effectiveRte * 0.99;

  const touGridChargeTargetKwh =
    minSocKwh + usableCapacityKwh * clamp(config?.touGridChargeTargetSoc ?? 0.85, 0, 1);
  // Off-peak threshold: within 15% of minimum price; high-price threshold: above midpoint
  const offPeakCeiling = minImportPrice + (maxImportPrice - minImportPrice) * 0.15;
  const peakFloor = minImportPrice + (maxImportPrice - minImportPrice) * 0.55;

  const batteryChargeKw = new Float64Array(n);
  const batteryDischargeKw = new Float64Array(n);
  const batterySocKwh = new Float64Array(n);
  const gridImportKw = new Float64Array(n);
  const gridExportKw = new Float64Array(n);
  const curtailmentKw = new Float64Array(n);

  let soc = startSocKwh;
  let totalChargedKwh = 0;
  let totalDischargedKwh = 0;
  // Track only solar energy in the usable store. Starting charge has unknown
  // provenance and grid-charged kWh do not establish solar self-sufficiency.
  let storedSolarKwh = 0;
  let dischargedSolarKwh = 0;
  let directPvSelfConsumedKwh = 0;
  let totalGridImportKwh = 0;
  let totalGridExportKwh = 0;
  let totalCurtailmentKwh = 0;
  let peakGridImportKw = 0;
  let peakGridExportKw = 0;
  let maxBalanceError = 0;

  for (let t = 0; t < n; t += 1) {
    const pv = Math.max(0, pvAcKw[t] ?? 0);
    const load = Math.max(0, totalDemandKw[t] ?? 0);
    const price = importPricePerKwh[t] ?? 0;

    // Apply hourly self-discharge before dispatch
    if (capacityKwh > 0 && selfDischarge > 0 && soc > minSocKwh) {
      const sdLoss = Math.min(soc - minSocKwh, soc * selfDischarge);
      storedSolarKwh *= 1 - sdLoss / (soc - minSocKwh);
      soc -= sdLoss;
    }

    const directPv = Math.min(pv, load);
    directPvSelfConsumedKwh += directPv;
    const surplusPv = pv - directPv;
    const deficit = load - directPv;

    let chargeAc = 0;
    let dischargeAc = 0;
    let imp = 0;
    let exp = 0;
    let curt = 0;

    if (surplusPv > 0) {
      // Charge from surplus PV first
      if (capacityKwh > 0 && soc < maxSocKwh) {
        const roomDc = maxSocKwh - soc;
        const maxAcByRoom = roomDc / etaC;
        chargeAc = Math.min(surplusPv, maxChargeKw, maxAcByRoom);
        soc += chargeAc * etaC;
        storedSolarKwh += chargeAc * etaC;
      }
      const remainingSurplus = surplusPv - chargeAc;
      exp = Math.min(remainingSurplus, exportLimitKw);
      curt = Math.max(0, remainingSurplus - exp);
    } else if (deficit > 0) {
      const availDc = Math.max(0, soc - minSocKwh);
      const maxAcByEnergy = availDc * etaD;

      if (capacityKwh > 0 && maxAcByEnergy > 0) {
        if (strategy === "self_consumption") {
          dischargeAc = Math.min(deficit, maxDischargeKw, maxAcByEnergy);
        } else if (strategy === "peak_shaving") {
          // Discharge only to shave load above the peak ceiling; hold reserve below threshold
          if (deficit > peakShavingThresholdKw) {
            dischargeAc = Math.min(deficit - peakShavingThresholdKw, maxDischargeKw, maxAcByEnergy);
          } else {
            dischargeAc = 0;
          }
        } else if (strategy === "tou_arbitrage") {
          if (!touArbitrageProfitable || price >= peakFloor) {
            // Discharge during high/mid-peak prices (or flat rate fallback)
            dischargeAc = Math.min(deficit, maxDischargeKw, maxAcByEnergy);
          } else if (price > offPeakCeiling) {
            // Moderate price: serve deficit from battery
            dischargeAc = Math.min(deficit, maxDischargeKw, maxAcByEnergy);
          } else {
            // Off-peak hour: preserve battery and optionally pre-charge from grid
            dischargeAc = 0;
          }
        }
        if (dischargeAc > 0) {
          const solarFraction = clamp(storedSolarKwh / availDc, 0, 1);
          dischargedSolarKwh += dischargeAc * solarFraction;
          storedSolarKwh = Math.max(0, storedSolarKwh - dischargeAc * solarFraction / etaD);
          soc -= dischargeAc / etaD;
        }
      }

      imp = deficit - dischargeAc;

      // Peak-shaving overnight/off-peak grid recharge while staying under threshold
      if (
        strategy === "peak_shaving" &&
        capacityKwh > 0 &&
        dischargeAc === 0 &&
        imp < peakShavingThresholdKw &&
        soc < maxSocKwh
      ) {
        const headroomKw = peakShavingThresholdKw - imp;
        const roomDc = maxSocKwh - soc;
        const gridChargeAc = Math.min(headroomKw, maxChargeKw, roomDc / etaC);
        if (gridChargeAc > 0) {
          chargeAc = gridChargeAc;
          soc += gridChargeAc * etaC;
          imp += gridChargeAc;
        }
      }

      // Off-peak grid pre-charging under TOU arbitrage
      if (
        touArbitrageProfitable &&
        capacityKwh > 0 &&
        dischargeAc === 0 &&
        price <= offPeakCeiling &&
        soc < touGridChargeTargetKwh
      ) {
        const roomDc = touGridChargeTargetKwh - soc;
        const gridChargeAc = Math.min(maxChargeKw, roomDc / etaC);
        if (gridChargeAc > 0) {
          chargeAc = gridChargeAc;
          soc += gridChargeAc * etaC;
          imp += gridChargeAc;
        }
      }
    } else if (
      // Zero surplus and zero deficit (e.g. night with zero load), check TOU off-peak grid charging
      touArbitrageProfitable &&
      capacityKwh > 0 &&
      price <= offPeakCeiling &&
      soc < touGridChargeTargetKwh
    ) {
      const roomDc = touGridChargeTargetKwh - soc;
      const gridChargeAc = Math.min(maxChargeKw, roomDc / etaC);
      if (gridChargeAc > 0) {
        chargeAc = gridChargeAc;
        soc += gridChargeAc * etaC;
        imp += gridChargeAc;
      }
    }

    // Clamp tiny floating-point drift on SoC
    soc = capacityKwh > 0 ? clamp(soc, minSocKwh, maxSocKwh) : 0;

    // Verify exact hourly energy conservation invariant
    const supplySide = pv + imp + dischargeAc;
    const demandSide = load + chargeAc + exp + curt;
    const err = Math.abs(supplySide - demandSide);
    if (err > maxBalanceError) maxBalanceError = err;

    batteryChargeKw[t] = chargeAc;
    batteryDischargeKw[t] = dischargeAc;
    batterySocKwh[t] = soc;
    gridImportKw[t] = imp;
    gridExportKw[t] = exp;
    curtailmentKw[t] = curt;

    totalChargedKwh += chargeAc;
    totalDischargedKwh += dischargeAc;
    totalGridImportKwh += imp;
    totalGridExportKwh += exp;
    totalCurtailmentKwh += curt;
    if (imp > peakGridImportKw) peakGridImportKw = imp;
    if (exp > peakGridExportKw) peakGridExportKw = exp;
  }

  let totalPvKwh = 0;
  for (let t = 0; t < n; t += 1) totalPvKwh += Math.max(0, pvAcKw[t] ?? 0);

  const totalSelfConsumedKwh = Math.max(0, totalPvKwh - totalGridExportKwh - totalCurtailmentKwh);
  const netSocDelta = soc - startSocKwh;
  const totalLossesKwh = Math.max(0, totalChargedKwh - totalDischargedKwh - netSocDelta);
  const equivalentFullCycles = usableCapacityKwh > 0 ? totalDischargedKwh / usableCapacityKwh : 0;
  const peakImportReductionKw = Math.max(0, unbufferedPeakImportKw - peakGridImportKw);

  return {
    summary: {
      capacityKwh: roundN(capacityKwh, 3),
      usableCapacityKwh: roundN(usableCapacityKwh, 3),
      maxChargeKw: roundN(maxChargeKw, 3),
      maxDischargeKw: roundN(maxDischargeKw, 3),
      strategy,
      roundTripEfficiency: roundN(effectiveRte, 4),
      totalChargedKwh: roundN(totalChargedKwh, 3),
      totalDischargedKwh: roundN(totalDischargedKwh, 3),
      totalLossesKwh: roundN(totalLossesKwh, 3),
      equivalentFullCycles: roundN(equivalentFullCycles, 2),
      startSocKwh: roundN(startSocKwh, 3),
      endSocKwh: roundN(soc, 3),
      peakImportReductionKw: roundN(peakImportReductionKw, 3),
    },
    batteryChargeKw,
    batteryDischargeKw,
    batterySocKwh,
    gridImportKw,
    gridExportKw,
    curtailmentKw,
    pvServedLoadKwh: directPvSelfConsumedKwh + dischargedSolarKwh,
    directPvSelfConsumedKwh: roundN(directPvSelfConsumedKwh, 3),
    totalSelfConsumedKwh: roundN(totalSelfConsumedKwh, 3),
    totalGridImportKwh: roundN(totalGridImportKwh, 3),
    totalGridExportKwh: roundN(totalGridExportKwh, 3),
    totalCurtailmentKwh: roundN(totalCurtailmentKwh, 3),
    peakGridImportKw: roundN(peakGridImportKw, 3),
    peakGridExportKw: roundN(peakGridExportKw, 3),
    energyConservationMaxErrorKw: maxBalanceError,
    energyBalanced: maxBalanceError <= 1e-6,
  };
}
