import { z } from "zod";

// Keep schema validation compatible with a strict, no-eval CSP.
z.config({ jitless: true });
await import("./main.js");
