/** What someone could ask for, by what they look at. */
const ABOUT: Readonly<Record<string, string>> = {
  wall: 'Put a door in this wall',
  door: 'Make this door wider',
  window: 'Make this window bigger',
  slab: 'Put a low platform here',
  ceiling: 'Raise this ceiling a little',
}

/** An example that fits where they stand, for the box where they type what they want. */
export function askExample(walking: boolean, facing: string | undefined): string {
  if (!walking) return 'Add a level on top'
  return (facing !== undefined && Object.hasOwn(ABOUT, facing) && ABOUT[facing]) || 'Put a bench here'
}
