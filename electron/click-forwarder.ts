// Forwards the primary button to the in-game window under the cursor through Chromium's own input
// pipeline, because Windows does not deliver those clicks to the window itself:
// - While TFT holds the mouse capture, Windows sends every click to the game, even over our windows.
// - Windows that are not focusable never get a real click: Chromium answers WM_MOUSEACTIVATE with
//   MA_NOACTIVATEANDEAT, so Windows drops the press. Since Set 19, TFT takes the capture only after
//   a press on its own window, so a click on a widget usually arrives without capture.
// It only reads the cursor and button state; the game still receives its click (nothing is blocked
// or injected into it).
import { screen } from 'electron'
import type { MousePress } from '../src/platform/types'
import { getCursorPhysicalPoint, isPrimaryMouseButtonDown } from './game-monitor'
import type { GameTracker } from './game-tracker'
import type { ManagedWindow, WindowManager } from './window-manager'

const POLL_INTERVAL_MS = 16
// how long a press waits for the game to take the capture before it counts as a real window click
const CAPTURE_WAIT_MS = 150
// a failing poll repeats every 16 ms, so its warning is logged at most this often
const POLL_ERROR_LOG_INTERVAL_MS = 10_000

interface ForwardTarget {
  managed: ManagedWindow
  x: number
  y: number
}

// Calibration makes blockers focusable for their drags; those get real clicks again
function canReceiveRealClicks(managed: ManagedWindow): boolean {
  return managed.win.isFocusable()
}

export class ClickForwarder {
  private timer: NodeJS.Timeout | null = null
  private wasButtonDown = false
  private hovered: ManagedWindow | null = null
  // window that got the forwarded mouseDown; receives moves and the mouseUp wherever the cursor is
  private pressed: ManagedWindow | null = null
  private pendingPress: { managed: ManagedWindow; pressPoint: Electron.Point; startedAt: number } | null = null
  private lastMoveKey = ''
  private lastPollErrorAt = 0
  // Lets vision tell a clicked augment reroll from a card that only lit up under the cursor
  private lastPress: MousePress | null = null

  constructor(private readonly game: GameTracker, private readonly windows: WindowManager) {}

  start(): void {
    if (this.timer || !this.game.monitor) return
    this.timer = setInterval(() => this.safePoll(), POLL_INTERVAL_MS)
  }

  getLastPress(): MousePress | null {
    return this.lastPress ? { ...this.lastPress } : null
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  // A single failure (e.g. a window closing mid-click or the game window being recreated) must not
  // end forwarding for the rest of the session; drop the current press and retry next poll
  private safePoll(): void {
    try {
      this.poll()
    } catch (error) {
      if (Date.now() - this.lastPollErrorAt > POLL_ERROR_LOG_INTERVAL_MS) {
        console.warn('Click forwarding poll failed:', error)
        this.lastPollErrorAt = Date.now()
      }
      this.pressed = null
      this.pendingPress = null
      this.hovered = null
    }
  }

  private poll(): void {
    const isButtonDown = isPrimaryMouseButtonDown()
    const isCaptured = this.game.monitor?.isGameHoldingMouseCapture() ?? false
    const wasButtonDown = this.wasButtonDown
    this.wasButtonDown = isButtonDown

    const physical = getCursorPhysicalPoint()
    const cursor = screen.screenToDipPoint(physical)
    if (isButtonDown && !wasButtonDown) this.recordPress(physical)

    if (this.pressed) {
      const target = this.toTarget(this.pressed, cursor)
      if (!target) {
        this.pressed = null
      } else if (!isButtonDown) {
        this.send(target, 'mouseUp')
        this.pressed = null
      } else {
        this.sendMove(target)
      }
      return
    }

    // A press over a window that cannot get the real click is forwarded at once. Over a focusable
    // window, the game takes the capture once it handles the press, which can be a frame after the
    // button went down (even after a quick release); no capture within CAPTURE_WAIT_MS means the
    // window got the real click.
    if (isButtonDown && !wasButtonDown) {
      const hit = this.hitTest(cursor)
      if (hit && !canReceiveRealClicks(hit.managed)) {
        this.pendingPress = null
        this.forwardPress(hit, isButtonDown)
        return
      }
      this.pendingPress = hit ? { managed: hit.managed, pressPoint: cursor, startedAt: Date.now() } : null
    }
    if (this.pendingPress) {
      const target = this.toTarget(this.pendingPress.managed, this.pendingPress.pressPoint)
      if (target && isCaptured) {
        this.pendingPress = null
        this.forwardPress(target, isButtonDown)
        return
      }
      if (!target || Date.now() - this.pendingPress.startedAt > CAPTURE_WAIT_MS) {
        console.log(`Click on ${this.pendingPress.managed.name} not forwarded (game did not take the capture)`)
        this.pendingPress = null
      }
    }

    // A focusable window gets real moves unless the game holds the capture
    const hover = isButtonDown ? null : this.hitTest(cursor)
    const hit = hover && (isCaptured || !canReceiveRealClicks(hover.managed)) ? hover : null
    if (this.hovered && this.hovered !== hit?.managed) {
      const previous = this.toTarget(this.hovered, cursor)
      if (previous) this.send(previous, 'mouseLeave')
      this.hovered = null
    }
    if (!hit) return

    if (this.hovered !== hit.managed) {
      this.hovered = hit.managed
      this.send(hit, 'mouseEnter')
    }
    this.sendMove(hit)
  }

  private recordPress(physical: Electron.Point): void {
    const client = this.game.getGameClientRect()
    if (!client) return
    this.lastPress = {
      at: Date.now(),
      x: physical.x - client.x,
      y: physical.y - client.y,
      clientWidth: client.width,
      clientHeight: client.height,
    }
  }

  private forwardPress(target: ForwardTarget, isButtonDown: boolean): void {
    console.log(`Click forwarded to ${target.managed.name}`, { x: target.x, y: target.y })
    this.send(target, 'mouseDown')
    this.pressed = target.managed
    if (!isButtonDown) {
      this.send(target, 'mouseUp')
      this.pressed = null
    }
  }

  private hitTest(cursor: Electron.Point): ForwardTarget | null {
    let hit: ForwardTarget | null = null
    this.windows.forEachIngameWindow((managed) => {
      if (hit || managed.ignoresMouseEvents || !managed.isLoaded || !managed.win.isVisible()) return
      const bounds = managed.win.getBounds()
      if (
        cursor.x >= bounds.x && cursor.x < bounds.x + bounds.width &&
        cursor.y >= bounds.y && cursor.y < bounds.y + bounds.height
      ) {
        hit = this.toTarget(managed, cursor)
      }
    })
    return hit
  }

  private toTarget(managed: ManagedWindow, cursor: Electron.Point): ForwardTarget | null {
    if (managed.win.isDestroyed()) return null
    const bounds = managed.win.getBounds()
    return { managed, x: Math.round(cursor.x - bounds.x), y: Math.round(cursor.y - bounds.y) }
  }

  private sendMove(target: ForwardTarget): void {
    const key = `${target.managed.name}:${target.x},${target.y}`
    if (key === this.lastMoveKey) return
    this.lastMoveKey = key
    this.send(target, 'mouseMove')
  }

  private send(target: ForwardTarget, type: 'mouseDown' | 'mouseUp' | 'mouseMove' | 'mouseEnter' | 'mouseLeave'): void {
    const { webContents } = target.managed.win
    if (type === 'mouseDown' || type === 'mouseUp') {
      webContents.sendInputEvent({ type, x: target.x, y: target.y, button: 'left', clickCount: 1 })
    } else {
      webContents.sendInputEvent({ type, x: target.x, y: target.y })
    }
  }
}
