/**
 * A stand-in for the hosted database and its included store, for the files a model's records name. It keeps the rules
 * of `db/migrations/20261227000000_model_mesh_files.sql` and `20261227000001_model_files_together.sql`; `db/tests/model-mesh-files.sql` checks the real ones.
 */
import { memoryObjectStore } from "@permitzip/bim-object-store/memory";
import type { ObjectStore } from "@permitzip/bim-object-store";
import { webRest } from "../src/db-supabase";
import { managedFiles } from "../src/managed-files";
import type { PersonalBuckets } from "../src/personal-buckets";
import { createUploads } from "../src/uploads";

export type Row = { id: string; user_id: string; model_id: string; content_digest: string | null; size_bytes: number; committed: boolean; storage_backend_id: string; name: string; category: string };
/** What the app sends the database's functions. */
type Args = { p_files: { id: string; digest: string }[]; p_id: string; p_user: string; p_actor: string; p_model: string; p_backend: string; p_digest: string; p_size: number };
/** What a write does instead of storing the bytes it was given; null fails it. */
export type OnWrite = (bytes: Uint8Array) => Uint8Array | null | Promise<Uint8Array | null>;

export function hostedStandIn(access: { ownerOf(model: string): string | null; mayEdit(actor: string, model: string): boolean }) {
  const state = {
    rows: [] as Row[], objects: new Map<string, Uint8Array>(), quota: 10_000, onWrite: null as OnWrite | null,
    beforeCommit: null as ((rows: Row[]) => void) | null,
    /** False: the migration hasn't been applied. */
    migrated: true,
    /** Each person's own buckets, and which one is connected. */
    buckets: new Map<string, { user: string; store: ObjectStore; active: boolean }>(),
  };
  const mine = (id: string) => id.startsWith("personal-");
  const used = (user: string, committed: boolean) => state.rows
    .filter((row) => row.user_id === user && row.committed === committed && !mine(row.storage_backend_id)).reduce((sum, row) => sum + row.size_bytes, 0);
  const missing = (code: string) => Response.json({ code, message: "missing" }, { status: code === "42703" ? 400 : 404 });

  async function backend(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = new URL(String(input)), at = url.pathname;
    // A model that is deleted takes its rows along.
    state.rows = state.rows.filter((row) => access.ownerOf(row.model_id) !== null);
    if (at.includes("/storage/v1/bucket")) return Response.json({ public: false });
    if (at.includes("/storage/v1/object/")) {
      if (init?.method === "DELETE") return Response.json([]);
      if (init?.method === "POST") {
        if (state.objects.has(at)) return new Response(null, { status: 409 });
        const given = Uint8Array.from(init.body as Uint8Array);
        const written = state.onWrite && at.endsWith("/0") && given.length > 1 ? await state.onWrite(given) : given;
        if (!written) return new Response(null, { status: 500 });
        state.objects.set(at, written);
        return Response.json({});
      }
      const bytes = state.objects.get(at);
      return bytes ? new Response(Uint8Array.from(bytes)) : new Response(null, { status: 404 });
    }
    const body = typeof init?.body === "string" ? JSON.parse(init.body) as Partial<Args> : {};
    if (!state.migrated) {
      if (/\/rpc\/web_(reserve|commit)_model_content$/.test(at)) return missing("PGRST202");
      if (url.searchParams.has("content_digest") || url.searchParams.get("select") === "content_digest") return missing("42703");
    }
    if (at.endsWith("/models")) {
      const owner = access.ownerOf(url.searchParams.get("id")!.slice(3));
      return Response.json(owner ? [{ owner_id: owner }] : []);
    }
    if (at.endsWith("/rpc/web_upload_usage")) return Response.json({ quota: state.quota, used: used(body.p_user!, true), reserved: used(body.p_user!, false), categories: {} });
    if (at.endsWith("/rpc/web_reserve_model_content")) {
      const owner = access.ownerOf(body.p_model!);
      if (!owner || !access.mayEdit(body.p_actor!, body.p_model!)) return Response.json("denied");
      const previous = state.rows.find((row) => row.model_id === body.p_model && row.content_digest === body.p_digest);
      if (previous) return Response.json(previous.committed ? "owned" : "busy");
      if (mine(body.p_backend!)) {
        const bucket = state.buckets.get(body.p_backend!.slice(9));
        if (!bucket?.active || bucket.user !== owner) return Response.json("moved");
      } else if (used(owner, true) + used(owner, false) + body.p_size! > state.quota) return Response.json("full");
      state.rows.push({ id: body.p_id!, user_id: owner, model_id: body.p_model!, content_digest: body.p_digest!, size_bytes: body.p_size!, committed: false, storage_backend_id: body.p_backend!, name: "model-content", category: "asset" });
      return Response.json("reserved");
    }
    if (at.endsWith("/rpc/web_commit_model_content")) {
      state.beforeCommit?.(state.rows);
      const files = body.p_files ?? [];
      const rows = state.rows.filter((row) => row.model_id === body.p_model && files.some(({ id, digest }) => row.id === id && row.content_digest === digest));
      if (!files.length || rows.length !== files.length || !access.mayEdit(body.p_actor!, body.p_model!)) return Response.json(false);
      for (const row of rows) row.committed = true;
      return Response.json(true);
    }
    if (at.endsWith("/storage_uploads")) {
      const matches = (row: Row) => (["id", "model_id", "user_id", "content_digest", "committed", "name"] as const).every((key) => {
        const wanted = url.searchParams.get(key);
        return wanted === null || (wanted.startsWith("neq.") ? String(row[key]) !== wanted.slice(4) : String(row[key]) === wanted.slice(3));
      });
      if (init?.method === "DELETE") { state.rows = state.rows.filter((row) => !matches(row)); return Response.json([]); }
      return Response.json(state.rows.filter(matches));
    }
    return Response.json([]);
  }
  /** The bucket a person connects, and stops using any earlier one. */
  function connect(user: string, id: string | null) {
    for (const bucket of state.buckets.values()) if (bucket.user === user) bucket.active = false;
    if (!id) return;
    const store = memoryObjectStore();
    state.buckets.set(id, { user, active: true, store: { ...store, async put(key, body, options) {
      const written = state.onWrite ? await state.onWrite(Uint8Array.from(body as Uint8Array)) : body;
      if (!written) throw new Error("the bucket is down");
      return store.put(key, written, options);
    } } });
  }
  const personal: PersonalBuckets = {
    rotate: async () => undefined,
    async active(user) {
      for (const [id, bucket] of state.buckets) if (bucket.user === user && bucket.active) return { id, label: "theirs" };
      return null;
    },
    async store(id) {
      const bucket = state.buckets.get(id);
      if (!bucket) throw new Error("Bucket unavailable.");
      return bucket.store;
    },
    configure: async () => "test",
  };
  const settings = { url: "https://example.test", secretKey: "test", fetchImpl: backend as typeof fetch };
  const open = () => createUploads(webRest(settings), { id: "test", managed: managedFiles(settings) }, [], personal);
  return { state, used, connect, open };
}
