// SPDX-License-Identifier: Apache-2.0
/**
 * ASHRAE Handbook — HVAC Applications Ch. 50 Table 7 & ASPE PEDH Vol. 2
 * commercial domestic hot water (DHW) heater recovery & storage tank sizing
 * (`plumbing.water_heater_sizing`) via `plumbing.waterHeaterSizing` and
 * `plumbing.placeWaterHeaterSizing`.
 *
 * Demonstrates:
 * 1. Office building ASHRAE Table 7 fixture count with condensing gas heater.
 * 2. Hotel peak shower demand with N+1 redundancy and 160 °F -> 120 °F mixing
 *    valve dilution (ASSE 1017 scald-control warning).
 * 3. Electric resistance fixed-tank check with recirculation piping heat loss
 *    and 480 V 3-phase full-load current.
 * 4. Placing live calculation blocks on a plumbing calculation sheet.
 *
 * Run it: `npm run example -- plumbing-water-heater-sizing`
 */
import { defineScript, documents, plumbing, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: {},
  parameters: {
    sheet: { type: "text", label: "Sheet number for live DHW sizing blocks", default: "P-510", maxLength: 20 },
  },
  run(ctx, params) {
    ctx.label("Size commercial DHW heaters and place live sizing blocks");
    ctx.note({
      publicNote:
        "Run ASHRAE Ch. 50 / ASPE Vol. 2 commercial DHW heater & storage tank sizing for an office building, a hotel with N+1 redundancy and mixing dilution, and an electric tank with recirculation loss, then place live calculation blocks on a plumbing sheet.",
    });

    const officeSpec = {
      buildingType: "office" as const,
      fixtures: [
        { fixtureType: "lavatory_public" as const, quantity: 20 },
        { fixtureType: "kitchen_sink" as const, quantity: 2 },
        { fixtureType: "service_sink" as const, quantity: 2 },
        { fixtureType: "shower" as const, quantity: 2 },
      ],
      coldWaterTempF: 50,
      storageTempF: 140,
      usableStorageFraction: 0.7,
      fuelType: "gas_condensing" as const,
      redundancy: "N" as const,
    };
    const office = plumbing.waterHeaterSizing(ctx, officeSpec);

    const hotelSpec = {
      buildingType: "hotel" as const,
      fixtures: [
        { fixtureType: "shower" as const, quantity: 40 },
        { fixtureType: "lavatory_private" as const, quantity: 40 },
        { fixtureType: "lavatory_public" as const, quantity: 4 },
        { fixtureType: "service_sink" as const, quantity: 2 },
        { fixtureType: "kitchen_sink" as const, quantity: 2 },
        { fixtureType: "dishwasher" as const, quantity: 1 },
      ],
      coldWaterTempF: 50,
      storageTempF: 160,
      deliveryTempF: 120,
      usableStorageFraction: 0.7,
      fuelType: "gas_condensing" as const,
      redundancy: "N+1" as const,
      activeUnits: 2,
    };
    const hotel = plumbing.waterHeaterSizing(ctx, hotelSpec);

    const electricCheck = plumbing.waterHeaterSizing(ctx, {
      peakDemandGph: 150,
      durationHours: 1,
      storageTankGal: 100,
      usableStorageFraction: 0.7,
      coldWaterTempF: 50,
      storageTempF: 140,
      recirculationLossBtuh: 12000,
      fuelType: "electric_resistance",
      voltageV: 480,
      phase: 3,
      proposed: { storageGal: 100, inputKw: 24 },
    });

    ctx.report("Commercial DHW water heater sizing", {
      office: {
        probableMaxGph: office.detail.probableMaxDemandGph,
        storageGal: office.detail.requiredStorageGal,
        recoveryGph: office.detail.requiredRecoveryGph,
        inputMbh: office.detail.totalInputMbh,
        gasCfh: office.detail.gasInputCfh,
      },
      hotel: {
        probableMaxGph: hotel.detail.probableMaxDemandGph,
        hotWaterFraction: hotel.detail.hotWaterFraction,
        storageDemandGph: hotel.detail.storageDemandGph,
        storageGal: hotel.detail.requiredStorageGal,
        units: hotel.detail.redundancy.totalUnits,
        perUnitInputMbh: hotel.detail.redundancy.perUnitInputMbh,
        warnings: hotel.warnings,
      },
      electricCheck: {
        requiredRecoveryGph: electricCheck.detail.requiredRecoveryGph,
        totalInputKw: electricCheck.detail.totalInputKw,
        electricAmps: electricCheck.detail.electricAmps,
        pass: electricCheck.pass,
      },
    });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "DHW WATER HEATER SIZING" });
    plumbing.placeWaterHeaterSizing(ctx, sheet, { x: units.mm(25), y: units.mm(20) }, officeSpec, {
      mark: "WH-1 (Office)",
    });
    plumbing.placeWaterHeaterSizing(ctx, sheet, { x: units.mm(440), y: units.mm(20) }, hotelSpec, {
      mark: "WH-2A/B/C (Hotel N+1)",
    });
  },
});
