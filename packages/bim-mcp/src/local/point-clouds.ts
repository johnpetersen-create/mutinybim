import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { SCAN_SHOWCASE_FILE, SCAN_SHOWCASE_LINK } from "@permitzip/bim-first-party/seed";
import { readScanCloud, ScanReadError, SCAN_LIMITS, scanLinkProblem, type ScanCloud, type ScanLink } from "@permitzip/bim-kernel";
import type { ScriptToolHost } from "../host";

/**
 * Linked point clouds on this computer (#2272, first slice): a link names a file here and keeps what the person
 * stated about it (`ScanLink`: unit, placement, digest). A script's run gets each cloud it asks for as a bounded
 * sample, read only after the file's bytes match the link's digest. The script never opens the file.
 */
export interface LocalPointCloudLink {
  readonly link: ScanLink;
  /** The file on this computer. */
  readonly file: string;
  /** Required for private scans. Only the bundled synthetic fixture is available without a target. */
  readonly target?: { readonly projectId: string; readonly modelId: string };
}

/** The local demo's links: the Showcase's synthetic room scan, from the kit's example fixtures. Offered to every model. */
export function demoPointCloudLinks(repoRoot: string): readonly LocalPointCloudLink[] {
  return [{ link: SCAN_SHOWCASE_LINK, file: join(repoRoot, "packages/bim-script/examples/fixtures", SCAN_SHOWCASE_FILE) }];
}

/** A `pointClouds` provider over these links. Reuse decoded samples only after rechecking the file on every run. */
export function localPointClouds(links: readonly LocalPointCloudLink[]): NonNullable<ScriptToolHost["pointClouds"]> {
  const decoded = new Map<ScanLink, ScanCloud>();
  const load = async ({ link, file }: LocalPointCloudLink): Promise<ScanCloud> => {
    const problem = scanLinkProblem(link);
    if (problem) throw new ScanReadError(problem);
    const handle = await open(file, "r");
    try {
      const info = await handle.stat();
      if (!info.isFile()) throw new ScanReadError(`Point cloud ${link.id} must be a regular file.`);
      if (info.size > SCAN_LIMITS.bytes) throw new ScanReadError(`Point cloud ${link.id} is over 250 MB.`);
      // Keep only a bounded scratch buffer on repeat reads. Always hash the actual bytes,
      // even if a replacement has the same size and timestamp as the previous scan.
      const cached = decoded.get(link);
      const blockSize = 1024 * 1024;
      const bytes = Buffer.alloc(cached ? Math.min(info.size, blockSize) : info.size);
      const hash = createHash("sha384");
      let offset = 0;
      while (offset < info.size) {
        const start = cached ? 0 : offset;
        const { bytesRead } = await handle.read(bytes, start, Math.min(blockSize, info.size - offset), offset);
        if (!bytesRead) break;
        hash.update(bytes.subarray(start, start + bytesRead));
        offset += bytesRead;
      }
      if (offset !== info.size || (await handle.stat()).size !== info.size || `sha384:${hash.digest("hex")}` !== link.digest) {
        throw new ScanReadError(`Point cloud ${link.id}: the file no longer matches the digest it was linked with. Link it again.`);
      }
      if (cached) return cached;
      const cloud = readScanCloud(bytes, link);
      decoded.set(link, cloud);
      return cloud;
    } finally {
      await handle.close();
    }
  };
  return async (_extra, projectId, modelId, wanted) => {
    // Check before opening a file or reporting its existence. Working copies have distinct model ids.
    const visible = links.filter(({ link, target }) => target
      ? target.projectId === projectId && target.modelId === modelId
      : link === SCAN_SHOWCASE_LINK);
    const chosen = wanted === true ? visible : visible.filter((l) => wanted.includes(l.link.id));
    const missing = wanted === true ? [] : wanted.filter((id) => !visible.some((l) => l.link.id === id));
    const clouds: ScanCloud[] = [];
    const notes: string[] = [];
    if (missing.length) notes.push(`No point cloud is linked as ${missing.join(", ")} here.`);
    for (const l of chosen) {
      try {
        clouds.push(await load(l));
      } catch (err) {
        notes.push(err instanceof ScanReadError ? err.message : `Point cloud ${l.link.id} could not be read. Check the file and its permissions on this computer.`);
      }
    }
    if (clouds.some((c) => c.synthetic)) notes.push("A linked point cloud here is synthetic (made up for the demo), not a survey of a real building.");
    return { clouds, note: notes.length ? notes.join(" ") : null };
  };
}
