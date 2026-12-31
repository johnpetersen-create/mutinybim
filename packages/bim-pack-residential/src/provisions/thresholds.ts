// SPDX-License-Identifier: Apache-2.0
import type { ModelState } from "@permitzip/bim-kernel";
import { activePackSet, type PackSet } from "@permitzip/bim-pack/runtime";
import { IRC_2021_PROVISION_SET_ID, RESIDENTIAL_CODE_VOCABULARY_ID, RESIDENTIAL_VERIFY_NOTICE } from "../ids";
import { chainParameters, chooseProvisionSet } from "./amendments";
import { IRC_2021_PROVISION_SET, type IrcParameterName } from "./irc-2021";

export interface ResidentialThresholds {
  readonly provisionSetId: string;
  readonly provisionLabel: string;
  readonly amendments: readonly string[];
  /** To print with every result: that the values need verifying, and anything a reviewer should know about the choice of set. */
  readonly notice: string;
  readonly egress: {
    readonly minAreaFt2: number;
    readonly minAreaGradeFt2: number;
    readonly minWidthIn: number;
    readonly minHeightIn: number;
    readonly maxSillIn: number;
  };
  readonly safetyGlazing: {
    readonly doorArcIn: number;
    readonly largeAreaFt2: number;
    readonly lowEdgeIn: number;
    readonly topEdgeIn: number;
    readonly wetHeightIn: number;
  };
  readonly habitable: {
    readonly minLightPct: number;
    readonly minVentPct: number;
  };
  readonly deckFooting: {
    readonly roundIn: number;
    readonly squareIn: number;
    readonly depthIn: number;
  };
  readonly separation: {
    readonly wallIn: number;
    readonly sprinkleredIn: number;
    readonly openingIn: number;
    readonly areaPct: number;
  };
  readonly guard: {
    readonly levelIn: number;
    readonly stairIn: number;
    readonly handrailMaxIn: number;
  };
  readonly stairGlass: {
    readonly heightIn: number;
    readonly offsetIn: number;
    readonly arcIn: number;
  };
  readonly deckLedger: {
    readonly defaultLiveLoadPsf: number;
    readonly defaultDeadLoadPsf: number;
    readonly minLedgerDepthIn: number;
  };
}

type Model = Pick<ModelState, "elements">;

function resolve(packSet: PackSet, model: Model | null): ResidentialThresholds {
  const { chosen, chain, notes } = chooseProvisionSet(packSet, model, RESIDENTIAL_CODE_VOCABULARY_ID, ["residential", "building"], IRC_2021_PROVISION_SET);

  const limits = chainParameters(chain);
  const amendments: string[] = [];
  for (const layer of chain) {
    if (!("base" in layer)) continue;
    for (const c of layer.changes) {
      if (c.change === "parameter") amendments.push(`${layer.label}: ${c.name} = ${String(c.value)} (${c.reason})`);
    }
  }
  const limit = (name: IrcParameterName): number => {
    const value = limits.get(name);
    if (value === undefined) throw new Error(`${IRC_2021_PROVISION_SET_ID} has no ${name}.`);
    return value;
  };

  return {
    provisionSetId: chosen.id,
    provisionLabel: chosen.label,
    amendments,
    notice: [RESIDENTIAL_VERIFY_NOTICE, ...notes].join(" "),
    egress: {
      minAreaFt2: limit("egress_min_area_ft2"),
      minAreaGradeFt2: limit("egress_min_area_grade_ft2"),
      minWidthIn: limit("egress_min_width_in"),
      minHeightIn: limit("egress_min_height_in"),
      maxSillIn: limit("egress_max_sill_in"),
    },
    safetyGlazing: {
      doorArcIn: limit("safety_glazing_door_arc_in"),
      largeAreaFt2: limit("safety_glazing_large_area_ft2"),
      lowEdgeIn: limit("safety_glazing_low_edge_in"),
      topEdgeIn: limit("safety_glazing_top_edge_in"),
      wetHeightIn: limit("safety_glazing_wet_height_in"),
    },
    habitable: {
      minLightPct: limit("habitable_min_light_pct"),
      minVentPct: limit("habitable_min_vent_pct"),
    },
    deckFooting: {
      roundIn: limit("deck_footing_round_in"),
      squareIn: limit("deck_footing_square_in"),
      depthIn: limit("deck_footing_depth_in"),
    },
    separation: {
      wallIn: limit("separation_wall_in"),
      sprinkleredIn: limit("separation_sprinklered_in"),
      openingIn: limit("separation_opening_in"),
      areaPct: limit("separation_area_pct"),
    },
    guard: {
      levelIn: limit("guard_level_in"),
      stairIn: limit("guard_stair_in"),
      handrailMaxIn: limit("guard_handrail_max_in"),
    },
    stairGlass: {
      heightIn: limit("stair_glass_height_in"),
      offsetIn: limit("stair_glass_offset_in"),
      arcIn: limit("stair_glass_arc_in"),
    },
    deckLedger: {
      defaultLiveLoadPsf: limit("deck_default_live_load_psf"),
      defaultDeadLoadPsf: limit("deck_default_dead_load_psf"),
      minLedgerDepthIn: limit("deck_min_ledger_depth_in"),
    },
  };
}

const NO_MODEL = {};
const cache = new WeakMap<PackSet, WeakMap<object, ResidentialThresholds>>();

/**
 * Residential limits for a model: the IRC 2021 screening values, with the
 * amendment for its recorded code of record and jurisdiction when an add-on
 * supplies one. Without a model, the screening values alone. Kept per add-on
 * set and model revision, because lint asks for every room and opening.
 */
export function resolveResidentialThresholds(model: Model | null = null): ResidentialThresholds {
  const packSet = activePackSet();
  const byModel = cache.get(packSet) ?? new WeakMap<object, ResidentialThresholds>();
  cache.set(packSet, byModel);
  const key = model?.elements ?? NO_MODEL;
  const known = byModel.get(key);
  if (known) return known;
  const resolved = resolve(packSet, model);
  byModel.set(key, resolved);
  return resolved;
}
