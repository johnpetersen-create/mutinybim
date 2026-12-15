/**
 * Starts the hosted MutinyBIM web app (see README.md for settings).
 *
 *   node --import tsx apps/mutinybim-web/src/server.ts      # http://127.0.0.1:3100
 */
import { valueOrThrow } from "@permitzip/bim-object-store/result";
import { createLocalWebStorage } from "./web-storage";
import { createApp } from "./app";
import { configuredReviews } from "./review-provider";
import { parseStorage, readConfig, senderDomain } from "./config";

const config = readConfig();
const settings = valueOrThrow(parseStorage(process.env));
// Disk deployments never load the S3 adapter.
const bucket = settings
  ? valueOrThrow(await import("./s3-object-store").then(({ openBucket }) => openBucket(settings)))
  : undefined;
const app = createApp(config, {
  storage: (context) => createLocalWebStorage(context, bucket),
  reviews: configuredReviews(config.origin),
});

let stopping = false;
async function stop(signal: string): Promise<void> {
  if (stopping) return;
  stopping = true;
  console.log(`[mutinybim-web] ${signal}: saving open models and stopping`);
  try {
    await app.close();
    process.exit(0);
  } catch (err) {
    console.error("[mutinybim-web] stopping cleanly failed", err);
    process.exit(1);
  }
}
process.on("SIGINT", () => void stop("SIGINT"));
process.on("SIGTERM", () => void stop("SIGTERM"));

app
  .listen()
  .then(() => {
    console.log(`[mutinybim-web] MutinyBIM at ${config.origin} (listening on ${config.host}:${config.port})`, {
      data: config.dataDir,
      storage: settings ? { bucket: settings.bucket, host: settings.endpoint.host, downloads: settings.downloads } : "disk",
      store: config.supabase?.secretKey ? "supabase-postgres" : "sqlite",
      auth: config.supabase ? (config.supabase.google ? ["supabase-email", "google"] : ["supabase-email"]) : ["email"],
      providers: config.providers.map((p) => p.id),
      trustProxy: Boolean(config.trustProxy),
      quote: config.quote ? config.quote.provider : "off",
      signup: config.signupOpen ? "open" : "closed",
      scripts: config.scripts?.mode ?? "sealed",
      mail: config.mail ? { kind: config.mail.kind, from: senderDomain(config.mail) } : "off",
    });
  })
  .catch((err: unknown) => {
    console.error("[mutinybim-web] failed to start", err);
    process.exit(1);
  });
