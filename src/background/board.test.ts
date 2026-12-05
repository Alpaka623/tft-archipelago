import { describe, expect, it } from 'vitest'
import type { LocationCheck, LocationCondition } from '../data/locations'
import {
  championTraits,
  computeClientBoardTraits,
  formatStageRound,
  getCanonicalChampionId,
  getStageFromRound,
  isLocationCheckSatisfied,
  isLocationCheckSatisfiedByClientResult,
  TOCKERS_TRIALS_QUEUE_ID,
} from './board'
import type { ClientMatchResult } from './client-match'
import type { BoardSnapshot, LocationValidationContext } from './types'

function check(condition: LocationCondition): LocationCheck {
  return { id: 1, name: 'test', category: 'minor', condition }
}

function context(overrides: Partial<LocationValidationContext> = {}): LocationValidationContext {
  return {
    snapshot: null,
    gold: null,
    totalPlayerCombatWins: 0,
    playerCombatWinStreak: 0,
    isPlayerCombat: false,
    level: null,
    stage: null,
    ...overrides,
  }
}

function board(...units: { name: string; level?: number }[]): BoardSnapshot {
  return Object.fromEntries(units.map((unit, index) => [`cell_${index}`, { name: unit.name, level: unit.level ?? 1 }]))
}

// Any champion with a trait from the current set data, so the test survives set updates
const [championId, traits] = Object.entries(championTraits).find(([, championTraitList]) => championTraitList.length > 0)!
const trait = traits[0]!

describe('isLocationCheckSatisfied', () => {
  it('finds a champion with the required star level', () => {
    const condition: LocationCondition = { type: 'champion', championId, minimumStarLevel: 2 }

    expect(isLocationCheckSatisfied(check(condition), context({ snapshot: board({ name: championId, level: 2 }) }))).toBe(true)
    expect(isLocationCheckSatisfied(check(condition), context({ snapshot: board({ name: championId, level: 1 }) }))).toBe(false)
  })

  it('requires player combat where the check says so', () => {
    const condition: LocationCondition = { type: 'champion', championId, requiresPlayerCombat: true }
    const snapshot = board({ name: championId })

    expect(isLocationCheckSatisfied(check(condition), context({ snapshot }))).toBe(false)
    expect(isLocationCheckSatisfied(check(condition), context({ snapshot, isPlayerCombat: true }))).toBe(true)
  })

  it('counts each champion only once for a trait', () => {
    const condition: LocationCondition = { type: 'trait', trait, minimumActive: 2 }
    const duplicates = board({ name: championId }, { name: championId })

    expect(isLocationCheckSatisfied(check(condition), context({ snapshot: duplicates }))).toBe(false)
    expect(isLocationCheckSatisfied(check({ ...condition, minimumActive: 1 }), context({ snapshot: duplicates }))).toBe(true)
  })

  it('compares gold, level and stage with the live values', () => {
    expect(isLocationCheckSatisfied(check({ type: 'gold', minimumGold: 50 }), context({ gold: 50 }))).toBe(true)
    expect(isLocationCheckSatisfied(check({ type: 'gold', minimumGold: 50 }), context())).toBe(false)
    expect(isLocationCheckSatisfied(check({ type: 'level', minimumLevel: 8 }), context({ level: 7 }))).toBe(false)
    expect(isLocationCheckSatisfied(check({ type: 'stage', minimumStage: 4 }), context({ stage: 4 }))).toBe(true)
  })

  it('distinguishes total wins from win streaks', () => {
    const live = context({ totalPlayerCombatWins: 5, playerCombatWinStreak: 2 })

    expect(isLocationCheckSatisfied(check({ type: 'playerCombatWins', minimumWins: 5, consecutive: false }), live)).toBe(true)
    expect(isLocationCheckSatisfied(check({ type: 'playerCombatWins', minimumWins: 3, consecutive: true }), live)).toBe(false)
  })
})

describe('stage and round numbers', () => {
  it('maps round counts to stages: four rounds in stage 1, seven after', () => {
    expect([1, 4, 5, 11, 12].map(round => getStageFromRound(round))).toEqual([1, 1, 2, 2, 3])
    expect([1, 4, 5, 11, 12].map(round => formatStageRound(round))).toEqual(['1-1', '1-4', '2-1', '2-7', '3-1'])
  })

  it('uses ten rounds per stage in Tocker\'s Trials and caps at 3-10', () => {
    expect(formatStageRound(5, TOCKERS_TRIALS_QUEUE_ID)).toBe('1-5')
    expect(formatStageRound(11, TOCKERS_TRIALS_QUEUE_ID)).toBe('2-1')
    expect(formatStageRound(31, TOCKERS_TRIALS_QUEUE_ID)).toBe('3-10')
    expect(getStageFromRound(31, TOCKERS_TRIALS_QUEUE_ID)).toBe(3)
  })
})

describe('Set 19 champion forms, ids and traits', () => {
  function clientResult(units: { championId: string; starLevel?: number; itemIds?: string[] }[]): ClientMatchResult {
    const normalized = units.map(unit => ({
      championId: unit.championId,
      starLevel: unit.starLevel ?? 1,
      rarity: null,
      itemIds: unit.itemIds ?? [],
    }))
    return {
      gameId: 1,
      queueId: 1090,
      placement: 1,
      level: 8,
      lastRound: 30,
      health: 20,
      units: normalized,
      traits: computeClientBoardTraits(normalized),
    }
  }

  it('maps asset names and non-shop forms to the shop champion', () => {
    // The Set 19 client log writes both DA_19_Ahri and DA_Ahri19
    expect(getCanonicalChampionId('DA_Ahri19')).toBe('DA_19_Ahri')
    expect(getCanonicalChampionId('DA_19_Ahri')).toBe('DA_19_Ahri')
    expect(getCanonicalChampionId('DA_SeraphineRisingStar19')).toBe('DA_Seraphine19_Indie')
    expect(getCanonicalChampionId('DA_SeraphineSuperstar19')).toBe('DA_Seraphine19_Indie')
    expect(getCanonicalChampionId('DA_Sona19_KDA')).toBe('DA_Sona19')
    expect(getCanonicalChampionId('DA_Nidalee19_Cougar')).toBe('DA_Nidalee19')
    expect(getCanonicalChampionId('TFT_Shyvana19')).toBe('DA_Shyvana19')
    expect(getCanonicalChampionId('DA_Gnar19')).toBe('DA_Gnar19')
    // Bard's Meeps are not Bard
    expect(getCanonicalChampionId('DA_Bard19_Meeps')).not.toBe('DA_Bard19')
  })

  it('keeps the K/DA and True Damage Akali apart', () => {
    const result = clientResult([{ championId: 'DA_Akali_TrueDamage19_3StarCopy', starLevel: 3 }])

    expect(isLocationCheckSatisfiedByClientResult(check({ type: 'champion', championId: 'DA_Akali_TrueDamage19' }), result)).toBe(true)
    expect(isLocationCheckSatisfiedByClientResult(check({ type: 'champion', championId: 'DA_AkaliKDA19' }), result)).toBe(false)
  })

  it('counts forms once and adds emblems, including the placeholder Prodigy emblem', () => {
    const result = clientResult([
      { championId: 'DA_Shyvana19_Dragon' },
      { championId: 'DA_Shyvana19' },
      { championId: 'DA_Annie19' },
      { championId: 'DA_Lux19', itemIds: ['DA_Prodigy19_Emblem'] },
      { championId: 'DA_Kobuko19', itemIds: ['DA_IonicSpark19_Emblem', 'DA_Prodigy19_Emblem'] },
    ])

    expect(result.traits.find(entry => entry.name === 'Ionic Spark')?.numUnits).toBe(4)
    // Lux already is Prodigy, so only the emblem on Kobuko counts
    expect(result.traits.find(entry => entry.name === 'Prodigy')?.numUnits).toBe(2)
    expect(isLocationCheckSatisfiedByClientResult(check({ type: 'trait', trait: 'Ionic Spark', minimumActive: 4 }), result)).toBe(true)
  })

  it('counts the band Sona features as that band\'s trait', () => {
    const result = clientResult([
      { championId: 'DA_Sona19_Pentakill' },
      { championId: 'DA_Gnar19' },
      { championId: 'DA_Karthus19' },
      { championId: 'DA_Olaf19' },
      { championId: 'DA_Viego19' },
    ])

    expect(result.traits.find(entry => entry.name === 'Pentakill')?.numUnits).toBe(5)
    expect(result.traits.find(entry => entry.name === 'Producer')?.numUnits).toBe(1)
    expect(isLocationCheckSatisfiedByClientResult(check({ type: 'trait', trait: 'Pentakill', minimumActive: 5 }), result)).toBe(true)
    expect(isLocationCheckSatisfiedByClientResult(check({ type: 'champion', championId: 'DA_Sona19', minimumStarLevel: 1 }), result)).toBe(true)
  })

  it('counts an emblem once per champion, also on the Rakan clones that copy it', () => {
    // Boy Band: the clones copy Rakan's Emblem items and appear as further DA_Rakan19 units
    const rakanWithClones = computeClientBoardTraits([
      { championId: 'DA_Rakan19', itemIds: ['DA_Manager19_Emblem'] },
      { championId: 'DA_Rakan19', itemIds: ['DA_Manager19_Emblem'] },
      { championId: 'DA_Rakan19', itemIds: ['DA_Manager19_Emblem'] },
    ])
    expect(rakanWithClones.find(entry => entry.name === 'Manager')?.numUnits).toBe(1)

    // Two different champions with the emblem still count twice, and a Manager already counts once
    const twoChampions = computeClientBoardTraits([
      { championId: 'DA_Rakan19', itemIds: ['DA_Manager19_Emblem'] },
      { championId: 'DA_Kobuko19', itemIds: ['DA_Manager19_Emblem'] },
      { championId: 'DA_Leona19', itemIds: ['DA_Manager19_Emblem'] },
    ])
    expect(twoChampions.find(entry => entry.name === 'Manager')?.numUnits).toBe(3)
  })

  it('treats Beach Pop as active with one champion', () => {
    const traits = computeClientBoardTraits([{ championId: 'DA_Ashe19', itemIds: [] }])
    expect(traits.find(entry => entry.name === 'Beach Pop')).toMatchObject({ numUnits: 1, tierCurrent: 1 })
  })
})
