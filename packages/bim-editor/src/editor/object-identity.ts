// SPDX-License-Identifier: Apache-2.0
/** Session-local identity for editor hosts and ports. Weak keys never retain a closed host. */
const ids = new WeakMap<object, number>()
let nextId = 1
export function objectIdentity(value: object): number {
  let id = ids.get(value)
  if (id === undefined) {
    id = nextId++
    ids.set(value, id)
  }
  return id
}
