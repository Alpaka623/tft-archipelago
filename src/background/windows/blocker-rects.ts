// Where each blocker sits for the current resolution. Kept apart from blockers.ts so detection code
// can read the positions without importing the window handling.
import { blockers, session, type BlockerRect } from '../state'
import { BLOCKER_DEFS, getDefaultRect, getProfileKey, rectsAgree, type BlockerDef } from './blocker-config'

const AUGMENT_REROLL_BLOCKERS = ['augment_reroll_1_blocker', 'augment_reroll_2_blocker', 'augment_reroll_3_blocker']

export function getCurrentProfileKey(): string {
  return getProfileKey(session.gameWidth, session.gameHeight)
}

export function getActiveBlockerProfile(): Record<string, BlockerRect> {
  if (!blockers.profiles) return {}
  return blockers.profiles[getCurrentProfileKey()] ?? {}
}

// Priority: calibrated rect for this resolution (unless an anchored vision measurement disagrees),
// then the vision HUD alignment, then linear scaling
export function getAbsoluteRect(def: BlockerDef, overrides: Record<string, BlockerRect> = getActiveBlockerProfile()): BlockerRect {
  const alignment = blockers.visionAlignment?.profileKey === getCurrentProfileKey() ? blockers.visionAlignment : null
  const aligned = alignment?.blockerRects[def.windowName]
  const calibrated = overrides[def.windowName]
  // A measured HUD position beats a calibration that disagrees with it: calibrations are taken in one
  // window mode, and windowed TFT at 2560x1440 drew the bottom HUD 141 px right of the fullscreen
  // calibration. Small manual tweaks and calibration mode itself keep the calibrated rect.
  const isMeasured = aligned !== undefined && alignment?.anchoredBlockers?.includes(def.windowName) === true
  if (isMeasured && calibrated && !blockers.isCalibrationMode && !rectsAgree(calibrated, aligned)) return aligned
  return calibrated ?? aligned ?? getDefaultRect(def, session.gameWidth, session.gameHeight)
}

// The augment reroll buttons in game client pixels, whether or not their blockers are shown
export function getAugmentRerollButtonRects(): BlockerRect[] {
  return BLOCKER_DEFS.filter(def => AUGMENT_REROLL_BLOCKERS.includes(def.windowName)).map(def => getAbsoluteRect(def))
}
