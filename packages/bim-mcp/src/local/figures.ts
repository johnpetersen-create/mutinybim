import { figureFolder, withPeople } from "@permitzip/bim-library/node";
import { meshFileBodies } from "@permitzip/bim-kernel";
import { figuresFrom, type OfferedFigures } from "@permitzip/bim-script/offered-figures";
import type { InMemoryModelServerOptions } from "./model-server";

/** Figures to place by name on this computer: the people who come with MutinyBIM, and those in the folder `MUTINYBIM_FIGURES_DIR` names (docs/OFFERED-FIGURES.md). */
export function localFigures(): Promise<OfferedFigures> {
  const dir = process.env.MUTINYBIM_FIGURES_DIR, own = dir ? figureFolder(dir) : null;
  return figuresFrom(own, withPeople(own ?? undefined));
}

/** Their files for models served in this process, which keeps a model's files in memory. */
export function bringsHere(figures: OfferedFigures): NonNullable<InMemoryModelServerOptions["bringFiles"]> {
  return (modelId, digests) => figures.bring(digests, async (files) => {
    for (const { digest, read } of files) {
      const refused = meshFileBodies.has(modelId, digest) ? null : meshFileBodies.add(modelId, digest, await read());
      if (refused !== null) return refused;
    }
    return null;
  });
}
