import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import catalog from './location-catalog.json'
import catalogMeta from './location-catalog-meta.json'
import traitsData from './traits.json'

// Rules from scripts/generate-locations.mjs, checked against the generated catalog
describe('location catalog', () => {
  const costs = traitsData.championCosts as Record<string, number>

  it('ships the signature of exactly this catalog', () => {
    const identity = catalog.map(entry => [entry.id, entry.name, entry.category])
    const signature = createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 16)
    expect(catalogMeta).toEqual({ setNumber: traitsData.metadata.setNumber, locationCount: catalog.length, signature })
  })

  it('lets the APWorld send the signature and set this app expects', () => {
    // A stale location_catalog.py would make the app refuse every seed from the APWorld
    const python = readFileSync(new URL('../../worlds/tft_archipelago/location_catalog.py', import.meta.url), 'utf8')
    expect(python).toMatch(new RegExp(`^CATALOG_SIGNATURE = "${catalogMeta.signature}"\r?$`, 'm'))
    expect(python).toMatch(new RegExp(`^CATALOG_SET = ${catalogMeta.setNumber}\r?$`, 'm'))
  })

  it('has unique ids and names', () => {
    expect(new Set(catalog.map(entry => entry.id)).size).toBe(catalog.length)
    expect(new Set(catalog.map(entry => entry.name)).size).toBe(catalog.length)
  })

  it('makes every 5-cost champion a major and no other champion', () => {
    const majorChampionIds = catalog
      .filter(entry => entry.category === 'major' && entry.condition.type === 'champion')
      .map(entry => entry.condition.championId)
    const fiveCosts = Object.entries(costs).filter(([, cost]) => cost === 5).map(([id]) => id)

    expect(new Set(majorChampionIds)).toEqual(new Set(fiveCosts))
  })

  it('gives unlock-only 7-cost champions only an optional 2-Star check', () => {
    const sevenCosts = Object.entries(costs).filter(([, cost]) => cost >= 7).map(([id]) => id)
    for (const championId of sevenCosts) {
      const checks = catalog.filter(entry => entry.condition.type === 'champion' && entry.condition.championId === championId)
      expect(checks.map(entry => entry.condition.minimumStarLevel)).toEqual([2])
      expect(checks.every(entry => 'fillerOnly' in entry && entry.fillerOnly)).toBe(true)
    }
  })

  it('skips trait majors that cannot be counted or reached', () => {
    const majorTraits = catalog
      .filter(entry => entry.category === 'major' && entry.condition.type === 'trait')
      .map(entry => entry.condition.trait)

    // K/DA counts star levels; Collab has one champion for a 3-unit breakpoint
    if (traitsData.metadata.setNumber === 19) {
      expect(majorTraits).not.toContain('K/DA')
      expect(majorTraits).not.toContain('Collab')
    }
    for (const entry of catalog.filter(check => check.category === 'major' && check.condition.type === 'trait')) {
      // Shop champions only: form entries such as DA_Sona19_Pentakill are no extra champions
      const champions = Object.keys(traitsData.championNames)
        .map(championId => (traitsData.champions as Record<string, string[]>)[championId] ?? [])
        .filter(traits => traits.includes(entry.condition.trait!))
      expect(champions.length).toBeGreaterThanOrEqual(entry.condition.minimumActive!)
    }
  })
})
