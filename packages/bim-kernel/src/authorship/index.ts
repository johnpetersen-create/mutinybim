// Signatures, provenance and canonical digests live in the bim-authorship
// package. The kernel re-exports all of it from its old paths, plus the
// identity-provider extension point that needs the kernel's pack contract.
export * from "@permitzip/bim-authorship";
export { IDENTITY_PROVIDER_POINT, identityRegistryFor } from "./registry";
