import { createHmac, randomUUID } from "node:crypto";
import { z } from "zod";

const maxTTL = 7200;
const timeoutMs = 2000;
const iceUrl = z
  .string()
  .max(512)
  .regex(/^(stun|stuns|turn|turns):[^\s@]+$/);
const server = z.object({
  urls: z.union([iceUrl, z.array(iceUrl).min(1).max(8)]),
  username: z.string().max(256).optional(),
  credential: z.string().max(1024).optional(),
});
const servers = z.array(server).max(8);
const cloudflareServer = server.refine(({ urls, username, credential }) =>
  [urls].flat().every((url) => /^stuns?:/.test(url) || Boolean(username && credential)),
);
const cloudflareAnswer = z.object({
  iceServers: z.union([z.array(cloudflareServer).min(1).max(8), cloudflareServer]),
});
export type IceProvider = (expires: number) => Promise<RTCIceServer[]>;

export interface IceSettings {
  /** What each setting's name starts with, such as MEETINGS for MEETINGS_TURN_URLS. */
  readonly prefix: string;
  /** The app's own public address. Set, permanent relay passwords are never handed to browsers. */
  readonly publicOrigin?: string;
}

export function httpsOrigin(value: string, setting: string) {
  if (!value.startsWith("https://") || !URL.canParse(value) || new URL(value).origin !== value)
    throw new Error(setting + " must be the exact HTTPS origin, without a trailing slash.");
  return value;
}

function configuredServers(json: string, setting: string): RTCIceServer[] {
  try {
    return servers.parse(JSON.parse(json));
  } catch {
    throw new Error(setting + " must be a JSON list of STUN or TURN server settings.");
  }
}

function stunOnly(list: RTCIceServer[]): RTCIceServer[] {
  return list.flatMap(({ urls }) => {
    const stun = [urls].flat().filter((url) => /^stuns?:/.test(url));
    return stun.length ? [{ urls: stun }] : [];
  });
}

async function readAnswer(response: Response): Promise<RTCIceServer[] | undefined> {
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return undefined;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > 64 * 1024) return undefined;
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const answer = cloudflareAnswer.safeParse(JSON.parse(Buffer.concat(chunks).toString("utf8")));
  return answer.success ? [answer.data.iceServers].flat() : undefined;
}

/**
 * How browsers find each other, from a server's settings: public discovery (STUN), and a relay (TURN)
 * for networks that block direct connections. Each call makes relay access that ends by `expires`.
 * Throws at startup when the settings don't add up. With none set, the answer is an empty list and
 * browsers connect directly where they can.
 */
export function iceProvider(env: NodeJS.ProcessEnv, { prefix, publicOrigin }: IceSettings, send = fetch): IceProvider {
  const setting = (name: string) => env[`${prefix}_${name}`];
  const configured = configuredServers(setting("ICE_SERVERS") ?? "[]", `${prefix}_ICE_SERVERS`);
  const stun = stunOnly(configured);
  const hasStatic = configured.some((s) => s.username !== undefined || s.credential !== undefined);
  if (publicOrigin && hasStatic)
    console.warn("Ignoring static ICE credentials in public mode. Configure short-lived TURN access.");

  const key = setting("CF_TURN_KEY_ID");
  const token = setting("CF_TURN_API_TOKEN");
  const origin = setting("CF_TURN_API_ORIGIN");
  const secret = setting("TURN_SHARED_SECRET");
  const urls = setting("TURN_URLS");
  if (key || token || origin || setting("CF_TURN_TTL_SECONDS")) {
    if (secret || urls) throw new Error("Choose one TURN provider.");
    if (!key || !/^[\w-]+$/.test(key) || !token?.trim() || !origin || origin === publicOrigin)
      throw new Error(`Set a separate ${prefix}_CF_TURN_API_ORIGIN, TURN key ID and API token.`);
    httpsOrigin(origin, `${prefix}_CF_TURN_API_ORIGIN`);
    const ttl = Number(setting("CF_TURN_TTL_SECONDS") ?? maxTTL);
    if (!Number.isSafeInteger(ttl) || ttl < 1)
      throw new Error(`${prefix}_CF_TURN_TTL_SECONDS must be a positive integer.`);
    const endpoint = origin + "/v1/turn/keys/" + key + "/credentials/generate-ice-servers";
    return async (expires) => {
      // Reserve the full request deadline for the provider to start its TTL.
      const remaining = Math.floor((expires - Date.now() - timeoutMs) / 1000);
      if (remaining < 1) return stun;
      try {
        const response = await send(endpoint, {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(timeoutMs),
          headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify({ ttl: Math.min(remaining, ttl, maxTTL) }),
        });
        const list = await readAnswer(response);
        if (
          list &&
          !list.some(({ urls, username, credential }) =>
            [urls, username, credential].flat().some((value) => value?.includes(token)),
          )
        )
          return list;
      } catch {
        // Provider errors can contain authorization headers. Never forward or log them.
      }
      return stun;
    };
  }
  if (secret || urls) {
    const parsed = z
      .array(iceUrl)
      .max(8)
      .safeParse(urls?.split(",").map((url) => url.trim()));
    if (!secret?.trim() || !parsed.success || !parsed.data.some((url) => /^turns?:/.test(url)))
      throw new Error(`Set ${prefix}_TURN_SHARED_SECRET and ${prefix}_TURN_URLS with a TURN relay.`);
    const relay = parsed.data.filter((url) => /^turns?:/.test(url));
    const discovery = stunOnly([{ urls: parsed.data }]);
    return async (expires) => {
      const now = Date.now();
      const expiry = Math.floor(Math.min(expires, now + maxTTL * 1000) / 1000);
      if (expiry <= now / 1000) return discovery;
      const username = expiry + ":" + randomUUID();
      // coturn's use-auth-secret wire format requires HMAC-SHA1.
      const credential = createHmac("sha1", secret).update(username).digest("base64");
      return [...discovery, { urls: relay, username, credential }];
    };
  }
  const fallback = publicOrigin && hasStatic ? stun : configured;
  return async () => fallback;
}
