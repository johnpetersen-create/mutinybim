import type { ReadImportSource } from "@permitzip/bim-kernel";
import { readIfcSource, type IfcReadOptions } from "./import";
import { readStep } from "./read";

/** The schemas a file's header names, "" when it can't be read: a note about the file, so it never fails the read. */
function schemaOf(text: string): string {
  const data = /\bDATA\s*;/.exec(text);
  if (!data) return "";
  try {
    return readStep(`${text.slice(0, data.index)}DATA;ENDSEC;END-ISO-10303-21;`).schemas.join(", ").slice(0, 100);
  } catch {
    return "";
  }
}

/**
 * `readIfcSource` for a host that imports: what it reads also says which file it was read from and where the link sat,
 * so the import can keep both (`ifc_import`). `digest` is `sha384:<hex>` of the bytes `text` was decoded from.
 */
export function readIfcFile(text: string, digest: string, opts: IfcReadOptions): ReadImportSource {
  return { ...readIfcSource(text, opts), file: { digest, schema: schemaOf(text), ...(opts.placement ? { placement: { ...opts.placement } } : {}) } };
}
