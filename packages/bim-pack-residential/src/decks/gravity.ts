// SPDX-License-Identifier: Apache-2.0
/** IRC R507.1 and Table R507.3.1 note b use the greater of live or ground snow, plus dead. */
export function deckGravity(livePsf: number, deadPsf: number, groundSnowPsf: number | undefined) {
  const governingLiveOrSnowPsf = Math.max(livePsf, groundSnowPsf ?? 0);
  return { governingLiveOrSnowPsf, totalLoadPsf: deadPsf + governingLiveOrSnowPsf };
}
