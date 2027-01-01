import type { PackManifest } from "@permitzip/bim-pack/runtime";

export const GEOTECH_PACK_ID = "geotech" as const;

export const GEOTECH_MANIFEST: PackManifest = {
  id: GEOTECH_PACK_ID,
  name: "Geotechnical",
  version: "0.1.0",
  kernel: "^1.48.0",
  description: "Soil borings kept as they were logged, drawn at their real position on sections, with cover read from the proposed ground (opt-in).",
};

export const GEOTECH_KIND = { boring: "geotech.boring" } as const;
export const GEOTECH_CLASS = { boring: "geotech.boring" } as const;

export const GEOTECH_COMMAND = {
  placeBoring: "geotech.place_boring",
  reviseBoring: "geotech.revise_boring",
} as const;

export const GEOTECH_LINT = { boringNotPlaced: "geotech.boring_not_placed", boringNameShared: "geotech.boring_name_shared" } as const;

export const GEOTECH_READ = {
  borings: "geotech.borings",
  diggsBorings: "geotech.diggs_borings",
  showcaseCommands: "geotech.showcase_commands",
} as const;
