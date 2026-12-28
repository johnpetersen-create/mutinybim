import { diskFileUrl } from "@permitzip/bim-object-store/disk";
import { valueOrThrow } from "@permitzip/bim-object-store/result";

/** A local file link does not expire; the tool still says how long it lasts, so a day is what it reports. */
export const LOCAL_LINK_SECONDS = 24 * 60 * 60;

/** Local downloads use file URLs and report a one-day lifetime. */
export function localFileLink(dir: string) {
  return (key: string) => ({ downloadUrl: valueOrThrow(diskFileUrl(dir, key)), expiresInSeconds: LOCAL_LINK_SECONDS });
}
