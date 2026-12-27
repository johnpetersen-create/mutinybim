import type { TextBlock } from "../annotation/text-note";
import type { Viewport } from "../documents";
import { activePackSet } from "../packs/scope";
import type { Primitive, TagPlacement } from "./sheet";
import type { DrawnView, ViewFrame } from "./views";

/** Private to a single proof call. Neither the scene nor its cache retains these inputs. */
export const proofViewports = Symbol("proofViewports");

/**
 * Draw the sheet without hidden-line work: its text, notes, tags and filled
 * areas come out exactly as printed, but the lines that have to be tested
 * against what stands in front of them (solids in sections, elevations and 3D
 * views, and a plan's element lines) are left out. That test is most of what a
 * busy sheet costs, and Print Proof reads none of those lines.
 *
 * Kept off the package's exports so no screen or print can ask for it. A scene
 * drawn this way is never handed to a caller that didn't.
 */
export const withoutHiddenLines = Symbol("withoutHiddenLines");

export interface ProofViewport extends DrawnView {
  readonly frame: ViewFrame;
  readonly texts: Extract<Primitive, { kind: "text" }>[];
  readonly tags: TagPlacement[];
  readonly blocks: TextBlock[];
}

export class ProofViewports extends Map<Viewport, ProofViewport> {
  readonly packs = activePackSet();
}
