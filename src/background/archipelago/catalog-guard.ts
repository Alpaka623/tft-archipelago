// Every set reuses the location ids 7431000+ for other checks, so a seed generated with another
// catalog would receive wrong checks. The APWorld sends its catalog signature in slot_data
// (scripts/generate-locations.mjs); seeds from APWorld 0.6.0 and older send none.
import apworldInfo from '../../../worlds/tft_archipelago/archipelago.json'
import catalogMeta from '../../data/location-catalog-meta.json'

export const CATALOG_SIGNATURE = catalogMeta.signature
export const CATALOG_SET = catalogMeta.setNumber

// Returns why this seed cannot be played with this app, or null when the catalogs match
export function getCatalogMismatch(slotData: Record<string, unknown>): string | null {
  const signature = slotData['catalog_signature']
  if (signature === CATALOG_SIGNATURE) return null

  const fix = `Generate a new multiworld with TFT Archipelago APWorld ${apworldInfo.world_version}.`
  const seedSet = slotData['catalog_set']
  if (typeof signature !== 'string') {
    return `This multiworld was generated with an older TFT Archipelago APWorld whose checks belong to an earlier TFT set. This app tracks Set ${CATALOG_SET}. ${fix}`
  }
  if (typeof seedSet === 'number' && seedSet !== CATALOG_SET) {
    return `This multiworld was generated for TFT Set ${seedSet}, but this app tracks Set ${CATALOG_SET}. ${fix}`
  }
  // Both signatures, because two builds of one APWorld version can still differ
  return `This multiworld's checks do not match this app (seed catalog ${signature}, app catalog ${CATALOG_SIGNATURE}). It was generated with another TFT Archipelago APWorld build. ${fix}`
}
