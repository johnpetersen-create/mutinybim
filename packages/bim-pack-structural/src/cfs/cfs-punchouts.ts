// SPDX-License-Identifier: Apache-2.0
import type { CfsPunchouts } from "./cfs-wall-members";
import { parseCfsDesignation, type CfsParse } from "./cfs-section";

/**
 * Starting points for the holes a mill punches. Every maker sets its own, so a
 * preset is a proposal to compare with the maker's sheet:
 *
 * - `standard`: the common pattern, 1-1/2 in wide (3/4 in up to a 2-1/2 in web) by 4 in, at 24 in, the first at 24 in from the bottom.
 * - `largest`: the largest hole the framing standard lets a mill leave unreinforced (S240-20 A5.9): half the web or 2-1/2 in, by 4-1/2 in.
 *
 * Both keep every hole's near edge at least 10 in from an end.
 */
export type CfsPunchoutPreset = "standard" | "largest";

export function cfsPunchouts(preset: CfsPunchoutPreset, stud: string | CfsParse): CfsPunchouts | { readonly refused: string } {
  const p = typeof stud === "string" ? parseCfsDesignation(stud) : stud;
  if (!p.ok) return { refused: p.reason };
  const web = p.shape.webIn;
  const widthIn = preset === "standard" ? (web > 2.5 ? 1.5 : 0.75) : Math.min(web / 2, 2.5);
  return { widthIn, lengthIn: preset === "standard" ? 4 : 4.5, spacingIn: 24, firstIn: 24, endClearIn: 10 };
}
