// Closes an open menu on a click elsewhere, when focus leaves it, or on Escape. The browser opens it (details).
const openMenus = () => document.querySelectorAll('details[data-slot="menu"][open]');
for (const leave of ["click", "focusin"]) document.addEventListener(leave, (event) => {
  for (const menu of openMenus()) if (!menu.contains(event.target)) menu.open = false;
});
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape") return;
  for (const menu of openMenus()) {
    const inside = menu.contains(document.activeElement);
    menu.open = false;
    if (inside) menu.querySelector("summary")?.focus();
  }
});
// A closed menu, or a part of one, forgets what was typed or opened in it.
document.addEventListener("toggle", (event) => {
  const closed = event.target;
  if (!(closed instanceof HTMLDetailsElement) || closed.open || !closed.closest('[data-slot="menu"]')) return;
  for (const form of closed.querySelectorAll("form")) form.reset();
  for (const inner of closed.querySelectorAll("details[open]")) inner.open = false;
}, { capture: true });
