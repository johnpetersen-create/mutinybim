// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { eligibleAssistant, selection, type AssistantPermissions, type Choices, type Permission } from "./assistant-permissions";
import type { AssistantGrantRow } from "./db";

const templates: Record<"covers" | "showcase" | "cleanup", Permission[]> = {
  covers: ["cover"], showcase: ["save", "cover"], cleanup: ["withdraw", "unshare"],
};
const template = z.enum(["covers", "showcase", "cleanup"]);
const script = z.strictObject({ key: z.literal("host.assistant-permissions"), version: z.literal("1") });
const intent = z.strictObject({
  mode: z.enum(["add", "remove"]).default("add"),
  scope: z.enum(["current", "choose", "all"]).default("current"),
  actions: z.string().max(400).transform(value => value.split(",").map(s => s.trim())).pipe(selection.min(1)).optional(),
  template: template.optional(),
}).refine(v => Boolean(v.template) !== Boolean(v.actions)).transform(v => ({
  mode: v.mode, scope: v.scope, actions: v.template ? templates[v.template] : [...new Set(v.actions)],
}));
type Intent = z.infer<typeof intent>;
type Draft = Intent & {
  id: string; user: string; source: string | null; expires: number;
  versions: Map<string, string>;
};
export type PermissionReview = Intent & {
  id: string; requester: string | null; expires: number;
  targets: { assistant: AssistantGrantRow; choices: Choices; source: boolean }[];
};

// A preview holds only the account, action and exact set of eligible sign-ins
// at proposal time. A new connection cannot silently inherit an old approval.
export class PermissionProposals {
  private readonly pending = new Map<string, Draft>();
  constructor(private readonly permissions: AssistantPermissions) {}

  private create(user: string, source: string | null, grants: readonly AssistantGrantRow[], request: Intent) {
    const now = Date.now();
    for (const [id, item] of this.pending) if (item.expires <= now) this.pending.delete(id);
    const versions = new Map<string, string>();
    for (const grant of grants) {
      if (grant.user_id !== user || !eligibleAssistant(grant) || (request.scope === "current" && source !== grant.id)) continue;
      versions.set(grant.id, this.permissions.read(user, grant.id).version);
    }
    if (!versions.size || (source && !versions.has(source))) return;
    // Repeated previews of the same intent reuse a still-current link.
    let count = 0;
    for (const item of this.pending.values()) {
      if (item.user !== user) continue;
      count++;
      if (item.source === source && item.scope === request.scope && item.mode === request.mode &&
          item.actions.join() === request.actions.join() && item.versions.size === versions.size &&
          [...versions].every(([key, version]) => item.versions.get(key) === version)) return item;
    }
    if (count >= 40 || this.pending.size >= 2000) return;
    const draft = { ...request, id: randomUUID(), user, source, versions, expires: now + 30 * 60_000 };
    this.pending.set(draft.id, draft);
    return draft;
  }

  fromTemplate(user: string, grants: readonly AssistantGrantRow[], name: string, selectAll: boolean) {
    const parsed = template.safeParse(name);
    if (parsed.success) return this.create(user, null, grants, { mode: "add", scope: selectAll ? "all" : "choose", actions: templates[parsed.data] })?.id;
    return undefined;
  }

  // MCP can only stage a request. Even a fully trusted connection has no
  // operation to submit the review or read another connection's identity.
  async preview(tool: string, args: unknown, origin: string, project: string, user: string, source: string,
    list: () => Promise<readonly AssistantGrantRow[]>) {
    const reply = (data: object) => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
    const refuse = (message: string) => reply({ status: "refused", nothing_changed: true, message });
    if (tool === "bim_apply_output") return refuse("Only the signed-in person can approve a permission proposal in Connect.");
    const parsed = z.strictObject({
      script, values: intent.optional(), model_id: z.literal("account").optional(),
      project_id: z.enum(["local", project]).optional(),
    }).safeParse(args);
    if (!parsed.success) return refuse('Check the proposal with bim_script_reference({search:"assistant permissions"}).');
    if (tool === "bim_check_output") return reply({ status: "ok", ok: true, findings: [], nothing_changed: true });
    if (tool !== "bim_run_script" || !parsed.data.values) return refuse("Preview a template or comma-separated permission keys.");
    const draft = this.create(user, source, await list(), parsed.data.values);
    if (!draft) return refuse("Check the active connection and pending request limit before trying again.");
    return reply({ status: "previewed", nothing_changed: true, ...parsed.data.values,
      reviewUrl: origin + "/connect?review=" + draft.id, expiresAt: new Date(draft.expires).toISOString(),
      next: "Give this link to the person. Only their signed-in review can change settings. Read assistant permissions again after approval.",
    });
  }

  review(user: string, grants: readonly AssistantGrantRow[], id: string): PermissionReview | undefined {
    const item = this.pending.get(id);
    if (!item || user !== item.user || item.expires <= Date.now()) return;
    const targets: PermissionReview["targets"] = [];
    for (const assistant of grants) {
      if (!item.versions.has(assistant.id) || assistant.user_id !== user || !eligibleAssistant(assistant)) continue;
      const choices = this.permissions.read(user, assistant.id);
      if (item.versions.get(assistant.id) !== choices.version) return;
      targets.push({ assistant, choices, source: item.source === assistant.id });
    }
    if (targets.length !== item.versions.size) return;
    return { id, targets, expires: item.expires, requester: targets.find(t => t.source)?.assistant.client_name ?? null,
      mode: item.mode, actions: item.actions, scope: item.scope };
  }

  submit(user: string, grants: readonly AssistantGrantRow[], form: URLSearchParams) {
    const id = form.get("proposal") ?? "";
    const review = this.review(user, grants, id);
    if (!review) return;
    if (form.get("decline") === "yes") {
      this.pending.delete(id);
      return { declined: true };
    }
    const selected = form.getAll("target");
    const ids = new Set(selected);
    const changes = review.targets.filter(t => ids.has(t.assistant.id)).map(({ assistant, choices }) => ({
      grant: assistant.id, previous: choices.version,
      allowed: review.mode === "add" ? [...new Set([...choices.allowed, ...review.actions])]
        : choices.allowed.filter(key => !review.actions.includes(key)),
    }));
    if (changes.length !== selected.length || !this.permissions.saveBatch(user, changes)) return;
    this.pending.delete(id);
    return { declined: false, focus: changes[0]?.grant };
  }
}
