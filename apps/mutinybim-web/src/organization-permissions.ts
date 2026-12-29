import { z } from "zod";

// Roles are presets. Only the owner may grant or revoke the admin preset.
// Additional capabilities belong here and in the two storage allowlists.
export const capabilities = {
  invite: "Invite people and cancel invitations",
  remove: "Remove ordinary members",
  share: "Manage delegated model shares",
} as const;
const permission = z.enum(["admin", ...Object.keys(capabilities) as (keyof typeof capabilities)[]]);
export const permissions = z.array(permission).refine((items) =>
  new Set(items).size === items.length && (!items.includes("admin") || items.length === 1));
export const authority = z.object({
  role: z.enum(["owner", "manager", "member"]).nullable(),
  rights: z.string().transform((s) => s ? s.split(",") : []).pipe(permissions).default([]),
});
type Authority = z.infer<typeof authority>;
export function can(actor: Authority, task: keyof typeof capabilities | "admin"): boolean {
  return actor.role === "owner" || actor.rights.includes("admin") || actor.rights.includes(task)
    || (actor.role === "manager" && (task === "invite" || task === "remove"));
}
export function canAssign(actor: Authority, target: Authority): boolean {
  return target.role !== "owner" && (actor.role === "owner" || (can(actor, "admin") && !can(target, "admin")));
}
export function canRemove(actor: Authority, target: Authority): boolean {
  return canAssign(actor, target) || (can(actor, "remove") && target.role === "member" && !target.rights.length);
}
export function version(member: Authority): string {
  return member.role + ":" + member.rights.join(",");
}
