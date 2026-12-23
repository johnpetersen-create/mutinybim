import type { TextBlock } from "../annotation/text-note";
import type { Viewport } from "../documents";
import { activePackSet } from "../packs/scope";
import type { Primitive, TagPlacement } from "./sheet";
import type { ViewFrame } from "./views";

/** Private to a single proof call. Neither the scene nor its cache retains these inputs. */
export const proofViewports = Symbol("proofViewports");

export interface ProofViewport {
  readonly frame: ViewFrame;
  readonly texts: Extract<Primitive, { kind: "text" }>[];
  readonly tags: TagPlacement[];
  readonly blocks: TextBlock[];
}

export class ProofViewports extends Map<Viewport, ProofViewport> {
  readonly packs = activePackSet();
}
