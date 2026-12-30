import { createHash } from "node:crypto";
import { checkIfcIds, MAX_IDS_CHECK_IDS_BYTES, MAX_IDS_CHECK_IFC_BYTES, type IdsNotCheckedCode, type IfcIdsCheck } from "@permitzip/bim-ifc/ids-check";

// The offline command's receipt around the shared IDS reader in bim-ifc (#408, #2146). The reader itself is
// pure; this pins both files to the recorded SHA-256 before reading them.
export const MAX_PINNED_IFC_BYTES = MAX_IDS_CHECK_IFC_BYTES;
export const MAX_PINNED_IDS_BYTES = MAX_IDS_CHECK_IDS_BYTES;
export const SHA256 = /^[\da-f]{64}$/i;

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type NotChecked = "pin-mismatch" | IdsNotCheckedCode;

interface Receipt {
  readonly profile: "ids-1.0-ifc-door/v2";
  readonly pins: { readonly ifcSha256: string; readonly idsSha256: string };
}

export type IdsCheckResult = Receipt & (
  | { readonly status: "not-checked"; readonly code: NotChecked; readonly reason: string }
  | Exclude<IfcIdsCheck, { status: "not-checked" }>
);

/** Check the supplied, pinned bytes. Nothing is re-exported, looked up or uploaded. */
export function checkPinnedIfcIds(ifc: Uint8Array, ids: Uint8Array, pins: Receipt["pins"]): IdsCheckResult {
  const base = { profile: "ids-1.0-ifc-door/v2", pins: { ifcSha256: pins.ifcSha256.toLowerCase(), idsSha256: pins.idsSha256.toLowerCase() } } as const;
  const notChecked = (code: NotChecked, reason: string): IdsCheckResult => ({ ...base, status: "not-checked", code, reason });
  if (ifc.length > MAX_PINNED_IFC_BYTES || ids.length > MAX_PINNED_IDS_BYTES) return notChecked("input-limit", "The files exceed this verifier's 16 MiB IFC or 64 KiB IDS limit.");
  if (!SHA256.test(base.pins.ifcSha256) || digest(ifc) !== base.pins.ifcSha256) return notChecked("pin-mismatch", "The IFC bytes do not match the recorded SHA-256.");
  if (!SHA256.test(base.pins.idsSha256) || digest(ids) !== base.pins.idsSha256) return notChecked("pin-mismatch", "The IDS bytes do not match the recorded SHA-256.");
  return { ...base, ...checkIfcIds(ifc, ids) };
}
