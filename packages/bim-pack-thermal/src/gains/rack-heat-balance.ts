// SPDX-License-Identifier: Apache-2.0
export interface RackHeatBalanceSpec {
  readonly rackId: string;
  readonly source: string;
  readonly interval: string;
  /** What the rack cools, with the heat each takes out of its room. */
  readonly cases: readonly { readonly id: string; readonly roomId: string; readonly loadW: number }[];
  /** Electrical input to the compressors only. Case fans, lights and condenser fans are loads of their own. */
  readonly compressorW: number;
  /** Compressor heat that leaves through the casing, and the room it goes to. Absent: all of the input goes into the refrigerant. */
  readonly casing?: { readonly watts: number; readonly roomId: string };
  /** Where the condenser gives its heat off: a room, or a name such as "outdoors". Absent: not known, and never taken as outdoors. */
  readonly condenserTo?: string;
  readonly roomId: string;
}

export interface RackHeatBalanceResult {
  readonly rackId: string;
  readonly source: string;
  readonly interval: string;
  readonly caseLoadW: number;
  readonly compressorW: number;
  readonly casingLossW: number;
  /** What the condenser gives off. */
  readonly rejectedW: number;
  readonly condenserTo: string | null;
  readonly roomId: string;
  /** Heat into the chosen room: below zero where the cases take out more than comes back. Null while the condenser's place is not known. */
  readonly roomGainW: number | null;
  readonly missing: readonly string[];
}

/** A steady operating point: the condenser gives off what the cases take in plus the compressor input, less any casing loss. */
export function rackHeatBalance(spec: RackHeatBalanceSpec): RackHeatBalanceResult {
  const { rackId, source, interval, cases, compressorW, casing, condenserTo, roomId } = spec;
  for (const id of [rackId, source, interval, roomId, ...cases.flatMap((c) => [c.id, c.roomId]), ...(casing ? [casing.roomId] : []), ...(condenserTo === undefined ? [] : [condenserTo])]) {
    if (typeof id !== "string" || !id.trim() || id !== id.trim()) throw Error("Name the rack, source, interval, cases and rooms without surrounding spaces.");
  }
  if (cases.length === 0) throw Error("Give at least one case the rack cools.");
  if (new Set(cases.map((c) => c.id)).size !== cases.length) throw Error("Each case is counted once, so give each its own id.");
  if (![compressorW, ...cases.map((c) => c.loadW)].every((watts) => Number.isFinite(watts) && watts > 0)) throw Error("Give each case load and the compressor input in watts, above zero.");
  const casingLossW = casing?.watts ?? 0;
  if (!Number.isFinite(casingLossW) || casingLossW < 0 || casingLossW > compressorW) throw Error("The casing loss is part of the compressor input, so it can't be below zero or above it.");
  const caseLoadW = cases.reduce((sum, c) => sum + c.loadW, 0);
  const rejectedW = caseLoadW + compressorW - casingLossW;
  if (!Number.isFinite(rejectedW)) throw Error("The heat given off exceeds the supported range.");
  const takenOut = cases.reduce((sum, c) => sum + (c.roomId === roomId ? c.loadW : 0), 0);
  const roomGainW = condenserTo === undefined ? null : (condenserTo === roomId ? rejectedW : 0) + (casing?.roomId === roomId ? casingLossW : 0) - takenOut;
  return {
    rackId, source, interval, caseLoadW, compressorW, casingLossW, rejectedW, condenserTo: condenserTo ?? null, roomId, roomGainW,
    missing: condenserTo === undefined ? ["condenserTo: where the condenser gives its heat off"] : [],
  };
}
