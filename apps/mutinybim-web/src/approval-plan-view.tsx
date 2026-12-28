import { Button, CardDescription, Field, Input, Label, NativeSelect, Textarea } from "@permitzip/bim-ui";
import { REVIEW_NOTE_LIMIT } from "./approval-feedback";
import { PLAN_VIEW_HEIGHT, PLAN_VIEW_WIDTH, type ApprovalPlanEvidence } from "./approval-plan";

const MODES = { overlay: "Overlay", before: "Before", after: "After" } as const;
export type ApprovalPlanMode = keyof typeof MODES;

export function approvalPlanMode(value: string | null): ApprovalPlanMode {
  return value === "before" || value === "after" ? value : "overlay";
}

export function ApprovalPlanView({ id, review, mode, canReturn }: { readonly id: string; readonly review: ApprovalPlanEvidence; readonly mode: ApprovalPlanMode; readonly canReturn: boolean }) {
  const { baseRevision, plan } = review;
  return <section aria-label="Plan review" className="space-y-3" data-testid="approval-plan">
    <h2 className="text-base font-semibold">Review before and after</h2>
    <CardDescription>Saved revision {baseRevision} and the checked proposal. This plan is a guide to affected outlines only. It does not show 3D, elevations, or every property change.</CardDescription>
    <nav aria-label="Plan review view" className="flex flex-wrap gap-2">
      {(Object.keys(MODES) as ApprovalPlanMode[]).map((view) => <Button key={view} asChild size="sm" variant={mode === view ? "default" : "outline"}>
        <a href={`/approvals/${id}?view=${view}`} aria-current={mode === view ? "true" : undefined}>{MODES[view]}</a>
      </Button>)}
    </nav>
    {plan.panels.map((panel, i) => <figure key={i} className="space-y-1">
      <figcaption className="text-sm font-medium">{panel.level}</figcaption>
      <svg viewBox={`0 0 ${PLAN_VIEW_WIDTH} ${PLAN_VIEW_HEIGHT}`} role="img" aria-label={`${MODES[mode]} plan for ${panel.level}`} className={`max-h-80 w-full rounded-(--mutiny-radius) border border-(--mutiny-border) bg-(--mutiny-canvas)${canReturn ? " cursor-crosshair" : ""}`} data-view={mode} data-feedback-panel={canReturn ? i : undefined}>
        <g fill="none" strokeWidth="2.5" strokeLinecap="round">
          {panel.unchanged && <path d={panel.unchanged} stroke="var(--mutiny-muted)" opacity="0.65" vectorEffect="non-scaling-stroke" data-layer="same-outline" />}
          {mode !== "after" && panel.before && <path d={panel.before} stroke={mode === "overlay" ? "var(--mutiny-danger)" : "var(--mutiny-text)"} strokeDasharray={mode === "overlay" ? "5 4" : undefined} vectorEffect="non-scaling-stroke" data-layer="before" />}
          {mode !== "before" && panel.after && <path d={panel.after} stroke="var(--mutiny-selection)" vectorEffect="non-scaling-stroke" data-layer="after" />}
        </g>
        {canReturn ? <g data-feedback-pin="" visibility="hidden" aria-hidden="true" pointerEvents="none">
          <circle r="10" fill="var(--mutiny-panel)" stroke="var(--mutiny-text)" strokeWidth="1.5" />
          <path d="M-5 0L5 0M0 -5L0 5" fill="none" stroke="var(--mutiny-text)" strokeWidth="1.5" />
        </g> : null}
      </svg>
      {mode === "before" && !panel.before && !panel.unchanged ? <CardDescription>No shown outline at this level before the change.</CardDescription> : null}
      {mode === "after" && !panel.after && !panel.unchanged ? <CardDescription>No shown outline at this level after the change.</CardDescription> : null}
    </figure>)}
    <CardDescription>{mode === "overlay" ? "Dashed lines show old outlines that move or disappear. Accent lines show new outlines." : mode === "before" ? "Solid lines show saved outlines." : "Accent lines show proposed outlines."} Faded lines have the same plan outline, even if other properties change.</CardDescription>
    {plan.recessedWallIds?.length ? <CardDescription>The recesses in {plan.recessedWallIds.length === 1 ? "wall" : "walls"} {plan.recessedWallIds.join(", ")} change, though the plan looks the same. A plan shows only what is at the height it is cut at.</CardDescription> : null}
    {plan.omitted > 0 ? <CardDescription>{plan.omitted} {plan.omitted === 1 ? "changed record is" : "changed records are"} not pictured because of the review size or supported plan shapes. Check the change summary too.</CardDescription> : null}
    {canReturn ? <form action={`/approvals/${id}`} method="post" data-review-feedback="" className="space-y-3 border-t border-(--mutiny-border) pt-3">
      <h3 className="text-base font-semibold">Ask the assistant to revise</h3>
      <CardDescription>This closes the proposal without applying it or saving any files. Only the assistant connection that requested this review can read the note. Switch views before adding a pin.</CardDescription>
      <Field>
        <Label htmlFor="review-note">What should change?</Label>
        <Textarea id="review-note" name="note" rows={3} maxLength={REVIEW_NOTE_LIMIT} required />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Plan pin (optional)</legend>
        <CardDescription>Click the plan to place a pin, or choose the level and enter plan coordinates.</CardDescription>
        <div className="flex flex-wrap items-end gap-2">
          <Field>
            <Label htmlFor="review-level">Level</Label>
            <NativeSelect id="review-level" name="panel" defaultValue=""><option value="">No pin</option>{plan.panels.map((panel, i) => <option key={i} value={i}>{panel.level}</option>)}</NativeSelect>
          </Field>
          <Field>
            <Label htmlFor="review-x">X coordinate</Label>
            <Input id="review-x" type="number" name="pin_x" min={0} max={PLAN_VIEW_WIDTH} step={1} className="w-28" />
          </Field>
          <Field>
            <Label htmlFor="review-y">Y coordinate</Label>
            <Input id="review-y" type="number" name="pin_y" min={0} max={PLAN_VIEW_HEIGHT} step={1} className="w-28" />
          </Field>
          <Button type="button" size="sm" variant="ghost" data-clear-pin="">Clear pin</Button>
        </div>
      </fieldset>
      <Button type="submit" name="decision" value="return" variant="outline">Return for changes</Button>
    </form> : null}
  </section>;
}
