/**
 * One script-reference lookup, in its own process: the second program in
 * `script-child.cjs.bundle`, run with `--discovery`. It holds the reference's
 * text and the catalog the build wrote (`buildLookupCatalog`), never the
 * kernel's commands or an add-on's code: a lookup has a small memory cap.
 */
import { withPackSet } from "@permitzip/bim-kernel/packs";
import { PREBUILT_LOOKUP_CATALOG, catalogAddOns, scriptAddOnsSchema } from "@permitzip/bim-script/lookup";
import { answerOnce, scriptErrorWords } from "./answer-once";
import { discover } from "./discovery";
import { installPinnedAddOns } from "./install-add-ons";
import type { ChildLine } from "./protocol";

if (!PREBUILT_LOOKUP_CATALOG) throw new Error("The lookup program was built without its catalog.");
const carried = catalogAddOns(PREBUILT_LOOKUP_CATALOG);

async function lookUp(raw: string): Promise<ChildLine> {
  const request: unknown = JSON.parse(raw);
  if (typeof request !== "object" || request === null) throw new Error("The run request isn't an object.");
  const { discover: source, offset, addOns } = request as { discover?: unknown; offset?: unknown; addOns?: unknown };
  if (typeof source !== "string" || typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0) throw new Error("Invalid discovery request.");
  const pins = scriptAddOnsSchema.parse(addOns);
  const packs = await installPinnedAddOns(pins, carried.firstParty, carried.optIn);
  return { ok: true, output: withPackSet(packs, () => discover(source, offset)), manifest: undefined };
}

if (process.argv[2] !== "--warm-cache") {
  // Option indexes build lazily on demand when a query searches them, keeping
  // startup memory under the discovery headroom budget.
  answerOnce(lookUp, (err, words = scriptErrorWords(err)) => ({ ok: false, message: words }));
}
