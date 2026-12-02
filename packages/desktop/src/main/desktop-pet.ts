import { screen, type BrowserWindow, type BrowserWindowConstructorOptions, type WebContents } from 'electron'
import type { DesktopPetGeometry, PetDragEvent, PetEdge, PetOverlayRequest, PetSavedPosition, PetWindowConfig } from '../shared/desktop-pet'
import { clampAnchorToWorkArea, computeDesktopPetLayout, defaultPetAnchor, detectSnapEdge, findDisplayForPoint, resolvePetAnchor, toSavedPosition, type PetAnchor, type PetDisplay } from './desktop-pet-placement'

// Electron needs an explicit transparent background for frameless overlay windows.
const TRANSPARENT_WINDOW_BG = '#00000000' as const

export function supportsDesktopPetPlatform(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>): boolean {
  if (platform !== 'linux') return true
  return !env.WAYLAND_DISPLAY && env.XDG_SESSION_TYPE?.toLowerCase() !== 'wayland'
}

type DisplayEvent = 'display-added' | 'display-removed' | 'display-metrics-changed'
type ScreenApi = {
  getAllDisplays(): PetDisplay[]
  getPrimaryDisplay(): PetDisplay
  getCursorScreenPoint(): { x: number; y: number }
  on(event: DisplayEvent, listener: () => void): unknown
  off(event: DisplayEvent, listener: () => void): unknown
}
const displayEvents = ['display-added', 'display-removed', 'display-metrics-changed'] as const
const emptyOverlay: PetOverlayRequest = { kind: 'none', width: 0, height: 0 }

export class DesktopPetWindow {
  private window: BrowserWindow | null = null
  private config: PetWindowConfig | null = null
  private anchor: PetAnchor | null = null
  private miniEdge: PetEdge | null = null
  private overlay: PetOverlayRequest = emptyOverlay
  private geometry: DesktopPetGeometry | null = null
  private drag: { x: number; y: number; edge: PetEdge | null } | null = null
  private desiredInteractive = false
  private interactive: boolean | null = null
  private unseen: string[] = []
  private mainAlive = true
  private readonly supported: boolean
  private readonly screen: ScreenApi

  constructor(private readonly options: {
    create: () => BrowserWindow
    onPositionSaved: (position: PetSavedPosition) => void
    onMiniChanged: (edge: PetEdge | null) => void
    screenApi?: ScreenApi
    platformSupported?: boolean
  }) {
    this.screen = options.screenApi ?? screen
    this.supported = options.platformSupported ?? supportsDesktopPetPlatform(process.platform, process.env)
  }

  syncConfig(config: PetWindowConfig): void {
    if (!this.supported || config.mode !== 'desktop') { this.destroy(); return }
    const previous = this.config
    this.config = config
    if (!this.drag) {
      this.miniEdge = config.miniEdge
      if (!this.anchor || !previous || previous.rememberPosition !== config.rememberPosition || JSON.stringify(previous.savedPosition) !== JSON.stringify(config.savedPosition)) {
        this.anchor = resolvePetAnchor(config.savedPosition, config.rememberPosition, this.screen.getAllDisplays(), this.screen.getPrimaryDisplay(), config.size, this.miniEdge)
      }
      this.clampAnchor()
    }
    if (!this.window) this.open()
    this.applyLayout()
  }

  setOverlay(overlay: PetOverlayRequest): void {
    if (!this.window || this.drag) return
    this.overlay = overlay
    this.applyLayout()
  }

  setInteractive(interactive: boolean): void {
    this.desiredInteractive = interactive
    this.applyInteractive()
  }

  private applyInteractive(): void {
    const next = this.drag ? true : this.desiredInteractive
    if (!this.window || this.interactive === next) return
    this.interactive = next
    this.window.setIgnoreMouseEvents(!next, { forward: true })
  }

  handleDrag(event: PetDragEvent): void {
    if (!this.window || !this.anchor || !this.config) return
    const cursor = this.screen.getCursorScreenPoint()
    if (event.phase === 'start') {
      if (this.drag) return
      const edge = this.miniEdge
      if (edge && !this.overlay.peekExpanded) {
        const display = findDisplayForPoint(cursor, this.screen.getAllDisplays(), this.screen.getPrimaryDisplay())
        this.anchor = { ...clampAnchorToWorkArea(cursor, display.workArea, this.config.size, null), displayId: display.id }
      } else if (edge && this.geometry) {
        const bounds = this.window.getBounds()
        this.anchor = { ...this.anchor, x: bounds.x + this.geometry.petLeft + this.config.size / 2 }
      }
      this.drag = { x: cursor.x - this.anchor.x, y: cursor.y - this.anchor.y, edge }
      this.overlay = emptyOverlay
      this.applyInteractive()
      this.applyLayout()
      return
    }
    if (!this.drag) return
    this.anchor = { ...this.anchor, x: cursor.x - this.drag.x, y: cursor.y - this.drag.y }
    const display = findDisplayForPoint(this.anchor, this.screen.getAllDisplays(), this.screen.getPrimaryDisplay())
    this.anchor.displayId = display.id
    const edge = this.miniEdge
    if (edge && Math.abs(this.anchor.x - (edge === 'left' ? display.workArea.x : display.workArea.x + display.workArea.width)) > 48) this.miniEdge = null
    if (event.phase === 'move') { this.applyLayout(); return }
    const oldEdge = this.drag.edge
    this.drag = null
    this.miniEdge = this.config.edgeSnap ? detectSnapEdge(this.anchor, this.config.size, this.screen.getAllDisplays(), this.screen.getPrimaryDisplay()) : null
    this.clampAnchor()
    this.applyLayout()
    this.applyInteractive()
    if (this.miniEdge !== null || oldEdge !== null) this.options.onMiniChanged(this.miniEdge)
    this.savePosition()
  }

  setMiniEdge(edge: PetEdge | null): void {
    if (!this.window || !this.anchor) return
    this.miniEdge = edge
    this.clampAnchor()
    this.applyLayout()
    this.options.onMiniChanged(edge)
    this.savePosition()
  }

  resetPosition(): void {
    if (!this.config || !this.window) return
    this.miniEdge = null
    this.anchor = defaultPetAnchor(this.screen.getPrimaryDisplay(), this.config.size)
    this.clampAnchor()
    this.applyLayout()
    this.options.onMiniChanged(null)
    this.savePosition(true)
  }

  setAttention(unseen: string[]): void {
    this.unseen = unseen
    if (this.window && !this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send('antumi:desktop-pet-attention', unseen)
    }
  }
  setMainWindowAlive(alive: boolean): void {
    this.mainAlive = alive
    if (this.window && !this.window.isDestroyed() && !this.window.webContents.isDestroyed()) {
      this.window.webContents.send('antumi:desktop-pet-main-state', { alive })
    }
  }

  owns(contents: WebContents): boolean { return this.window?.webContents === contents }
  isOpen(): boolean { return this.window !== null }

  destroy(): void {
    const window = this.window
    this.clearWindow()
    window?.destroy()
  }

  private clearWindow(): void {
    for (const event of displayEvents) this.screen.off(event, this.displaysChanged)
    this.window = null
    this.config = null
    this.anchor = null
    this.miniEdge = null
    this.drag = null
    this.overlay = emptyOverlay
    this.desiredInteractive = false
    this.interactive = null
    this.geometry = null
  }

  private clampAnchor(): void {
    if (!this.anchor || !this.config) return
    const d = findDisplayForPoint(this.anchor, this.screen.getAllDisplays(), this.screen.getPrimaryDisplay())
    this.anchor = { ...clampAnchorToWorkArea(this.anchor, d.workArea, this.config.size, this.miniEdge), displayId: d.id }
  }

  private savePosition(force = false): void {
    if (!this.anchor || !this.config || (!force && !this.config.rememberPosition)) return
    const d = findDisplayForPoint(this.anchor, this.screen.getAllDisplays(), this.screen.getPrimaryDisplay())
    this.options.onPositionSaved(toSavedPosition(this.anchor, d.workArea))
  }

  private readonly displaysChanged = (): void => {
    if (!this.window || !this.anchor || !this.config) return
    const position = this.geometry?.position ?? this.config.savedPosition
    this.drag = null
    this.anchor = resolvePetAnchor(position, true, this.screen.getAllDisplays(), this.screen.getPrimaryDisplay(), this.config.size, this.miniEdge)
    this.applyLayout()
    this.applyInteractive()
  }

  private applyLayout(): void {
    if (!this.window || !this.anchor || !this.config) return
    const layout = computeDesktopPetLayout({ anchor: this.anchor, petSize: this.config.size, overlay: this.overlay,
      miniEdge: this.drag ? null : this.miniEdge, displays: this.screen.getAllDisplays(), primary: this.screen.getPrimaryDisplay() })
    this.geometry = layout.geometry
    this.window.setBounds(layout.bounds)
    this.window.webContents.send('antumi:desktop-pet-geometry', layout.geometry)
  }

  private open(): void {
    const window = this.options.create()
    this.window = window
    if (process.platform === 'darwin') {
      window.setAlwaysOnTop(true, 'floating')
      window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    } else { window.setAlwaysOnTop(true) }
    window.once('ready-to-show', () => {
      if (this.window !== window) return
      this.applyLayout()
      window.showInactive()
    })
    window.webContents.on('did-finish-load', () => {
      if (this.window !== window) return
      this.applyLayout()
      window.webContents.send('antumi:desktop-pet-attention', this.unseen)
      window.webContents.send('antumi:desktop-pet-main-state', { alive: this.mainAlive })
      this.desiredInteractive = false
      this.interactive = null
      this.applyInteractive()
    })
    for (const event of displayEvents) this.screen.on(event, this.displaysChanged)
    window.once('closed', () => { if (this.window === window) this.clearWindow() })
  }
}

export function desktopPetWindowOptions(preload: string): BrowserWindowConstructorOptions {
  return {
    width: 140, height: 140, show: false, frame: false, transparent: true, backgroundColor: TRANSPARENT_WINDOW_BG,
    hasShadow: false, resizable: false, minimizable: false, maximizable: false, fullscreenable: false,
    skipTaskbar: true, title: 'Antumi', ...(process.platform === 'darwin' ? { type: 'panel', roundedCorners: false } : {}),
    webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false }
  }
}
