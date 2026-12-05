import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const input = vi.hoisted(() => ({ buttonDown: false, cursor: { x: 0, y: 0 } }))

vi.mock('electron', () => ({ screen: { screenToDipPoint: (point: { x: number; y: number }) => point } }))
vi.mock('./game-monitor', () => ({
  getCursorPhysicalPoint: () => input.cursor,
  isPrimaryMouseButtonDown: () => input.buttonDown,
}))

const { ClickForwarder } = await import('./click-forwarder')

function fakeWindow(name: string, focusable: boolean) {
  const sendInputEvent = vi.fn()
  const managed = {
    name,
    ignoresMouseEvents: false,
    isLoaded: true,
    win: {
      isDestroyed: () => false,
      isVisible: () => true,
      isFocusable: () => focusable,
      getBounds: () => ({ x: 100, y: 100, width: 200, height: 100 }),
      webContents: { sendInputEvent },
    },
  }
  return { managed, sendInputEvent }
}

function setup(focusable: boolean) {
  const game = { captured: false }
  const window = fakeWindow('overlay_controls', focusable)
  const forwarder = new ClickForwarder(
    {
      monitor: { isGameHoldingMouseCapture: () => game.captured },
      getGameClientRect: () => ({ x: 0, y: 0, width: 2560, height: 1440 }),
    } as never,
    { forEachIngameWindow: (callback: (managed: unknown) => void) => callback(window.managed) } as never,
  )
  forwarder.start()
  const sentTypes = () => window.sendInputEvent.mock.calls.map(([event]) => event.type)
  return { game, forwarder, sentTypes }
}

function poll(): void {
  vi.advanceTimersByTime(16)
}

describe('ClickForwarder', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    input.buttonDown = false
    input.cursor = { x: 150, y: 150 }
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('forwards a click on a window that cannot be focused although the game holds no capture', () => {
    // Windows drops real presses on such windows, so forwarding is the only way the click arrives
    const { forwarder, sentTypes } = setup(false)
    poll()
    input.buttonDown = true
    poll()
    input.buttonDown = false
    poll()

    expect(sentTypes()).toEqual(expect.arrayContaining(['mouseDown', 'mouseUp']))
    expect(sentTypes().filter(type => type === 'mouseDown')).toHaveLength(1)
    forwarder.stop()
  })

  it('leaves a click on a focusable window to Windows unless the game takes the capture', () => {
    const { game, forwarder, sentTypes } = setup(true)
    poll()
    input.buttonDown = true
    poll()
    input.buttonDown = false
    vi.advanceTimersByTime(300)
    expect(sentTypes()).not.toContain('mouseDown')

    input.buttonDown = true
    poll()
    game.captured = true
    poll()
    expect(sentTypes()).toContain('mouseDown')
    forwarder.stop()
  })

  it('records the last press relative to the game client for the reroll check', () => {
    const { forwarder } = setup(false)
    input.cursor = { x: 1300, y: 1180 }
    poll()
    input.buttonDown = true
    poll()

    expect(forwarder.getLastPress()).toMatchObject({ x: 1300, y: 1180, clientWidth: 2560, clientHeight: 1440 })
    forwarder.stop()
  })
})
