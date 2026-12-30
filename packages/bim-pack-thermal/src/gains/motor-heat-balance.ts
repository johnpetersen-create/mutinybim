// SPDX-License-Identifier: Apache-2.0
export interface MotorHeatBalanceSpec {
  readonly equipmentId: string;
  readonly source: string;
  readonly interval: string;
  readonly shaftW: number;
  readonly efficiency: number;
  readonly casingTo: string;
  readonly shaftTo: string;
  readonly roomId: string;
}

export interface MotorHeatBalanceResult {
  readonly equipmentId: string;
  readonly source: string;
  readonly interval: string;
  readonly electricalW: number;
  readonly casingLossW: number;
  readonly shaftW: number;
  readonly destinations: readonly { readonly id: string; readonly watts: number }[];
  readonly roomId: string;
  readonly roomGainW: number;
}

/** A steady operating point. Both destinations are final sinks, including any remote driven process. */
export function motorHeatBalance(spec: MotorHeatBalanceSpec): MotorHeatBalanceResult {
  const { equipmentId, source, interval, shaftW, efficiency, casingTo, shaftTo, roomId } = spec;
  for (const id of [equipmentId, source, interval, casingTo, shaftTo, roomId]) {
    if (typeof id !== "string" || !id.trim() || id !== id.trim()) {
      throw Error("Identify the equipment, source, interval, room and both final sinks without surrounding spaces.");
    }
  }
  if (!Number.isFinite(shaftW) || shaftW <= 0 || !Number.isFinite(efficiency) || efficiency <= 0 || efficiency > 1) {
    throw Error("Supply positive shaft watts and efficiency as a fraction above zero through one. Use measured input for idle losses.");
  }
  const electricalW = shaftW / efficiency;
  if (!Number.isFinite(electricalW)) throw Error("Electrical input exceeds the supported range.");
  const casingLossW = electricalW - shaftW;
  const destinations = casingTo === shaftTo
    ? [{ id: casingTo, watts: electricalW }]
    : [{ id: casingTo, watts: casingLossW }, { id: shaftTo, watts: shaftW }];
  const roomGainW = destinations.find(row => row.id === roomId)?.watts ?? 0;
  return { equipmentId, source, interval, electricalW, casingLossW, shaftW, destinations, roomId, roomGainW };
}
