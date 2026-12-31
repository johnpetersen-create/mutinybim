// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { text } from "../item-base";

/**
 * Configuration file format for known static pack registries
 * (`mutiny pack search --registries-file <file>` or `MUTINYBIM_PACK_REGISTRIES`).
 * Pure parser: reads no files and opens no connections.
 */

export const REGISTRIES_CONFIG_FORMAT = "mutinybim-registries";
export const REGISTRIES_CONFIG_VERSION = 1;

export const registryEntryConfigSchema = z.object({
  id: text(120).optional(),
  label: text(120).optional(),
  /** Local directory path or `http://` / `https://` base URL of a static registry. */
  location: text(500),
  /** Optional override identity registry file path or URL for this registry. */
  identityRegistry: text(500).optional(),
});
export type RegistryEntryConfig = z.infer<typeof registryEntryConfigSchema>;

export const registriesConfigSchema = z.object({
  format: z.literal(REGISTRIES_CONFIG_FORMAT),
  formatVersion: z.number().int().min(1),
  /** Default host identity registry file path or URL for verifying publisher identities. */
  identityRegistry: text(500).optional(),
  registries: z.array(registryEntryConfigSchema).max(100),
});
export type RegistriesConfig = z.infer<typeof registriesConfigSchema>;

export class RegistriesConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistriesConfigError";
  }
}

/** Validates a parsed JSON registries configuration document. */
export function parseRegistriesConfig(value: unknown, sourceLabel = "registries config"): RegistriesConfig {
  const parsed = registriesConfigSchema.safeParse(value);
  if (!parsed.success) {
    const details = parsed.error.issues.map((i) => `${i.path.join(".") || "(top)"}: ${i.message}`).join("; ");
    throw new RegistriesConfigError(`${sourceLabel} isn't a valid ${REGISTRIES_CONFIG_FORMAT} document: ${details}.`);
  }
  if (parsed.data.formatVersion > REGISTRIES_CONFIG_VERSION) {
    throw new RegistriesConfigError(
      `${sourceLabel} uses format version ${parsed.data.formatVersion}; this release supports version ${REGISTRIES_CONFIG_VERSION}.`,
    );
  }
  return parsed.data;
}
