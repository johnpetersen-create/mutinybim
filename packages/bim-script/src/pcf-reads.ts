// SPDX-License-Identifier: Apache-2.0
import { PCF_BLOCK_MAX_CHARS, PcfReadError, pcfUnderlayFrame, readPcfLinework, type ModelState, type PcfLinework } from "@permitzip/bim-kernel";
import { ScriptReadError, sliceHoldsAll } from "./slice";
import { ScriptRunError, type ScriptContext } from "./context";
import { assertKnownOptions } from "./option-keys";
import { onWorking, sliceOf } from "./working";

/** `documents.pcfLinework` input: the PCF's text, and optionally a calibrated linked drawing whose frame places the pipes. */
export interface PcfLineworkSpec {
  readonly text: string;
  /** A linked drawing id (`documents.underlays`). Absent: model mm equal the file's own mm. */
  readonly underlay?: string;
}

export type PcfLineworkRead = PcfLinework & { readonly underlayId?: string };

const SPEC_KEYS = new Set(["text", "underlay"]);

function checkSpec(spec: PcfLineworkSpec, helper: string): void {
  if (!spec || typeof spec !== "object") throw new ScriptRunError(`${helper}: give { text } with the PCF's text.`);
  assertKnownOptions(spec, SPEC_KEYS, helper);
  if (typeof spec.text !== "string" || spec.text.trim().length === 0) throw new ScriptRunError(`${helper}: text is empty. Give the PCF file's text.`);
  if (spec.underlay !== undefined && (typeof spec.underlay !== "string" || spec.underlay.trim().length === 0)) {
    throw new ScriptRunError(`${helper}: underlay is empty. Give a linked drawing id from documents.underlays, or leave it out to read the file's own coordinates.`);
  }
}

/** Read the straight pipes in a PCF the script supplies (#2388). Places nothing. */
export function pcfLinework(ctx: ScriptContext, spec: PcfLineworkSpec): PcfLineworkRead {
  const helper = "documents.pcfLinework";
  checkSpec(spec, helper);
  const read = (model: Pick<ModelState, "elements"> | null): PcfLineworkRead => {
    let toModel;
    if (spec.underlay !== undefined) {
      const id = spec.underlay.trim();
      const slice = sliceOf(ctx);
      if (model && !model.elements[id] && slice && !slice.complete && !sliceHoldsAll(slice, "drawing_underlay")) {
        throw new ScriptReadError(`${helper}: linked drawing ${id} wasn't read. Add "drawing_underlay" and "level" to reads.kinds (or read its id and its host) and run the script again.`);
      }
      const frame = pcfUnderlayFrame(model?.elements ?? {}, id);
      if ("refused" in frame) {
        // In a partial read a missing host may only be unread, not deleted.
        if (frame.hostMissing && slice && !slice.complete) {
          throw new ScriptReadError(`${helper}: linked drawing ${id}'s host (level, plane or view) wasn't read. Read its host too (reads.kinds "level", or its id) and run the script again.`);
        }
        throw new ScriptRunError(`${helper}: ${frame.refused} Pass an id from documents.underlays.`);
      }
      toModel = frame.toModel;
    }
    try {
      const result = readPcfLinework(spec.text, toModel);
      return spec.underlay !== undefined ? { ...result, underlayId: spec.underlay.trim() } : result;
    } catch (error) {
      if (error instanceof PcfReadError) throw new ScriptRunError(`${helper}: ${error.message}`);
      throw error;
    }
  };
  // Without an underlay the read needs no model; a hand-made test context has none.
  if (spec.underlay === undefined) return read(null);
  return onWorking(ctx, helper, (model) => read(model));
}

/** `documents.placePcfLinework` options. */
export interface PlacePcfLineworkOptions extends PcfLineworkSpec {
  readonly title: string;
  readonly id?: string;
}

/**
 * The live sheet block: the same read, run each time the sheet draws, so a
 * moved or recalibrated linked drawing reprints. The text is stored on the
 * block (at most 64 KiB); the file is read first so a bad one is refused here.
 */
export function pcfLineworkBlock(ctx: ScriptContext, opts: PlacePcfLineworkOptions) {
  const helper = "documents.placePcfLinework";
  if (!opts || typeof opts !== "object") throw new ScriptRunError(`${helper}: give { title, text }.`);
  assertKnownOptions(opts, new Set([...SPEC_KEYS, "title", "id"]), helper);
  if (typeof opts.title !== "string" || !opts.title.trim() || opts.title.trim().length > 120) throw new ScriptRunError(`${helper}: title is empty or longer than 120 characters.`);
  if (typeof opts.text === "string" && opts.text.length > PCF_BLOCK_MAX_CHARS) {
    throw new ScriptRunError(`${helper}: a sheet block holds at most ${PCF_BLOCK_MAX_CHARS.toLocaleString("en-US")} characters of PCF text. Read the larger file with documents.pcfLinework instead.`);
  }
  pcfLinework(ctx, { text: opts.text, ...(opts.underlay !== undefined ? { underlay: opts.underlay } : {}) });
  return {
    template: opts.title.trim(),
    title: opts.title.trim(),
    table: { kind: "pcf_linework" as const, title: opts.title.trim(), text: opts.text, ...(opts.underlay !== undefined ? { underlayId: opts.underlay.trim() } : {}) },
  };
}
