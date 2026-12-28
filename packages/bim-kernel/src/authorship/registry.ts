import { UNSIGNED_PROVIDER, IdentityProviderRegistry, type IdentityProviderDef } from "@permitzip/bim-authorship";
import { defineExtensionPoint } from "../packs/contract";
import type { PackSet } from "../packs/set";

// The registry class moved to the bim-authorship package; the kernel keeps
// the pack extension point, which needs the kernel's pack contract.
export { IdentityProviderError, IdentityProviderRegistry } from "@permitzip/bim-authorship";

/**
 * Identity providers (contract 1.6.0): another firm's login, a certificate
 * authority, a board's credential wallet. An add-on's provider ids carry its
 * namespace ("acme.oidc"); a host hands its own to the registry
 * in its process. The built-in `unsigned` provider is always there.
 */
export const IDENTITY_PROVIDER_POINT = defineExtensionPoint<IdentityProviderDef>({
  id: "kernel.identity_provider",
  version: 1,
  label: "Identity providers",
  idOf: (p) => p.id,
  builtins: () => [UNSIGNED_PROVIDER],
});

/** A registry with a model's pack set's providers (built-ins included), then the host's own. */
export function identityRegistryFor(set: PackSet, host: readonly IdentityProviderDef[] = []): IdentityProviderRegistry {
  return new IdentityProviderRegistry([...set.items(IDENTITY_PROVIDER_POINT), ...host]);
}
