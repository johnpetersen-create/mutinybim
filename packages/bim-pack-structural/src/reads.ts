/**
 * The Structural add-on's reads (`PACK_READ_POINT`): what a script reads with
 * `ctx.read("struct.load_path")`. The read runs the same gravity load path
 * the beam, column and footing fields show (`structuralLoadPath`), on the
 * script's working model: its slice and its own edits so far.
 *
 * The walk reads every member, deck, footing and equipment part, so a slice
 * that holds only some of them would give a smaller load with no warning. A
 * missing scope cannot establish completeness. The host must confirm
 * every kind contributing to the walk.
 */
import type { PackReadDef, PackRefusal, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { hasFootingReaction, missingLoadPathReadKinds, structuralLoadPath } from "./load-path";
import { SHEAR_PLATE_FABRICATION_READ } from "./fabrication";

export const LOAD_PATH_READ_ID = "struct.load_path";

const LOAD_PATH_INPUT = z.strictObject({});

const refuse = (refused: string): PackRefusal => ({ refused });

export const STRUCTURAL_READS: readonly PackReadDef[] = [
  {
    id: LOAD_PATH_READ_ID,
    label: "Structural: the gravity load path (beam reactions, column and footing loads, deflections, unsupported beam ends). A beam end bears on a column whose resolved top reaches its underside (directly or eccentrically against the column's side face, e.g. a spandrel on a column face), on a ledger beam's ledge (e.g. a double tee on an inverted-tee or L-beam ledge, transferring its reaction into the girder before the girder is solved), or on an explicitly named girder; a shared level alone is not enough. A column whose base meets a single measured beam's top face transfers its counted loads into that transfer beam at its plan station before the beam is solved; multiple measured beams under a column withhold the transfer and report the ambiguity (unmeasured beams without stated dimensions are noted and ignored). An end on a wood plate between two studs is shared between them by distance (startSupport or endSupport of kind plate, with each stud's share); the plate's bending is not checked, and problems names a phase in which nothing it can read carries the end. Forces are plain numbers in newtons and lengths in metres: units.in_(units.of('force', n, 'N'), 'lbf') gives pounds. Each beam's deflectionInputStatus says whether its deflections come from complete inputs (Modeled, Live incomplete, Live unavailable, Total unavailable, Unavailable). Footing load is null without a bearing column that carries a counted load. loadCounted false on a beam or column: no load was counted, so its zeros are not calculated results.",
    run(model, input, scope?: PackReadScope) {
      const p = LOAD_PATH_INPUT.safeParse(input ?? {});
      if (!p.success) return refuse(`${LOAD_PATH_READ_ID} takes no input; pass {} or nothing.`);
      if (!scope) return refuse("The host must confirm the model includes the complete frame before reading the load path.");
      // Existing unphased scripts remain complete. Without a demolition, all support
      // lifetimes overlap regardless of the order of the project's phases.
      const missing = missingLoadPathReadKinds(model.elements, scope);
      if (missing.length > 0) {
        return refuse(
          `the load path adds up every beam, column, deck, footing and piece of equipment, with the types they take their section and weight from, and this script's reads don't bring every ${missing.join(", ")}. Add ${missing.map((k) => `"${k}"`).join(", ")} to reads.kinds (or read all).`,
        );
      }
      const path = structuralLoadPath(model);
      return {
        ...path,
        pedestals: path.pedestals.map((f) => hasFootingReaction(f) ? f : { ...f, load: null }),
        footings: path.footings.map((f) => hasFootingReaction(f) ? f : { ...f, load: null }),
      };
    },
  },
  SHEAR_PLATE_FABRICATION_READ,
];
