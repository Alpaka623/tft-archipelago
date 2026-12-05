import { describe, expect, it } from 'vitest'
import {
  REFERENCE_ANCHOR_RECTS,
  buildAlignment,
  refineMatchesAtHeightScale,
  markAlignmentCached,
  promoteTrustedGroups,
  type AnchorMatch,
  type HudAlignment,
  type HudGroup,
} from './alignment'
import { PLAYER_REPORT_1080P_ALIGNMENT, PLAYER_REPORT_1080P_RUN_MATCHES } from './fixtures/alignment-1080p'

const CLIENT_1080P = { x: 0, y: 0, w: 1920, h: 1080 }

// A match for `name` placed as if the HUD were drawn at scale 0.75 and shifted right by `shiftX`
function matchAt(name: string, shiftX: number, score = 0.95): AnchorMatch {
  const anchor = REFERENCE_ANCHOR_RECTS[name]
  return {
    name,
    group: anchor.group,
    x: anchor.x * 0.75 + shiftX,
    y: anchor.y * 0.75,
    scale: 0.75,
    score,
  }
}

describe('buildAlignment', () => {
  it('keeps a saved bottom group only as cached when no bottom anchor is found in this match', () => {
    const alignment = buildAlignment('1920x1080', CLIENT_1080P, PLAYER_REPORT_1080P_RUN_MATCHES, PLAYER_REPORT_1080P_ALIGNMENT)

    expect(alignment.groups.bottom.source).toBe('cached')
    expect(alignment.groups.bottom.offsetX).toBe(0.5)
  })

  it('lets a fresh stage icon through when the bottom group is only cached', () => {
    const alignment = buildAlignment('1920x1080', CLIENT_1080P, PLAYER_REPORT_1080P_RUN_MATCHES, PLAYER_REPORT_1080P_ALIGNMENT)
    const stage = PLAYER_REPORT_1080P_RUN_MATCHES.find(match => match.name === 'stage_icon')!

    expect(alignment.groups.top.source).toBe('anchor')
    expect(alignment.groups.top.offsetX).toBeCloseTo(stage.x - REFERENCE_ANCHOR_RECTS.stage_icon.x * 0.75, 5)
  })

  it('carries groups trusted in this match as anchors', () => {
    const trusted = new Set<HudGroup>(['bottom'])
    const alignment = buildAlignment('1920x1080', CLIENT_1080P, [], PLAYER_REPORT_1080P_ALIGNMENT, trusted)

    expect(alignment.groups.bottom.source).toBe('anchor')
  })

  it('uses a fresh bottom anchor at the shifted position over the saved one', () => {
    const matches = [matchAt('buy_xp', 100), matchAt('reroll_label', 100)]
    const alignment = buildAlignment('1920x1080', CLIENT_1080P, matches, PLAYER_REPORT_1080P_ALIGNMENT)

    expect(alignment.groups.bottom.source).toBe('anchor')
    expect(alignment.groups.bottom.offsetX).toBeCloseTo(100, 5)
  })

  it('drops a carried top group that contradicts a fresh bottom anchor', () => {
    const staleTop: HudAlignment = {
      ...PLAYER_REPORT_1080P_ALIGNMENT,
      groups: { ...PLAYER_REPORT_1080P_ALIGNMENT.groups, top: { scale: 1, offsetX: 228, offsetY: 0, score: 0.97, source: 'anchor' } },
      matches: [],
    }
    const alignment = buildAlignment('1920x1080', CLIENT_1080P, [matchAt('buy_xp', 0)], staleTop)

    expect(alignment.groups.top.source).toBe('fallback')
  })
})

describe('promoteTrustedGroups', () => {
  it('trusts nothing while the bottom group is only cached', () => {
    const trusted = new Set<HudGroup>()
    const alignment = promoteTrustedGroups(
      buildAlignment('1920x1080', CLIENT_1080P, PLAYER_REPORT_1080P_RUN_MATCHES, PLAYER_REPORT_1080P_ALIGNMENT, trusted),
      trusted,
    )

    expect(trusted.size).toBe(0)
    expect(alignment.groups.bottom.source).toBe('cached')
  })

  it('trusts the bottom group and agreeing carried groups once a bottom anchor is found', () => {
    const trusted = new Set<HudGroup>()
    const alignment = promoteTrustedGroups(
      buildAlignment('1920x1080', CLIENT_1080P, [matchAt('buy_xp', 0.5)], PLAYER_REPORT_1080P_ALIGNMENT, trusted),
      trusted,
    )

    expect([...trusted].sort()).toEqual(['augment', 'bottom', 'top'])
    expect(alignment.groups.augment.source).toBe('anchor')
  })

  it('does not trust a carried top group that the stage icon on screen contradicts', () => {
    // The player's file: the bottom anchor is found 100 px right, her stage icon (0.953) sits further
    // right than the bottom group allows, the saved top group would still agree with the bottom group
    const stage = PLAYER_REPORT_1080P_RUN_MATCHES.find(match => match.name === 'stage_icon')!
    const trusted = new Set<HudGroup>()
    const alignment = promoteTrustedGroups(
      buildAlignment('1920x1080', CLIENT_1080P, [matchAt('buy_xp', 100), stage], markAlignmentCached(PLAYER_REPORT_1080P_ALIGNMENT), trusted),
      trusted,
    )

    expect(trusted.has('bottom')).toBe(true)
    expect(trusted.has('top')).toBe(false)
    expect(alignment.groups.top.source).toBe('fallback')
  })

  it('does not trust a carried augment group that the augment header on screen contradicts', () => {
    const trusted = new Set<HudGroup>()
    const alignment = promoteTrustedGroups(
      buildAlignment('1920x1080', CLIENT_1080P, [matchAt('buy_xp', 0.5), matchAt('choose_one', 300)], markAlignmentCached(PLAYER_REPORT_1080P_ALIGNMENT), trusted),
      trusted,
    )

    expect(trusted.has('augment')).toBe(false)
    expect(alignment.groups.augment.source).toBe('derived')
  })

  it('keeps a group confirmed earlier in this match when a later match contradicts it', () => {
    const stage = PLAYER_REPORT_1080P_RUN_MATCHES.find(match => match.name === 'stage_icon')!
    const trusted = new Set<HudGroup>(['bottom', 'top'])
    const confirmed = promoteTrustedGroups(PLAYER_REPORT_1080P_ALIGNMENT, trusted)
    const alignment = buildAlignment('1920x1080', CLIENT_1080P, [matchAt('buy_xp', 100), stage], confirmed, trusted)

    expect(alignment.groups.top).toMatchObject({ source: 'anchor', offsetX: 56 })
  })
})

describe('markAlignmentCached', () => {
  it('turns anchors into cached groups and keeps estimates as they are', () => {
    const alignment = buildAlignment('1920x1080', CLIENT_1080P, [matchAt('buy_xp', 0)])
    const cached = markAlignmentCached(alignment)

    expect(cached.groups.bottom.source).toBe('cached')
    expect(cached.groups.top.source).toBe('fallback')
    expect(cached.groups.augment.source).toBe('derived')
  })
})

describe('refineMatchesAtHeightScale', () => {
  // Box-resamples the anchor template to `scale` and draws it into a noise frame at (left, top)
  function frameWithAnchor(name: string, scale: number, left: number, top: number) {
    const anchor = REFERENCE_ANCHOR_RECTS[name]
    const frame = { values: new Float32Array(1920 * 1200), width: 1920, height: 1200 }
    let seed = 7
    for (let index = 0; index < frame.values.length; index++) {
      seed = (seed * 1103515245 + 12345) % 2147483648
      frame.values[index] = seed % 256
    }
    const width = Math.round(anchor.w * scale)
    const height = Math.round(anchor.h * scale)
    for (let ty = 0; ty < height; ty++) {
      for (let tx = 0; tx < width; tx++) {
        const y0 = (ty * anchor.h) / height, y1 = ((ty + 1) * anchor.h) / height
        const x0 = (tx * anchor.w) / width, x1 = ((tx + 1) * anchor.w) / width
        let sum = 0
        let count = 0
        for (let y = Math.floor(y0); y < Math.max(Math.floor(y0) + 1, Math.ceil(y1)); y++) {
          for (let x = Math.floor(x0); x < Math.max(Math.floor(x0) + 1, Math.ceil(x1)); x++) {
            sum += anchor.gray[y * anchor.w + x]!
            count++
          }
        }
        frame.values[(top + ty) * frame.width + left + tx] = sum / count
      }
    }
    return frame
  }

  it('places a match found at a slightly wrong scale where the anchor is at the height scale', () => {
    // 1920x1200 windowed: buy_xp matched at 0.873 and 2 px too high instead of 0.833
    const heightScale = 1200 / 1440
    const frame = frameWithAnchor('buy_xp', heightScale, 176, 1043)
    const found: AnchorMatch = { name: 'buy_xp', group: 'bottom', x: 177, y: 1041, scale: 0.873, score: 0.95 }

    const [placed] = refineMatchesAtHeightScale(frame, [found], 1200)

    expect(placed).toMatchObject({ x: 176, y: 1043, scale: heightScale })
    expect(placed!.score).toBeGreaterThan(0.99)
  })

  it('trusts the bottom anchor distance over a label matched at another size', () => {
    // 1600x900 windowed (client at y 32): buy_xp matched at 0.68, reroll_label at 0.625
    const matches: AnchorMatch[] = [
      { name: 'buy_xp', group: 'bottom', x: 212, y: 812, scale: 0.68, score: 0.907 },
      { name: 'reroll_label', group: 'bottom', x: 214, y: 877, scale: 0.625, score: 0.895 },
    ]

    const { bottom } = buildAlignment('1600x900', { x: 1, y: 32, w: 1600, h: 900 }, matches).groups

    expect(bottom.scale).toBe(0.625)
    expect(bottom.offsetY).toBeCloseTo(30.75, 5)
    expect(bottom.offsetX).toBeCloseTo(0.25, 5)
  })

  it('keeps matches far from the height scale or below the minimum score as they are', () => {
    const frame = frameWithAnchor('buy_xp', 1200 / 1440, 176, 1043)
    const otherScale: AnchorMatch = { name: 'buy_xp', group: 'bottom', x: 176, y: 1043, scale: 0.7, score: 0.95 }
    const weak: AnchorMatch = { name: 'buy_xp', group: 'bottom', x: 170, y: 1040, scale: 0.85, score: 0.6 }

    expect(refineMatchesAtHeightScale(frame, [otherScale, weak], 1200)).toEqual([otherScale, weak])
  })
})
