import type { PackManifest } from "@permitzip/bim-pack/runtime";

export const FABRIC_PACK_ID = "fabric" as const;

export const FABRIC_MANIFEST: PackManifest = {
  id: FABRIC_PACK_ID,
  name: "Tensile Fabric (Cable Net)",
  version: "0.1.0",
  kernel: "^1.15.0",
  description:
    "Cable-net form-finding by the linear Force Density Method, carried down masts and stays to the ground (opt-in). Not a fabric membrane solver; does not model wind, stretch, buckling, or cutting patterns.",
};

export const FABRIC_CALC = {
  forceDensity: "fabric.force_density",
  sailToGround: "fabric.sail_to_ground",
} as const;

export const FABRIC_SHEET = {
  cableNet: "fabric.cable_net_calc",
  sailToGround: "fabric.sail_to_ground_calc",
} as const;

export const FABRIC_CHART_SOURCE = {
  sailLines: "fabric.sail_lines",
} as const;

export const FABRIC_CHART_SPACE = {
  sailView: "fabric.sail_view",
} as const;

export const FABRIC_READ = {
  showcaseCommands: "fabric.showcase_commands",
  fourCornerNet: "fabric.four_corner_net",
  footingReaction: "fabric.footing_reaction",
} as const;
