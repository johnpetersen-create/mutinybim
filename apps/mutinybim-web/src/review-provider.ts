import { parseModelReviews, parseReviewList, parseReviewContext, parseReviewDetail, ReviewAccessDenied, ReviewContextChanged, type ModelReviewProvider, type ModelReviewTarget, type ReviewSelection } from "./model-reviews";

const MAX_RESPONSE = 512 * 1024;

/** A deployment can connect its own review service without replacing the editor.
 * The URL and credential belong to the server, never to page data or an assistant. */
export function configuredReviews(origin: string, env: NodeJS.ProcessEnv = process.env): ModelReviewProvider | undefined {
  const endpoint = env.MUTINYBIM_WEB_REVIEWS_URL;
  const key = env.MUTINYBIM_WEB_REVIEWS_KEY;
  const liveLists = env.MUTINYBIM_WEB_REVIEW_LIST_WATCH === "1";
  if (liveLists && (!endpoint || !key || env.MUTINYBIM_WEB_REVIEW_CONTEXT !== "1" ||
      env.MUTINYBIM_WEB_REVIEW_DETAILS !== "1" || env.MUTINYBIM_WEB_REVIEW_WATCH !== "1")) {
    throw new Error("[mutinybim-web] Live review lists require a review service, firm choices and live shared sheets");
  }
  if (endpoint === undefined && key === undefined) return undefined;
  const invalid = () => new Error("[mutinybim-web] Check the review service URL and dedicated key");
  if (!endpoint || !key || !/^[\x21-\x7e]{32,512}$/.test(key)) throw invalid();
  let url: URL;
  try { url = new URL(endpoint); } catch { throw invalid(); }
  const loopback = (host: string) => ["127.0.0.1", "localhost", "[::1]"].includes(host);
  const local = loopback(new URL(origin).hostname) && loopback(url.hostname);
  if (url.username || url.password || url.search || url.hash || url.origin === new URL(origin).origin ||
      (url.protocol !== "https:" && !(local && url.protocol === "http:"))) throw invalid();

  const contextUrl = new URL(url);
  contextUrl.pathname = url.pathname.replace(/\/$/, "") + "/context";
  const detailUrl = new URL(url);
  detailUrl.pathname = url.pathname.replace(/\/$/, "") + "/detail";
  const details = env.MUTINYBIM_WEB_REVIEW_CONTEXT === "1" && env.MUTINYBIM_WEB_REVIEW_DETAILS === "1";
  type Query = {
    selection?: ReviewSelection;
    contextVersion?: string;
    detailKey?: string;
    watchSignal?: AbortSignal;
    list?: { listKey?: string };
  };
  const send = (endpoint: URL, { userId, sessionId, modelId, branch, revision }: ModelReviewTarget,
    { selection, contextVersion, detailKey, watchSignal, list }: Query) =>
    fetch(endpoint, {
      method: "POST", redirect: "error", signal: watchSignal ?? AbortSignal.timeout(5000),
      headers: { "content-type": "application/json", authorization: "Bearer " + key, "x-review-session-id": sessionId,
        ...(list ? { "x-review-list-watch": "1" } : {}),
        ...(watchSignal ? { accept: "application/octet-stream" } : {}),
        ...(details && contextVersion ? { "x-review-details": "1" } : {}),
        ...(contextVersion ? { "x-review-context-version": contextVersion } : {}) },
      body: JSON.stringify({ userId, modelId, branch, revision, selection, detailKey, listKey: list?.listKey }),
    });
  const request = async (endpoint: URL, target: ModelReviewTarget, query: Query): Promise<unknown> => {
    const response = await send(endpoint, target, query);
    if (response.status !== 200 || !response.body || response.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
      await response.body?.cancel();
      if (response.status === 403 || response.status === 404) throw new ReviewAccessDenied();
      if (response.status === 409) throw new ReviewContextChanged();
      throw new Error("Reviews unavailable");
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > MAX_RESPONSE) throw new Error("Review response too large");
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  };
  const read: ModelReviewProvider = async (target, version) => {
    const body = await request(url, target, { contextVersion: version });
    if (!body || typeof body !== "object" || !("reviews" in body)) throw new Error("Invalid review response");
    return parseModelReviews(body.reviews, details && !!version);
  };
  if (env.MUTINYBIM_WEB_REVIEW_CONTEXT === "1") {
    read.context = async (target, selection) => parseReviewContext(await request(contextUrl, target, { selection }));
  }
  if (details) {
    read.detail = async (target, version, detailKey) =>
      parseReviewDetail(await request(detailUrl, target, { contextVersion: version, detailKey }), { detailKey, revision: target.revision });
  }
  if (details && env.MUTINYBIM_WEB_REVIEW_WATCH === "1") {
    const watchUrl = new URL(url);
    watchUrl.pathname = url.pathname.replace(/\/$/, "") + "/watch";
    read.watch = (target, version, detailKey, signal) => send(watchUrl, target, { contextVersion: version, detailKey, watchSignal: signal });
    if (liveLists) {
      read.listWatch = {
        read: async (target, version) => parseReviewList(await request(url, target, { contextVersion: version, list: {} })),
        watch: (target, version, listKey, signal) => send(watchUrl, target, { contextVersion: version, watchSignal: signal, list: { listKey } }),
      };
    }
  }
  return read;
}
