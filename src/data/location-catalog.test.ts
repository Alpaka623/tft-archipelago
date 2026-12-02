import { describe, expect, it } from 'vitest'
import catalog from './location-catalog.json'
import traitsData from './traits.json'

// Rules from scripts/generate-locations.mjs, checked against the generated catalog
describe('location catalog', () => {
  const costs = traitsData.championCosts as Record<string, number>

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
      const champions = Object.values(traitsData.champions as Record<string, string[]>)
        .filter(traits => traits.includes(entry.condition.trait!))
      expect(champions.length).toBeGreaterThanOrEqual(entry.condition.minimumActive!)
    }
  })
})
