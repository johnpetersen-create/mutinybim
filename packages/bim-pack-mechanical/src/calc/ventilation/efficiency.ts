// SPDX-License-Identifier: Apache-2.0
/** Shared by both ventilation calculators. Inputs are unrounded fractions. */
export function appendixAFactors(ep: number, er: number, ez: number) {
  return {
    fa: ep + (1 - ep) * er,
    fb: ep,
    fc: 1 - (1 - ez) * (1 - er) * (1 - ep),
  };
}

export function appendixAEfficiency(fa: number, fb: number, fc: number, xs: number, zdz: number): number {
  return (fa + xs * fb - zdz * fc) / fa;
}

/** ASHRAE 62.1 §6.2.5.3.1 and §6.2.5.3.2, introduced in Addendum f to 62.1-2016. */
export function simplifiedVrpEfficiency(diversity: number): number {
  return diversity < 0.6 ? 0.88 * diversity + 0.22 : 0.75;
}

export function simplifiedMinimumPrimaryCfm(voz: number): number {
  return 1.5 * voz;
}
