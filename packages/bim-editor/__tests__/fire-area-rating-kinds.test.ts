/**
 * @jest-environment node
 *
 * Fire areas are closed by walls rated in time. The Architecture add-on
 * also registers a sound class (STC) rating kind; it is an amount too, but
 * the Fire areas picker never offers it.
 *
 * Fails before the change: the picker took every kind with a unit, so with
 * STC registered it offered "STC" fire areas.
 */
import { activePackSet, contribute, definePack, PackSet, PACK_CONTRACT_VERSION } from '@permitzip/bim-kernel/packs'
import { RATING_KIND_POINT, type RatingKindRow } from '@permitzip/bim-kernel/rated-routes'
import { installFirstPartyAddOns } from '@permitzip/bim-first-party'
import { areaRatingKinds } from '../src/editor/spaces/fire-areas'

beforeAll(() => installFirstPartyAddOns())

const kind = (id: string, unit: string): RatingKindRow => ({ id, label: id, unit, parameterKeys: [], read: () => null })

describe('fire area rating kinds', () => {
  it('offers fire resistance and not the sound class the first-party add-ons register', () => {
    expect(activePackSet().items(RATING_KIND_POINT).map((r) => r.id)).toContain('acoustic')
    expect(areaRatingKinds().map((r) => r.id)).toEqual(['fire_resistance'])
  })

  it('takes an add-on kind counted in hours or minutes, never a yes / no or another amount', () => {
    const set = PackSet.create([definePack({ id: 'zzr', name: 'Ratings (test)', version: '1.0.0', kernel: `^${PACK_CONTRACT_VERSION}` }, [contribute(RATING_KIND_POINT, [kind('zzr.h', 'h'), kind('zzr.min', 'minutes'), kind('zzr.yes', ''), kind('zzr.db', 'dB')])])])
    expect(areaRatingKinds(set).map((r) => r.id).filter((id) => id.startsWith('zzr.'))).toEqual(['zzr.h', 'zzr.min'])
  })
})
