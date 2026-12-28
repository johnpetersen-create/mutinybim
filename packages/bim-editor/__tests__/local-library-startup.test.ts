/** @mutinybim-bare-kernel The local editor can read the library before any model opens. */
import { addOns } from '../src/contracts/building-model/add-ons'
import { loadDesignLimitRowsFrom } from '../src/editor/design-limits/design-limits-client'
import { createLocalDataHost } from '../src/host/local-data'

it('opens the built-in library for the first local limits and lookup table requests', async () => {
  const { firmLibrary } = createLocalDataHost()
  expect(addOns()).toBeNull()
  if (!firmLibrary) throw new Error('The local library is missing')
  const scope = 'project:starter'
  const [limits, firm, project, classes] = await Promise.all([
    loadDesignLimitRowsFrom(firmLibrary, scope),
    firmLibrary.listOfType({ scope: 'firm', type: 'lookup_table' }),
    firmLibrary.listOfType({ scope, type: 'lookup_table' }),
    firmLibrary.search({ scope: 'builtin', type: 'class' }),
  ])
  expect(limits.rows.length).toBeGreaterThan(0)
  expect(limits.own).toEqual([])
  for (const tables of [firm, project]) await expect(tables.json()).resolves.toEqual({ items: [] })
  await expect(classes.json()).resolves.toMatchObject({
    items: expect.arrayContaining([
      expect.objectContaining({ key: 'mep.water_heater', scope: 'builtin' }),
      expect.objectContaining({ key: 'fp.sprinkler_head', scope: 'builtin' }),
    ]),
  })
})
