// SPDX-License-Identifier: Apache-2.0

/**
 * What a room's people, lights and equipment give off, and how it splits: the
 * one set of inputs the EnergyPlus export and the built-in quick estimate read.
 *
 * Each input is the room's own value, else the default for the room's use, else
 * a general default, and says which. Defaults come from documents and files
 * shipped with EnergyPlus 26.1. One without such a source is `unverified`.
 */

/** `ElementCore.values` keys on a room. Shares are percents of the total. */
export const SPACE_GAIN_PARAM = {
  peopleActivity: "mechanical.people_activity",
  /** Total heat of one person, W: sensible and latent. */
  peopleHeatW: "mechanical.people_heat_w",
  peopleSensiblePct: "mechanical.people_sensible_pct",
  /** Percent of the sensible heat, as EnergyPlus takes it. */
  peopleRadiantPct: "mechanical.people_radiant_pct",
  lightMounting: "mechanical.light_mounting",
  lightingToReturnPct: "mechanical.lighting_to_return_pct",
  lightingRadiantPct: "mechanical.lighting_radiant_pct",
  lightingVisiblePct: "mechanical.lighting_visible_pct",
  equipmentRadiantPct: "mechanical.equipment_radiant_pct",
  equipmentLatentPct: "mechanical.equipment_latent_pct",
  equipmentVentedPct: "mechanical.equipment_vented_pct",
} as const;

const IO_REF = "EnergyPlus 26.1 Input Output Reference";
const DOE_MODELS = "DOE reference building models shipped with EnergyPlus 26.1";

/**
 * Total heat of one adult by activity, W. Where the table gives a range, the
 * middle of it is used, and that choice is ours, so it is unverified.
 */
export const PEOPLE_ACTIVITIES = {
  seated_quiet: { label: "Seated, quiet", heatW: 108, basis: `${IO_REF}, Table 1.29`, unverified: false },
  light_work: { label: "Office or classroom work", heatW: 120, basis: DOE_MODELS, unverified: false },
  standing: { label: "Standing, relaxed", heatW: 126, basis: `${IO_REF}, Table 1.29`, unverified: false },
  walking: { label: "Walking about", heatW: 180, basis: `${IO_REF}, Table 1.29`, unverified: false },
  cooking: { label: "Cooking", heatW: 189, basis: `${IO_REF}, Table 1.29, middle of 171 to 207 W`, unverified: true },
  lifting: { label: "Lifting and packing", heatW: 216, basis: `${IO_REF}, Table 1.29`, unverified: false },
  dancing: { label: "Dancing", heatW: 356, basis: `${IO_REF}, Table 1.29, middle of 252 to 459 W`, unverified: true },
  exercise: { label: "Exercise", heatW: 369, basis: `${IO_REF}, Table 1.29, middle of 315 to 423 W`, unverified: true },
  competitive_sport: { label: "Competitive sport", heatW: 657, basis: `${IO_REF}, Table 1.29, middle of 522 to 792 W (basketball)`, unverified: true },
} as const satisfies Readonly<Record<string, { readonly label: string; readonly heatW: number; readonly basis: string; readonly unverified: boolean }>>;
export type PeopleActivity = keyof typeof PEOPLE_ACTIVITIES;

/** Where the light's heat goes, by how it is mounted. Measured on fluorescent lights; recessed rows with a ceiling return plenum. */
export const LIGHT_MOUNTINGS = {
  recessed_lens: { label: "Recessed, lens", toReturn: 0.56, radiant: 0.12, visible: 0.2, basis: `${IO_REF}, Table 1.32, fixture 2` },
  recessed_louver: { label: "Recessed, louver", toReturn: 0.31, radiant: 0.22, visible: 0.2, basis: `${IO_REF}, Table 1.32, fixture 1` },
  recessed_direct_indirect: { label: "Recessed, direct/indirect", toReturn: 0.34, radiant: 0.17, visible: 0.16, basis: `${IO_REF}, Table 1.32, fixture 5` },
  surface: { label: "Surface", toReturn: 0, radiant: 0.27, visible: 0.23, basis: `${IO_REF}, Table 1.32, fixture 10` },
  pendant: { label: "Pendant", toReturn: 0, radiant: 0.32, visible: 0.23, basis: `${IO_REF}, Table 1.32, fixture 11` },
  pendant_indirect: { label: "Pendant, indirect", toReturn: 0, radiant: 0.32, visible: 0.25, basis: `${IO_REF}, Table 1.32, fixture 12` },
} as const satisfies Readonly<Record<string, { readonly label: string; readonly toReturn: number; readonly radiant: number; readonly visible: number; readonly basis: string }>>;
export type LightMounting = keyof typeof LIGHT_MOUNTINGS;

interface EquipmentShares {
  readonly radiant: number;
  readonly latent: number;
  readonly vented: number;
  readonly basis: string;
}
const PLUG: EquipmentShares = { radiant: 0.5, latent: 0, vented: 0, basis: DOE_MODELS };
const DINING: EquipmentShares = { radiant: 0.3, latent: 0.25, vented: 0, basis: `${DOE_MODELS} (restaurant dining)` };
/** The models also vent 20% through a hood. A hood isn't assumed here: the room states what it vents. */
const KITCHEN: EquipmentShares = { radiant: 0.3, latent: 0.25, vented: 0, basis: `${DOE_MODELS} (kitchen), without their 20% vented share` };

/** Defaults by space use, only where the source has that kind of room. */
const USE_DEFAULTS: Readonly<Record<string, { readonly activity?: PeopleActivity; readonly equipment?: EquipmentShares }>> = {
  office_space: { activity: "light_work", equipment: PLUG },
  conference_meeting: { activity: "light_work", equipment: PLUG },
  reception_area: { activity: "light_work", equipment: PLUG },
  telephone_data_entry: { activity: "light_work", equipment: PLUG },
  classroom_5_8: { activity: "light_work", equipment: PLUG },
  classroom_9_plus: { activity: "light_work", equipment: PLUG },
  lecture_classroom: { activity: "light_work", equipment: PLUG },
  art_classroom: { activity: "light_work", equipment: PLUG },
  computer_lab: { activity: "light_work", equipment: PLUG },
  media_center: { activity: "light_work", equipment: PLUG },
  retail_sales: { activity: "light_work", equipment: PLUG },
  corridor: { activity: "light_work", equipment: PLUG },
  toilet_public: { activity: "light_work", equipment: PLUG },
  storage: { activity: "light_work", equipment: PLUG },
  auditorium: { activity: "seated_quiet", equipment: PLUG },
  lecture_hall: { activity: "seated_quiet", equipment: PLUG },
  spectator_area: { activity: "seated_quiet" },
  gym_play_area: { activity: "exercise", equipment: PLUG },
  health_club_aerobics: { activity: "exercise" },
  health_club_weight_room: { activity: "exercise" },
  disco_dance_floor: { activity: "dancing" },
  restaurant_dining: { activity: "light_work", equipment: DINING },
  kitchen_cooking: { activity: "cooking", equipment: KITCHEN },
};

/** Where an input came from: the room, the room's use, or the general default. */
export type GainInputSource = "authored" | "space_use" | "default";

export interface GainInput<T> {
  readonly value: T;
  readonly source: GainInputSource;
  /** The document or file a default is from, in words. */
  readonly basis: string;
  /** A default nobody has checked against a source for this room. */
  readonly unverified: boolean;
}

export interface ResolvedRoomGainInputs {
  readonly people: {
    /** Null when the room states its heat per person and no activity. */
    readonly activity: PeopleActivity | null;
    /** Total heat of one person, W. */
    readonly heatW: GainInput<number>;
    /** Null: EnergyPlus works it out from the room's temperature. */
    readonly sensibleFraction: GainInput<number | null>;
    /** Share of the sensible heat. */
    readonly radiantFraction: GainInput<number>;
  };
  /** The four shares add up to 1. */
  readonly lighting: {
    readonly mounting: LightMounting | null;
    readonly returnFraction: GainInput<number>;
    readonly radiantFraction: GainInput<number>;
    readonly visibleFraction: GainInput<number>;
    readonly convectiveFraction: number;
  };
  /** The four shares add up to 1. */
  readonly equipment: {
    readonly radiantFraction: GainInput<number>;
    readonly latentFraction: GainInput<number>;
    /** Heat that leaves by a hood or exhaust and never reaches the room. */
    readonly ventedFraction: GainInput<number>;
    readonly convectiveFraction: number;
  };
  /** Stated values that can't be used, in words. The defaults stand in for them. */
  readonly problems: readonly string[];
}

const share = (v: number): number => Math.round(Math.min(1, Math.max(0, v)) * 10_000) / 10_000;

/** A room's gain inputs from its values and its space use. */
export function resolveRoomGainInputs(values: Readonly<Record<string, unknown>> | undefined, useId: string | undefined): ResolvedRoomGainInputs {
  const problems: string[] = [];
  const stated = (v: number): GainInput<number> => ({ value: v, source: "authored", basis: "Stated on the room", unverified: false });
  const percent = (key: string, words: string): number | undefined => {
    const v = values?.[key];
    if (v === undefined || v === null) return undefined;
    if (typeof v === "number" && v >= 0 && v <= 100) return share(v / 100);
    problems.push(`${words} must be from 0 to 100%, so the default is used.`);
    return undefined;
  };
  const choice = <K extends string>(key: string, table: Readonly<Record<K, unknown>>, words: string): K | null => {
    const v = values?.[key];
    if (v === undefined || v === null || v === "") return null;
    if (typeof v === "string" && Object.hasOwn(table, v)) return v as K;
    problems.push(`"${String(v)}" is not ${words}, so the default is used. Choose ${Object.keys(table).join(", ")}.`);
    return null;
  };
  const byUse = useId && Object.hasOwn(USE_DEFAULTS, useId) ? USE_DEFAULTS[useId] : undefined;

  const ownActivity = choice<PeopleActivity>(SPACE_GAIN_PARAM.peopleActivity, PEOPLE_ACTIVITIES, "a people activity");
  const activity = ownActivity ?? byUse?.activity ?? "light_work";
  const rate = PEOPLE_ACTIVITIES[activity];
  const ownHeat = values?.[SPACE_GAIN_PARAM.peopleHeatW];
  const heatOk = typeof ownHeat === "number" && ownHeat > 0 && ownHeat <= 1000;
  if (ownHeat !== undefined && ownHeat !== null && !heatOk) problems.push("Heat per person must be more than 0 and up to 1,000 W, so the activity's heat is used.");
  const sensible = percent(SPACE_GAIN_PARAM.peopleSensiblePct, "The sensible share of people's heat");
  const peopleRadiant = percent(SPACE_GAIN_PARAM.peopleRadiantPct, "The radiant share of people's heat");

  const mounting = choice<LightMounting>(SPACE_GAIN_PARAM.lightMounting, LIGHT_MOUNTINGS, "a light mounting");
  // Not stated: the split every export had before a room could state one.
  const light = mounting ? LIGHT_MOUNTINGS[mounting] : { toReturn: 0, radiant: 0.42, visible: 0.18, basis: "No mounting stated" };
  const lightDefault = (value: number): GainInput<number> => ({ value: share(value), source: mounting ? "authored" : "default", basis: light.basis, unverified: !mounting });
  let toReturn = percent(SPACE_GAIN_PARAM.lightingToReturnPct, "Lighting heat to return air");
  let lightRadiant = percent(SPACE_GAIN_PARAM.lightingRadiantPct, "The radiant share of the lights");
  let visible = percent(SPACE_GAIN_PARAM.lightingVisiblePct, "The visible share of the lights");
  if ((toReturn ?? 0) + (lightRadiant ?? 0) + (visible ?? 0) > 1.0001) {
    problems.push("The return, radiant and visible shares of the lights add up to more than 100%, so the defaults are used.");
    toReturn = lightRadiant = visible = undefined;
  }
  // Shares nobody stated keep their proportions in what the stated ones leave.
  const returnShare = toReturn ?? Math.min(light.toReturn, 1 - (lightRadiant ?? 0) - (visible ?? 0));
  const lightLeft = (1 - returnShare) / (1 - light.toReturn);
  const radiantShare = lightRadiant ?? Math.min(light.radiant * lightLeft, 1 - returnShare - (visible ?? 0));
  const visibleShare = visible ?? Math.min(light.visible * lightLeft, 1 - returnShare - radiantShare);

  const equipment = byUse?.equipment ?? { radiant: 0.3, latent: 0, vented: 0, basis: "No source for this use" };
  const equipmentDefault = (value: number): GainInput<number> => ({ value: share(value), source: byUse?.equipment ? "space_use" : "default", basis: equipment.basis, unverified: !byUse?.equipment });
  let vented = percent(SPACE_GAIN_PARAM.equipmentVentedPct, "The vented share of the equipment");
  let latent = percent(SPACE_GAIN_PARAM.equipmentLatentPct, "The latent share of the equipment");
  let radiant = percent(SPACE_GAIN_PARAM.equipmentRadiantPct, "The radiant share of the equipment");
  if ((vented ?? 0) + (latent ?? 0) + (radiant ?? 0) > 1.0001) {
    problems.push("The vented, latent and radiant shares of the equipment add up to more than 100%, so the defaults are used.");
    vented = latent = radiant = undefined;
  }
  const ventedShare = vented ?? equipment.vented;
  const latentShare = latent ?? Math.min((equipment.latent * (1 - ventedShare)) / (1 - equipment.vented), 1 - ventedShare - (radiant ?? 0));
  const equipmentRadiant = radiant ?? (equipment.radiant * (1 - ventedShare - latentShare)) / (1 - equipment.vented - equipment.latent);

  return {
    people: {
      activity: heatOk && !ownActivity ? null : activity,
      heatW: heatOk
        ? stated(ownHeat)
        : ownActivity
          ? { value: rate.heatW, source: "authored", basis: rate.basis, unverified: rate.unverified }
          : { value: rate.heatW, source: byUse?.activity ? "space_use" : "default", basis: rate.basis, unverified: rate.unverified || !byUse?.activity },
      sensibleFraction: sensible !== undefined ? stated(sensible) : { value: null, source: "default", basis: "EnergyPlus 26.1 Engineering Reference, equation 17.5, from the room's temperature", unverified: false },
      radiantFraction: peopleRadiant !== undefined ? stated(peopleRadiant) : { value: 0.3, source: "default", basis: `${IO_REF}, People: Fraction Radiant default`, unverified: false },
    },
    lighting: {
      mounting,
      returnFraction: toReturn !== undefined ? stated(toReturn) : lightDefault(returnShare),
      radiantFraction: lightRadiant !== undefined ? stated(lightRadiant) : lightDefault(radiantShare),
      visibleFraction: visible !== undefined ? stated(visible) : lightDefault(visibleShare),
      convectiveFraction: share(1 - returnShare - radiantShare - visibleShare),
    },
    equipment: {
      radiantFraction: radiant !== undefined ? stated(radiant) : equipmentDefault(equipmentRadiant),
      latentFraction: latent !== undefined ? stated(latent) : equipmentDefault(latentShare),
      ventedFraction: vented !== undefined ? stated(vented) : equipmentDefault(ventedShare),
      convectiveFraction: share(1 - ventedShare - latentShare - equipmentRadiant),
    },
    problems,
  };
}

/**
 * Sensible part of one person's heat at an air temperature, W: the correlation
 * EnergyPlus uses when no sensible share is stated (26.1 Engineering Reference, equation 17.5).
 */
export function personSensibleW(heatW: number, airTempC: number, sensibleFraction: number | null = null): number {
  if (sensibleFraction !== null) return heatW * sensibleFraction;
  const m = heatW;
  const t = airTempC;
  const s =
    6.461927 + 0.946892 * m + 0.0000255737 * m * m + 7.139322 * t - 0.0627909 * t * m +
    0.0000589172 * t * m * m - 0.19855 * t * t + 0.000940018 * t * t * m - 0.00000149532 * t * t * m * m;
  return Math.min(m, Math.max(0, s));
}
