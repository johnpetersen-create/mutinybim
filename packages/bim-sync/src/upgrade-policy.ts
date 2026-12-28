import { withUpgradePolicy, withoutUpgrades, type Command, type UpgradePolicy } from "@permitzip/bim-kernel";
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
