// SPDX-License-Identifier: Apache-2.0
/**
 * Linked IFC files for scripts on the local demo. The dev server keeps the files a person links in the editor and
 * reads them with the same reader the hosted app uses (`@permitzip/bim-mcp/linked-ifc`); this asks it, over the
 * same loopback address as its model server, so `ctx.model.linkedElements()` and the other linked reads answer
 * locally as they do hosted. Only a model server on this computer is asked; its key, if any, is never sent.
 */
import { z } from "zod";
import type { LinkedSurfaceSource } from "@permitzip/bim-kernel";
import { parseBranchModelId } from "@permitzip/bim-kernel";
import type { LinkedPointSample } from "@permitzip/bim-script";
import type { BimToolHost } from "../host";
import type { UnreadLink } from "../linked-ifc/surfaces";

type LinkedSurfaces = NonNullable<BimToolHost["linkedSurfaces"]>;
type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const ROUTE = "/api/local/linked-models/surfaces";
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);
/** The note a copy gets when its read is refused, as the hosted app words it. */
export const LOCAL_COPY_LINKS_UNVERIFIED = "Linked models are read on Main or on a copy of it. Linked clashes on this copy are unverified.";
/** An older dev server, or another model server on this computer, without the linked read. */
export const NO_LOCAL_LINKS = "This model server keeps no linked IFC files. Linked objects were not checked. Verify references in the editor.";
/** The dev server is reached but serves another model: its links were not read. */
export const LOCAL_MODEL_NOT_SERVED = "The local dev server doesn't serve this model, so its linked IFC files were not read. Linked objects were not checked.";

/** The dev server's own address for a model server URL on this computer (ws → http), else null. */
export function devServerOrigin(modelServer: string): string | null {
  let url: URL;
  try { url = new URL(modelServer); } catch { return null; }
  const protocol = url.protocol === "ws:" ? "http:" : url.protocol === "wss:" ? "https:" : null;
  if (!protocol || !LOOPBACK.has(url.hostname)) return null;
  return `${protocol}//${url.host}`;
}

interface Answer {
  readonly sources: readonly LinkedSurfaceSource[];
  readonly note: string | null;
  readonly samples?: readonly LinkedPointSample[];
  readonly currentRevisions?: readonly string[];
  readonly registrationEmpty?: true;
  readonly unread?: readonly UnreadLink[];
  readonly guarded: boolean;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const unreadLinkSchema: z.ZodType<UnreadLink> = z.object({ linkId: z.string(), label: z.string(), revision: z.string() });
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === "string");

/** The dev server's answer, checked for shape: anything else reads as no linked models. */
function answerOf(body: unknown): Answer | null {
  if (!isRecord(body) || !Array.isArray(body.sources) || !(body.note === null || typeof body.note === "string")) return null;
  const sources = body.sources.filter((s): s is LinkedSurfaceSource =>
    isRecord(s) && typeof s.modelId === "string" && typeof s.label === "string" && Array.isArray(s.elements));
  if (sources.length !== body.sources.length) return null;
  if (body.currentRevisions !== undefined && !strings(body.currentRevisions)) return null;
  if (body.samples !== undefined && !Array.isArray(body.samples)) return null;
  const unread = z.array(unreadLinkSchema).optional().safeParse(body.unread);
  if (!unread.success) return null;
  return {
    sources, note: body.note, guarded: body.guarded === true,
    ...(Array.isArray(body.samples) ? { samples: body.samples as LinkedPointSample[] } : {}),
    ...(strings(body.currentRevisions) ? { currentRevisions: body.currentRevisions } : {}),
    ...(body.registrationEmpty === true ? { registrationEmpty: true as const } : {}),
    ...(unread.data ? { unread: unread.data } : {}),
  };
}

/**
 * `linkedSurfaces` for a local host whose models live on the dev server at `modelServer`, or undefined when that
 * server is not on this computer. Main reads its own links; a copy reads Main's, pinned or as they stand, and the
 * preview and the approved edit both check again that the links are unchanged (`verify`), as hosted.
 */
export function devServerLinkedSurfaces(modelServer: string, fetchImpl: Fetch = fetch): LinkedSurfaces | undefined {
  const origin = devServerOrigin(modelServer);
  if (!origin) return undefined;
  const read = async (projectId: string, points?: readonly { xMm: number; yMm: number }[], expected?: readonly string[] | "current"): Promise<Answer> => {
    const response = await fetchImpl(origin + ROUTE, {
      method: "POST", headers: { "content-type": "application/json" }, redirect: "error",
      body: JSON.stringify({ projectId, ...(points ? { points } : {}), ...(expected ? { expected } : {}) }),
    });
    if (response.status === 404) {
      // The dev server marks a model it doesn't serve; any other 404 is a server without the route.
      const body: unknown = await response.json().catch(() => null);
      return { sources: [], note: isRecord(body) && body.notServed === true ? LOCAL_MODEL_NOT_SERVED : NO_LOCAL_LINKS, guarded: false };
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`The local server could not read its linked models (HTTP ${response.status}).`);
    }
    const answer = answerOf(await response.json());
    if (!answer) throw new Error("The local server's linked models answer was not readable.");
    return answer;
  };
  const revisions = async (projectId: string): Promise<readonly string[] | null> => {
    const response = await fetchImpl(`${origin}${ROUTE}/revisions?projectId=${encodeURIComponent(projectId)}`, { redirect: "error" });
    if (!response.ok) {
      await response.body?.cancel();
      return null;
    }
    const body: unknown = await response.json();
    return isRecord(body) && strings(body.revisions) ? body.revisions : null;
  };
  return async (_extra, _project, modelId, points, pins) => {
    const copy = modelId ? parseBranchModelId(modelId) : null;
    // Main reads its own links; pins are only for a copy.
    if (!modelId || (!copy && pins)) return { sources: [], note: LOCAL_COPY_LINKS_UNVERIFIED };
    const model = copy ? copy.baseModelId : modelId;
    const answer = await read(model, points, copy ? (pins ?? "current") : undefined);
    const { guarded, ...result } = answer;
    if (!copy || !guarded) return result;
    // The links this copy read, checked again after the script and before an approved edit saves.
    const readRevisions = [...result.sources.flatMap((s) => (s.revision ? [s.revision] : [])), ...(result.unread ?? []).map((l) => l.revision)];
    return {
      ...result,
      verify: async () => {
        try {
          const now = await revisions(model);
          return !!now && now.length === readRevisions.length && now.every((r) => readRevisions.includes(r));
        } catch { return false; }
      },
    };
  };
}
