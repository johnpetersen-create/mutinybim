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
    // The workspace mounts rail toggles in the tool dock and tray. A nested
    // disclosure inside the collapsed rail is not the rail's own toggle.
    const toggle = panel.matches('aside') && panel.id
      ? root.querySelector<HTMLButtonElement>(`button[aria-controls="${panel.id}"][aria-expanded="false"]`)
      : panel.querySelector<HTMLButtonElement>('button[aria-expanded="false"]')
    toggle?.click()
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
