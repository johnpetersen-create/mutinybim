const CONTROL = ':is(button, input, select, textarea, [role="combobox"]):not([type="hidden"]):not(:disabled):not([aria-disabled="true"])'

/** Follow a ribbon command into the current editor's mounted rail, even when folded. */
export function revealControl(
  root: HTMLElement | null,
  selector: string,
  { block = 'nearest', focus = true }: { block?: ScrollLogicalPosition; focus?: boolean } = {},
): boolean {
  const target = root?.querySelector<HTMLElement>(selector)
  if (!root || !target) return false

  // Open from the outside in using the same toggles that update layout preferences.
  const closed: HTMLElement[] = []
  for (let node = target.parentElement; node && node !== root; node = node.parentElement) {
    if (node.matches(':is(aside, [data-section-id])[data-collapsed="true"]')) closed.push(node)
  }
  for (const panel of closed.reverse()) {
    panel.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')?.click()
  }

  // Layout and menu dismissal must commit before a hidden control can take focus.
  requestAnimationFrame(() => {
    if (!root.contains(target)) return
    target.scrollIntoView({ block, inline: 'nearest' })
    if (!focus) return
    const field = target.matches(CONTROL) ? target : target.querySelector<HTMLElement>(CONTROL)
    field?.focus({ preventScroll: true })
  })
  return true
}
