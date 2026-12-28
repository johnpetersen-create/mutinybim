// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import { fireBlockingOf } from "../fire-blocking/fire-blocking-from-model";
import { isFireBlocking } from "../fire-blocking/fire-blocking-settings";
import { gravityTransferOf } from "../gravity-transfer/transfer-from-model";
import { isGravityTransfer } from "../gravity-transfer/transfer-settings";
import { isLumberOrder, readLumberOrderSettings } from "../lumber-order/lumber-order-settings";
import { isFloorFraming } from "../wood-floor/floor-framing-settings";
import { isWallFraming } from "../wood-framing/wall-framing-settings";
import { isRoofFraming } from "../wood-roof/roof-framing-settings";

export type Elements = Readonly<Record<string, BimElement>>;
export const isWoodSet = (el: BimElement | undefined): el is BimElement => el !== undefined && (isWallFraming(el) || isFloorFraming(el) || isRoofFraming(el));

/** What names a house on a sheet: a set that lists its framing, or one framing set by itself. */
export const isHouseSubject = (el: BimElement | undefined): el is BimElement => el !== undefined && (isLumberOrder(el) || isFireBlocking(el) || isGravityTransfer(el) || isWoodSet(el));

/** The wall, floor and roof framing sets a subject lists, each once, as it lists them. Sets that are gone are kept: they are reported. */
export function houseSetsOf(elements: Elements, el: BimElement): readonly string[] {
  if (isWoodSet(el)) return [el.id];
  const ids = isLumberOrder(el) ? readLumberOrderSettings(el).settings?.sets.flatMap((id) => { const set = elements[id]; return set && isFireBlocking(set) ? houseSetsOf(elements, set) : [id]; })
    : isFireBlocking(el) ? fireBlockingOf(elements, el)?.settings.scope?.framing
      : gravityTransferOf(elements, el)?.settings.framing;
  return [...new Set(ids ?? [])];
}
