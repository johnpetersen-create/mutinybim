import { linkDesign, type BimElement, withUpgradePolicy, withoutUpgrades, type Command, type UpgradePolicy } from "@permitzip/bim-kernel";
import { peerHas, serverProtocol } from "./protocol-version";

/** What this server reads: the policy where no connected client narrows it, and the writer of an edit it makes itself. */
export const thisServerReads: UpgradePolicy = (feature) => peerHas(serverProtocol(), feature);

/**
 * Decide one command with record upgrades on edit (product decision 6):
 * gated steps run when `policy` says the peers read their shape. Undo
 * restores stored records exactly, so it never upgrades; the next edit does.
 * The sequencer (what is stored) and the client (its prediction) both decide through this.
 * `writer`: what the app that wrote the edit reads (absent: the policy).
 */
export function decideWithUpgrades<T>(command: Command, policy: UpgradePolicy, decide: () => T, writer: UpgradePolicy = policy): T {
  // Restore the exact stored shape on undo. Readability still depends on the
  // current peers, which may have changed since the original edit.
  return withUpgradePolicy(policy, command.type === "undo" ? () => withoutUpgrades(decide) : decide, writer);
}

/** Legacy service commands rejected this field, while catalog saves dropped it. */
function roleOf(value: unknown): "egc" | "ssbj" | undefined {
  if (typeof value !== "object" || value === null || !("conductors" in value)) return undefined;
  const c = value.conductors;
  if (typeof c !== "object" || c === null || !("groundRole" in c)) return undefined;
  return c.groundRole === "egc" || c.groundRole === "ssbj" ? c.groundRole : undefined;
}

export function savedGroundRole(el: BimElement | undefined): "egc" | "ssbj" | undefined {
  if (el?.kind === "service_link") return roleOf(linkDesign(el, "electrical"));
  if (el?.kind === "service_catalog" && el.trade === "electrical") return roleOf(el.entry);
  return undefined;
}

export function sendsGroundRole(command: Command): boolean {
  if (command.type === "batch_edits") return command.commands.some(sendsGroundRole);
  if (command.type === "save_catalog_entry") return roleOf(command.entry) !== undefined;
  if (command.type === "create_service_link" || command.type === "edit_service_link") {
    return roleOf(command.electrical) !== undefined || roleOf(command.design?.["electrical"]) !== undefined;
  }
  return false;
}
