import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../broadcast', () => ({ broadcastState: vi.fn() }))
vi.mock('../log', () => ({ logGep: vi.fn() }))
vi.mock('../app-state', () => ({
  deriveState: () => ({ lockedShopSlots: [4, 5], bonusItems: { stock: { shopSlotPass: 0 } } }),
}))
vi.mock('../rules/engine', () => ({ invalidateRun: vi.fn(), validateCurrentRules: vi.fn() }))
vi.mock('../rules/bonus-usage', () => ({ consumeBonusItem: vi.fn(), applyPendingTraps: vi.fn() }))
vi.mock('../archipelago/checks', () => ({ validateImmediateMinorChecks: vi.fn() }))
const mouse = vi.hoisted(() => ({ lastPress: null as import('../../platform').MousePress | null }))
vi.mock('../runtime', () => ({ platform: { kind: 'electron', getLastMousePress: async () => mouse.lastPress } }))

type VisionModule = typeof import('./vision')
type StateModule = typeof import('../state')
type VisionGameState = import('../../types/vision').VisionGameState

let vision: VisionModule
let state: StateModule

const FIRST_SHOP = ['a1', 'b1', 'c1', 'd1', 'e1']
const SLIDING_SHOP = ['a2', 'b2', 'c2', 'd2', 'e2']
const SECOND_SHOP = ['a3', 'b3', 'c3', 'd3', 'e3']
const THIRD_SHOP = ['a4', 'b4', 'c4', 'd4', 'e4']

function frame(shopVisible: boolean, shopSnapshot: string[], stageFingerprint = 'stage-2-3'): VisionGameState {
  return {
    shopVisible,
    shopSnapshot,
    gold: null,
    xp: null,
    level: null,
    stageFingerprint,
    augmentScreenVisible: false,
    augmentHeaderGone: true,
    augmentCards: [],
  }
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.stubGlobal('window', globalThis)
  vi.resetModules()
  vision = await import('./vision')
  state = await import('../state')
  vision.handleVisionGameState(frame(true, FIRST_SHOP))
  mouse.lastPress = null
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('vision shop rerolls', () => {
  it('counts a full shop change while the shop stays visible', () => {
    vision.handleVisionGameState(frame(true, SECOND_SHOP))
    vi.advanceTimersByTime(1000)

    expect(state.shop.rerollsUsed).toBe(1)
  })

  it('does not count the shop sliding out when it hides (carousel)', () => {
    vision.handleVisionGameState(frame(true, SLIDING_SHOP))
    vi.advanceTimersByTime(200)
    vision.handleVisionGameState(frame(false, SLIDING_SHOP))
    vi.advanceTimersByTime(1000)

    expect(state.shop.rerollsUsed).toBe(0)
    expect(state.shop.baseline).toEqual(SLIDING_SHOP)

    vision.handleVisionGameState(frame(true, SECOND_SHOP))
    vi.advanceTimersByTime(1000)

    expect(state.shop.rerollsUsed).toBe(0)
    expect(state.shop.baseline).toEqual(SECOND_SHOP)
  })
})

describe('round end from the TFT log', () => {
  it('treats the first full change after combat as the auto refresh when the stage label misses it', () => {
    vision.handleVisionGameState(frame(true, FIRST_SHOP))
    vision.handleVisionLogRoundEnd(Date.now() - 500)
    vi.advanceTimersByTime(4000)
    vision.handleVisionGameState(frame(true, SECOND_SHOP))
    vi.advanceTimersByTime(1000)

    expect(state.shop.rerollsUsed).toBe(0)
    expect(state.shop.baseline).toEqual(SECOND_SHOP)

    vi.advanceTimersByTime(5000)
    vision.handleVisionGameState(frame(true, THIRD_SHOP))
    vi.advanceTimersByTime(1000)

    expect(state.shop.rerollsUsed).toBe(1)
  })

  it('resets the per-round counters', () => {
    vision.handleVisionGameState(frame(true, SECOND_SHOP))
    vi.advanceTimersByTime(1000)
    expect(state.shop.rerollsUsed).toBe(1)

    vision.handleVisionLogRoundEnd(Date.now())

    expect(state.shop.rerollsUsed).toBe(0)
  })

  it('is ignored when the stage label already started the round', () => {
    const endedAt = Date.now()
    vi.advanceTimersByTime(500)
    vision.handleVisionGameState(frame(true, FIRST_SHOP, 'stage-2-4'))
    vision.handleVisionGameState(frame(true, SECOND_SHOP, 'stage-2-4'))
    vi.advanceTimersByTime(1000)
    vision.handleVisionLogRoundEnd(endedAt)

    vi.advanceTimersByTime(4000)
    vision.handleVisionGameState(frame(true, THIRD_SHOP, 'stage-2-4'))
    vi.advanceTimersByTime(1000)

    expect(state.shop.rerollsUsed).toBe(1)
  })
})

describe('merged 4 gold drops', () => {
  function goldFrame(gold: number, shopSnapshot: string[]): VisionGameState {
    return { ...frame(true, shopSnapshot), gold }
  }

  beforeEach(() => {
    vision.handleVisionGameState(goldFrame(10, FIRST_SHOP))
  })

  it('does not count two quick rerolls as an XP buy', () => {
    vision.handleVisionGameState(goldFrame(6, SECOND_SHOP))
    vi.advanceTimersByTime(2000)

    expect(state.economy.xpBuysThisRound).toBe(0)
  })

  it('does not count two quick purchases as an XP buy', () => {
    vision.handleVisionGameState(goldFrame(6, ['Sold', 'Sold', 'c1', 'd1', 'e1']))
    vi.advanceTimersByTime(2000)

    expect(state.economy.xpBuysThisRound).toBe(0)
  })

  it('still counts a 4 gold drop without a shop change as an XP buy', () => {
    vision.handleVisionGameState(goldFrame(6, FIRST_SHOP))
    vi.advanceTimersByTime(2000)

    expect(state.economy.xpBuysThisRound).toBe(1)
  })
})

describe('fast XP buys and menu gating', () => {
  it('uses the HUD level read to count a fast double XP buy across a level up', () => {
    vision.handleVisionGameState({
      ...frame(true, FIRST_SHOP),
      gold: 20,
      level: 4,
      xp: { current: 8, max: 10 },
    })
    vision.handleVisionGameState({
      ...frame(true, FIRST_SHOP),
      gold: 12,
      level: 5,
      xp: { current: 6, max: 20 },
    })
    vi.advanceTimersByTime(2000)

    expect(state.economy.xpBuysThisRound).toBe(2)
  })

  it('ignores vision frames while the standalone client is in its menu', () => {
    state.session.matchState = 'menu'
    vision.handleVisionGameState({
      ...frame(true, SECOND_SHOP),
      gold: 10,
      xp: { current: 0, max: 6 },
    })
    vi.advanceTimersByTime(2000)

    expect(state.shop.rerollsUsed).toBe(0)
    expect(state.economy.gold).toBeNull()
    expect(state.economy.xpBuysThisRound).toBe(0)
  })

  it('detects rapid two-slot purchases and keeps shop baseline synced for later buys', () => {
    vision.handleVisionGameState({ ...frame(true, FIRST_SHOP), gold: 10 })
    vision.handleVisionGameState({ ...frame(true, ['a1', 'b1', 'c1', 'Sold', 'Sold']), gold: 6 })
    vi.advanceTimersByTime(600)

    expect(state.shop.baseline).toEqual(['a1', 'b1', 'c1', 'Sold', 'Sold'])
    expect(state.economy.xpBuysThisRound).toBe(0)
  })
})

describe('vision augment rerolls', () => {
  // Card fingerprints measured on Set 19 (2560x1440, 2026-12-05)
  const CARDS = ['1a6c161e1e2ce046', '8f2b555d3396dcac', 'c3a68b93b49bb82d']
  const HOVERED_FIRST = '1c6c161c1c2ccc06'
  const HOVERED_SECOND = '0e2b555d3397c9ac'
  // the first card hovered with its icon grown and moved up: 19 bits from the unhovered card
  const ENLARGED_FIRST = '3e563f1e4e2ad80f'

  function augmentFrame(cards: string[]): VisionGameState {
    return { ...frame(false, FIRST_SHOP), augmentScreenVisible: true, augmentHeaderGone: false, augmentCards: cards }
  }

  beforeEach(() => {
    // no calibration or alignment in the tests: the fallback reroll blockers sit on the Set 19 buttons
    state.session.gameWidth = 2560
    state.session.gameHeight = 1440
  })

  async function showCards(cards: string[]): Promise<void> {
    vision.handleVisionGameState(augmentFrame(cards))
    await vi.advanceTimersByTimeAsync(3000)
  }

  // The middle reroll button of a 2560x1440 client: x 1214-1345, y 1152-1205
  function press(y: number): void {
    mouse.lastPress = { at: Date.now(), x: 1280, y, clientWidth: 2560, clientHeight: 1440 }
  }

  it('does not count hovering a card, which enlarges and lights it up, as a reroll', async () => {
    await showCards(CARDS)
    await showCards([CARDS[0]!, HOVERED_SECOND, CARDS[2]!])
    await showCards([HOVERED_FIRST, CARDS[1]!, CARDS[2]!])
    await showCards([ENLARGED_FIRST, CARDS[1]!, CARDS[2]!])
    await showCards(CARDS)

    expect(state.augments.rerollsUsed).toBe(0)
  })

  it('counts a replaced card after a click on the reroll buttons, also while another card is hovered', async () => {
    await showCards(CARDS)
    await showCards([HOVERED_FIRST, CARDS[1]!, CARDS[2]!])
    press(1180)
    // a different augment in the third slot (the second card's art)
    await showCards([HOVERED_FIRST, CARDS[1]!, CARDS[1]!])

    expect(state.augments.rerollsUsed).toBe(1)
  })

  it('counts one reroll per click, so a hover right after a reroll is not another one', async () => {
    await showCards(CARDS)
    press(1180)
    await showCards([CARDS[0]!, CARDS[1]!, CARDS[0]!])
    await showCards([ENLARGED_FIRST, CARDS[1]!, CARDS[0]!])

    expect(state.augments.rerollsUsed).toBe(1)
  })

  it('does not count a card change after a click outside the reroll buttons, long ago or at another size', async () => {
    await showCards(CARDS)
    press(700)
    await showCards([ENLARGED_FIRST, CARDS[1]!, CARDS[2]!])
    mouse.lastPress = { at: Date.now(), x: 1280, y: 1180, clientWidth: 1920, clientHeight: 1080 }
    await showCards([CARDS[0]!, CARDS[1]!, CARDS[2]!])
    await showCards([ENLARGED_FIRST, CARDS[1]!, CARDS[2]!])
    press(1180)
    await vi.advanceTimersByTimeAsync(5000)
    await showCards([ENLARGED_FIRST, CARDS[0]!, CARDS[2]!])

    expect(state.augments.rerollsUsed).toBe(0)
  })
})
