import {
  Accessibility,
  CircleDot,
  Droplets,
  Flame,
  Gauge,
  Grid2x2,
  HardHat,
  Landmark,
  MapPin,
  Route,
  ShieldAlert,
  Shrub,
  Table2,
  Trees,
} from 'lucide-react'
import type { ComponentType } from 'react'
import type { RibbonCommand, RibbonGroup, RibbonTab } from '../ribbon/types'
import { tradeTab } from '../ribbon/trade-tab'

export interface CivilAction {
  readonly run: () => void
  readonly blocked: string | null
}

/** What the Civil ribbon tab reads from its workflow host. */
export interface CivilRibbon {
  readonly routePipe: CivilAction
  readonly placePart: (typeId: string, label: string) => CivilAction
  readonly browseCatalog: CivilAction
  readonly openSchedule: (pick: string) => CivilAction
}

function cmd(
  id: string,
  label: string,
  icon: ComponentType,
  description: string,
  action: CivilAction,
  keywords: readonly string[] = [],
): RibbonCommand {
  return {
    id: `civil.${id}`,
    label,
    icon,
    description,
    keywords,
    disabledReason: action.blocked,
    run: action.run,
    testId: `ribbon-civil-${id}`,
  }
}

/** Civil ribbon tab: Storm & Utilities, Site Layout, E&SC & Landscape, and Live Compliance Schedules. */
export function civilTab(c: CivilRibbon, select: RibbonGroup): RibbonTab {
  const utilities: RibbonGroup = {
    id: 'civil.utilities',
    label: 'Storm & Utilities',
    commands: [
      cmd('route-utility', 'Utility pipe', Route, 'Route storm drainage (RCP), potable water (DI), fire main (NFPA 24), or gravity sanitary sewer (PVC SDR-35)', c.routePipe, ['storm', 'water', 'fire main', 'sanitary', 'sewer', 'pipe', 'utility']),
      cmd('storm-inlet', 'Storm inlet', Grid2x2, 'Place a storm drain inlet structure on the site', c.placePart('civil-inlet-grate', 'storm inlet'), ['curb inlet', 'catch basin', 'storm']),
      cmd('storm-manhole', 'Storm manhole', CircleDot, 'Place a 48" precast storm drainage manhole', c.placePart('civil-manhole-48', 'storm manhole'), ['smh', 'manhole', 'storm']),
      cmd('fire-hydrant', 'Fire hydrant', Flame, 'Place a municipal fire hydrant on the fire protection loop', c.placePart('civil-fire-hydrant', 'fire hydrant'), ['hydrant', 'fire', 'nfpa 24']),
      cmd('water-meter-vault', 'Water meter vault', Gauge, 'Place a site water meter vault / 5 ft building point of connection', c.placePart('civil-water-meter-vault', 'water meter vault'), ['wmv', 'meter', 'water', 'poc']),
      cmd('sanitary-manhole', 'Sanitary MH', Droplets, 'Place a 48" precast sanitary sewer manhole', c.placePart('civil-sanitary-manhole', 'sanitary manhole'), ['san mh', 'sanitary', 'sewer']),
    ],
  }

  const siteLayout: RibbonGroup = {
    id: 'civil.site',
    label: 'Site & E&SC',
    commands: [
      cmd('ada-curb-ramp', 'ADA curb ramp', Accessibility, 'Place an ADA curb ramp with detectable warning domes', c.placePart('civil-ada-curb-ramp', 'ADA curb ramp'), ['curb ramp', 'ada', 'sidewalk']),
      cmd('bollard', 'Bollard', MapPin, 'Place a steel safety bollard', c.placePart('civil-site-bollard', 'safety bollard'), ['bollard', 'guard', 'site']),
      cmd('const-entrance', 'Const. entrance', HardHat, 'Place a Phase 1 stabilized construction entrance (CE) E&SC BMP', c.placePart('civil-esc-ce', 'stabilized construction entrance'), ['esc', 'ce', 'construction entrance', 'erosion']),
      cmd('inlet-protection', 'Inlet protection', ShieldAlert, 'Place a silt-sack storm inlet protection BMP (IP)', c.placePart('civil-esc-ip', 'inlet protection'), ['esc', 'ip', 'silt sack', 'erosion']),
      cmd('shade-tree', 'Shade tree', Trees, 'Place a deciduous shade tree (2.5" cal.) for parking/buffer landscaping', c.placePart('civil-tree-deciduous', 'shade tree'), ['tree', 'landscape', 'canopy']),
      cmd('shrub', 'Shrub', Shrub, 'Place a foundation or island shrub (#3 container)', c.placePart('civil-shrub-mass', 'shrub'), ['shrub', 'plant', 'landscape']),
      cmd('civil-catalog', 'All site parts', Landmark, 'Open the full part catalog to place any civil structure, E&SC BMP, or planting', c.browseCatalog, ['catalog', 'civil parts', 'site']),
    ],
  }

  const deliverables: RibbonGroup = {
    id: 'civil.deliverables',
    label: 'Compliance',
    commands: [
      cmd('sched-site-stats', 'Site & zoning', Table2, 'Create a live Site Statistics & Zoning Compliance table (FAR, impervious %, open space, parking, ADA, ITE trips)', c.openSchedule('form:civil_site_statistics'), ['zoning', 'site stats', 'far', 'parking', 'open space']),
      cmd('sched-esc', 'E&SC takeoff', Table2, 'Create a live Phased E&SC Quantity Takeoff table (LOD, silt fence, CE, inlet protection, seeding)', c.openSchedule('form:civil_esc_takeoff'), ['esc', 'takeoff', 'quantities', 'erosion']),
      cmd('sched-landscape', 'Landscape check', Table2, 'Create a live Landscape & Buffer Compliance Summary table (interior %, buffer trees, plant counts)', c.openSchedule('form:civil_landscape_compliance'), ['landscape', 'trees', 'buffer', 'compliance']),
    ],
  }

  return tradeTab({
    id: 'civil',
    label: 'Civil',
    select,
    create: [utilities, siteLayout],
    documents: [deliverables],
  })
}

const NOTHING = (): void => undefined

/** The Civil tab while its workflow loads: every command explains why it is waiting. */
export function waitingRibbon(reason: string): CivilRibbon {
  const off: CivilAction = { run: NOTHING, blocked: reason }
  return {
    routePipe: off,
    placePart: () => off,
    browseCatalog: off,
    openSchedule: () => off,
  }
}

/** This add-on's tabs by the ids in its `ADDON_UI` (`tabsFrom`). */
export const TABS = { civil: civilTab }
