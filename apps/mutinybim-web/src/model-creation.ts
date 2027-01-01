import { createHash, randomBytes } from "node:crypto";
import { link, mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { canonicalJson, drawingSetupOf, type ModelState } from "@permitzip/bim-kernel";
import type { ForkPin } from "./fork-permissions";
import type { Audience } from "./organizations";
import type { CreationStart, ModelCreation, WebStore } from "./db";
import { independentFork } from "./independent-fork";
import { isStarterKind, starterModel, type StarterKind } from "./models";

type CreateResult = ModelCreation | "quota" | "conflict" | "busy";

function hasCode(err: unknown, code: string): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === code;
}

function hash(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function copyKey(parts: readonly (string | number)[]): string {
  const raw = hash(canonicalJson(parts));
  return `${raw.slice(0, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}-${raw.slice(16, 20)}-${raw.slice(20, 32)}`;
}

const forkKey = (nonce: string, modelId: string, revision: number, permission?: string): string =>
  permission ? copyKey(["shared-fork/v1", nonce, modelId, revision, permission])
    : copyKey(["independent-fork/v1", nonce, modelId, revision]);

const importKey = (nonce: string, digest: string): string =>
  copyKey(["portable-import/v1", nonce, digest]);

/** What a new template takes from the model it is made from. */
export type TemplateKeeps = "setup" | "everything";

async function fileStat(file: string) {
  try {
    return await stat(file, { bigint: true });
  } catch (err) {
    if (hasCode(err, "ENOENT")) return null;
    throw err;
  }
}

async function syncPath(file: string, mode: "r" | "r+"): Promise<void> {
  const handle = await open(file, mode);
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** A dead worker releases this SQLite lock. Every worker uses the same inode once the ID has been reserved. */
function lockCreation(file: string): DatabaseSync | null {
  const guard = new DatabaseSync(file);
  try {
    guard.exec("PRAGMA busy_timeout = 0; BEGIN IMMEDIATE");
    return guard;
  } catch (err) {
    guard.close();
    if (typeof err === "object" && err !== null && "errcode" in err && err.errcode === 5) return null;
    throw err;
  }
}

/** The hosted app has one model volume, including when its accounts live in Postgres. */
export class ModelCreator {
  private readonly work: string;

  constructor(
    private readonly db: WebStore,
    private readonly volume: string,
    /** A new model's file is in place (made, forked or recovered). */
    private readonly onReady: (modelId: string) => void = () => {},
  ) {
    this.work = path.join(volume, ".creating");
  }

  async create(owner: string, key: string, name: string, starter: StarterKind, limit: number, audience?: Audience): Promise<CreateResult> {
    return this.createPinned(owner, key, name, starter, limit, (id) => starterModel(id, starter), audience);
  }

  /** Existing quota, receipt, stage and recovery. No copy of the source model's
   * ID, grants or history becomes part of the new model file. */
  async fork(owner: string, nonce: string, name: string, source: ModelState, limit: number): Promise<CreateResult> {
    // "blank" here is the recovery fallback, not the fork's data. If a
    // process died before staging this snapshot, a different fallback hash
    // safely abandons the reservation instead of creating a blank model.
    return this.createPinned(owner, forkKey(nonce, source.modelId, source.revision), name, "blank", limit, (id) => independentFork(source, id));
  }

  /** A direct share alone never grants the right to retain the design. */
  async forkShared(owner: string, nonce: string, name: string, source: ModelState, limit: number, pin: ForkPin): Promise<CreateResult> {
    if (!this.db.forks || owner !== pin.recipientId || source.modelId !== pin.modelId || source.revision !== pin.revision) return "conflict";
    return this.createPinned(owner, forkKey(nonce, source.modelId, source.revision, pin.id), name, "blank", limit,
      (id) => independentFork(source, id), undefined, pin);
  }

  /** A new model holding everything its template holds. The template can change later without touching it. */
  async fromTemplate(owner: string, nonce: string, name: string, template: ModelState, limit: number, audience?: Audience): Promise<CreateResult> {
    // The same key as a starter from this form, so choosing another start can't make a second model.
    return this.createPinned(owner, nonce, name, `template:${template.modelId}`, limit, (id) => independentFork(template, id), audience);
  }

  /**
   * A new template: blank, or a copy of a model with or without its building.
   * The model is saved before it is marked, so if the process dies in between
   * it is an ordinary model of the same owner. Sending the form again marks it.
   */
  async template(owner: string, nonce: string, name: string, source: ModelState | null, keeps: TemplateKeeps, limit: number): Promise<CreateResult | "not-owned"> {
    if (!this.db.markTemplate) throw new Error("This store cannot save templates.");
    const key = copyKey(["new-template/v1", nonce]);
    const result = source
      ? await this.createPinned(owner, key, name, `${keeps}:${source.modelId}`, limit,
        (id) => keeps === "setup" ? drawingSetupOf(source, id) : independentFork(source, id))
      : await this.create(owner, key, name, "blank", limit);
    // Publication and marking are separate owner-checked writes. A handover
    // between them must never report the new owner's model as our template.
    if (typeof result !== "string" && result.state === "ready" && !(await this.db.markTemplate(result.model_id, owner))) return "not-owned";
    return result;
  }

  forkReceipt(owner: string, nonce: string, sourceModelId: string, revision: number, permission?: string): Promise<ModelCreation | null> {
    return this.db.creationByKey(owner, forkKey(nonce, sourceModelId, revision, permission));
  }

  /**
   * Creates a new private editable model owned solely by `owner` from a verified
   * portable native package (#1000). Reuses the crash-safe reservation, staging,
   * and quota machinery without carrying over source accounts or sharing grants.
   */
  async importPackage(owner: string, nonce: string, name: string, source: ModelState, digest: string, limit: number): Promise<CreateResult> {
    return this.createPinned(owner, importKey(nonce, digest), name, "blank", limit, (id) => independentFork(source, id));
  }

  importReceipt(owner: string, nonce: string, digest: string): Promise<ModelCreation | null> {
    return this.db.creationByKey(owner, importKey(nonce, digest));
  }

  private async createPinned(owner: string, key: string, name: string, starter: CreationStart, limit: number, build: (id: string) => ModelState, audience?: Audience, fork?: ForkPin): Promise<CreateResult> {
    const prior = await this.db.creationByKey(owner, key);
    if (prior) {
      if (prior.name !== name || prior.starter !== starter ||
          !!prior.audience?.company_owned !== !!audience?.company_owned ||
          prior.audience?.organization_id !== audience?.organization_id ||
          prior.audience?.organization_role !== audience?.organization_role) return "conflict";
      if (prior.state !== "reserved") return this.resume(prior);
      const initial = canonicalJson(build(prior.model_id));
      if (hash(initial) !== prior.starter_hash) return "conflict";
      return this.resume(prior, initial);
    }
    await mkdir(this.work, { recursive: true });
    for (let attempt = 0; attempt < 3; attempt++) {
      const id = "m-" + randomBytes(10).toString("hex");
      const initial = canonicalJson(build(id));
      // A reader can see a committed reservation before reserveCreation returns.
      // Hold the guard first so recovery cannot abandon a copy that has not reached its stage yet.
      const file = path.join(this.work, id + ".lock");
      try {
        await (await open(file, "wx", 0o600)).close();
      } catch (err) {
        if (hasCode(err, "EEXIST")) continue;
        throw err;
      }
      const guard = lockCreation(file);
      if (!guard) continue;
      let unused = false;
      try {
        const result = await this.db.reserveCreation({ owner_id: owner, creation_key: key, model_id: id,
          name, starter, ...(audience ? { audience } : {}), starter_hash: hash(initial), state: "reserved" }, limit, fork);
        if (result === "id_used") continue;
        // Only remove a privately created guard after definite refusal or another ID winning.
        // An ambiguous database failure must leave its guard in place for recovery.
        if (typeof result === "string" || result.model_id !== id) {
          unused = true;
          return typeof result === "string" ? result : this.resume(result);
        }
        return await this.resume(result, initial, false, guard);
      } finally {
        guard.close();
        if (unused) await unlink(file);
      }
    }
    throw new Error("Could not allocate a unique model ID");
  }

  async recover(owner: string): Promise<void> {
    for (const row of await this.db.pendingCreations(owner)) {
      try {
        await this.resume(row);
      } catch (err) {
        console.error("[mutinybim-web] model creation is pending", { modelId: row.model_id, err });
      }
    }
  }

  async cancel(owner: string, key: string): Promise<ModelCreation | "busy" | null> {
    const row = await this.db.creationByKey(owner, key);
    return row ? this.resume(row, undefined, true) : null;
  }

  private async resume(row: ModelCreation, initial?: string, cancel = false, held?: DatabaseSync): Promise<ModelCreation | "busy"> {
    if (!/^m-[a-f0-9]{20}$/.test(row.model_id)) throw new Error("Invalid reserved model ID");
    const stage = path.join(this.work, row.model_id + ".stage");
    let receipt = row.state === "reserved" ? undefined : row;
    let guard: DatabaseSync | undefined;
    try {
      if (receipt && !(await fileStat(stage))) return receipt;
      if (!held) {
        await mkdir(this.work, { recursive: true });
        guard = lockCreation(path.join(this.work, row.model_id + ".lock")) ?? undefined;
        if (!guard) {
          const latest = receipt ?? await this.db.creationByKey(row.owner_id, row.creation_key);
          return latest && latest.state !== "reserved" ? latest : "busy";
        }
      }
      if (!receipt) {
        const current = await this.db.creationByKey(row.owner_id, row.creation_key);
        if (!current || current.model_id !== row.model_id) throw new Error("Model creation request no longer exists");
        if (current.state === "reserved") {
          const published = !cancel && await this.publish(current, stage, initial);
          receipt = await this.db.finishCreation(current.owner_id, current.creation_key, published ? "ready" : "abandoned");
          if (receipt?.state === "ready") this.onReady(receipt.model_id);
        } else {
          receipt = current;
        }
      }
      // After an ambiguous database reply, a retry reads the receipt before touching the model.
      if (receipt.state === "abandoned") {
        const target = path.join(this.volume, row.model_id + ".json");
        const final = await fileStat(target);
        const owned = await fileStat(stage);
        if (final && owned && final.dev === owned.dev && final.ino === owned.ino) await unlink(target);
      }
      await unlink(stage).catch((err: unknown) => { if (!hasCode(err, "ENOENT")) throw err; });
      return receipt;
    } catch (err) {
      if (!receipt) throw err;
      console.error("[mutinybim-web] model creation cleanup is pending", { modelId: row.model_id, err });
      return receipt;
    } finally {
      guard?.close();
    }
  }

  private async publish(row: ModelCreation, stage: string, initial?: string): Promise<boolean> {
    const target = path.join(this.volume, row.model_id + ".json");
    const final = await fileStat(target);
    const staged = await fileStat(stage);
    if (final) {
      // A matching hash alone cannot establish ownership of a historical file.
      if (!staged || staged.dev !== final.dev || staged.ino !== final.ino) return false;
      if (hash(await readFile(stage)) !== row.starter_hash) throw new Error("The published starter failed its integrity check");
    } else {
      if (!staged || hash(await readFile(stage)) !== row.starter_hash) {
        // A copy that never reached the stage can't be built again here: its source may have changed.
        const bytes = initial ?? (isStarterKind(row.starter) ? canonicalJson(starterModel(row.model_id, row.starter)) : null);
        if (bytes === null || hash(bytes) !== row.starter_hash) return false;
        const handle = await open(stage, "w", 0o600);
        try {
          await handle.writeFile(bytes);
          await handle.sync();
        } finally {
          await handle.close();
        }
      } else {
        // A previous process may have died after writing the stage but before syncing it.
        await syncPath(stage, "r+");
      }
      // Windows cannot flush directory handles. The stage file itself is already synced above.
      if (process.platform !== "win32") await syncPath(this.work, "r");
      await link(stage, target);
    }
    // Also run on recovery after link succeeded but publication was interrupted.
    // On Windows flush the linked file through its final name with write access.
    // Never swallow a flush failure: the reservation must stay pending.
    if (process.platform === "win32") await syncPath(target, "r+");
    else await syncPath(this.volume, "r");
    return true;
  }
}
