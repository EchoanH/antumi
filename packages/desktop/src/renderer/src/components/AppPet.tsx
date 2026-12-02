import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { PetMode } from '../../../shared/desktop-pet'
import type { ActionableTarget } from '../attention'
import {
  openConversationDraft,
  openConversationTarget,
  openOverview,
  selectTask,
  setSettingsOpen,
  useCore
} from '../core-store'
import { pickFolder } from '../desktop-bridge'
import { useLocale } from '../i18n'
import { deriveCompanionState } from '../pet-companion-state'
import { PetEventTracker, type PetNoticeEvent } from '../pet-events'
import type { Spot } from '../pet-path'
import { playPetSound } from '../pet-sound'
import { setPreference, usePreferences } from '../preferences'
import { useReducedMotion } from '../reduced-motion'
import { popupKey, type PopupEntry } from '../request-popup'
import { PetContextMenu } from './PetContextMenu'
import { PetEventToast } from './PetEventToast'
import { PetHud } from './PetHud'
import { PetPermissionBubble } from './PetPermissionBubble'
import { usePetSkin } from './PetSprite'
import { PetStage, type PetStageHandle } from './PetStage'
import { PetStatusBadge } from './PetStatusBadge'

const HOVER_OPEN_MS = 320
const HOVER_CLOSE_MS = 280

function computeInAppOverlayStyle(spot: Spot, petSize: number, estWidth: number, estHeight: number): CSSProperties {
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' ? window.innerHeight : 800
  const left = Math.max(12, Math.min(vw - estWidth - 12, spot.x - estWidth / 2))
  const aboveY = spot.y - petSize - 12
  if (aboveY >= estHeight + 12) {
    return { left, bottom: Math.max(12, vh - aboveY) }
  }
  const belowTop = Math.min(vh - estHeight - 12, Math.max(12, spot.y + 12))
  return { left, top: belowTop }
}

export function AppPet() {
  const petMode = usePreferences((s) => s.petMode)
  const style = usePreferences((s) => s.petStyle)
  const size = usePreferences((s) => s.petSize)
  const level = usePreferences((s) => s.petLevel)
  const opacity = usePreferences((s) => s.petOpacity)
  const showHud = usePreferences((s) => s.petShowHud)
  const showPermissionBubble = usePreferences((s) => s.petShowPermissionBubble)
  const notifyEvents = usePreferences((s) => s.petNotifyEvents)
  const notifySound = usePreferences((s) => s.petNotifySound)
  const dnd = usePreferences((s) => s.petDnd)

  const settingsOpen = useCore((s) => s.settingsOpen)
  const guiding = usePreferences((s) => s.setup.status === 'active')
  const tasks = useCore((s) => s.tasks)
  const conversations = useCore((s) => s.conversations)
  const unseen = useCore((s) => s.unseen)
  const squadRuns = useCore((s) => s.squadRuns)
  const agentProfiles = useCore((s) => s.agentProfiles)
  const workFailure = useCore((s) => s.workFailure)
  const locale = useLocale((s) => s.locale)
  const reduced = useReducedMotion()

  const activeInApp = petMode === 'in-app' && level !== 'off'
  // Keep art cached while Settings is open so returning from Settings never flashes clay;
  // disable completely when pet is off or running in standalone desktop mode.
  const skin = usePetSkin(style, size, !activeInApp || guiding)
  const stageRef = useRef<PetStageHandle>(null)
  const overlayRef = useRef<HTMLDivElement>(null)
  const trackerRef = useRef<PetEventTracker | null>(null)
  trackerRef.current ??= new PetEventTracker()

  const [spot, setSpot] = useState<Spot>({ x: 100, y: 680 })
  const [dismissedRequests, setDismissedRequests] = useState<ReadonlySet<string>>(() => new Set())
  const [pickedRequestId, setPickedRequestId] = useState<string | null>(null)
  const [permissionForced, setPermissionForced] = useState(false)
  const [hudMode, setHudMode] = useState<'closed' | 'hover' | 'pinned'>('closed')
  const [menuAt, setMenuAt] = useState<Spot | null>(null)
  const [notice, setNotice] = useState<PetNoticeEvent | null>(null)

  const hoverOpenTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoverCloseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const hoveringPet = useRef(false)
  const hoveringOverlay = useRef(false)

  const snapshot = useMemo(
    () => ({ tasks, conversations, unseen, squadRuns, agentProfiles, workFailure }),
    [tasks, conversations, unseen, squadRuns, agentProfiles, workFailure]
  )
  const summary = useMemo(
    () => (activeInApp ? deriveCompanionState(snapshot, dismissedRequests) : null),
    [activeInApp, snapshot, dismissedRequests, locale]
  )
  const allPendingSummary = useMemo(
    () => (activeInApp ? deriveCompanionState(snapshot) : null),
    [activeInApp, snapshot, locale]
  )

  const activePermissionQueue = summary?.pendingQueue ?? []
  const permissionVisible = activeInApp && !settingsOpen && !guiding && activePermissionQueue.length > 0 && (permissionForced || (showPermissionBubble && !dnd))

  // Reset event tracker when leaving in-app mode so re-entering never replays old notices.
  useEffect(() => {
    if (!activeInApp) {
      trackerRef.current?.reset()
      setNotice(null)
      setHudMode('closed')
      setMenuAt(null)
      setPermissionForced(false)
    }
  }, [activeInApp])

  useEffect(() => {
    if (permissionForced && activePermissionQueue.length === 0) setPermissionForced(false)
  }, [permissionForced, activePermissionQueue.length])

  useEffect(() => {
    if (!activeInApp) return
    const events = trackerRef.current?.update(snapshot, {
      dnd,
      notifyEvents,
      permissionBubbleActive: showPermissionBubble && !dnd
    }) ?? []
    if (events.length === 0) return
    const latest = events[events.length - 1]
    if (!latest) return
    setNotice(latest)
    if (notifySound && !dnd) playPetSound(latest.kind)
    if (latest.kind === 'completed' && !dnd && !reduced) {
      stageRef.current?.play('greet')
    }
  }, [activeInApp, snapshot, dnd, notifyEvents, notifySound, showPermissionBubble, reduced])

  useEffect(() => {
    if (!notice) return
    const holdMs = notice.kind === 'completed' ? 8_500 : 12_000
    const timer = setTimeout(() => setNotice((current) => (current?.id === notice.id ? null : current)), holdMs)
    return () => clearTimeout(timer)
  }, [notice])

  useEffect(() => {
    if (permissionVisible && notice && activePermissionQueue.some((e) => e.conversationId === notice.conversationId)) {
      setNotice(null)
    }
  }, [permissionVisible, notice, activePermissionQueue])

  const clearHoverTimers = useCallback(() => {
    if (hoverOpenTimer.current) { clearTimeout(hoverOpenTimer.current); hoverOpenTimer.current = null }
    if (hoverCloseTimer.current) { clearTimeout(hoverCloseTimer.current); hoverCloseTimer.current = null }
  }, [])

  useEffect(() => () => clearHoverTimers(), [clearHoverTimers])

  // Close pinned HUD or context menu on outside click or Escape.
  useEffect(() => {
    if (!menuAt && hudMode !== 'pinned') return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target
      if (target instanceof Element && (overlayRef.current?.contains(target) || target.closest('.pet-walker'))) return
      setMenuAt(null)
      setHudMode((mode) => (mode === 'pinned' ? 'closed' : mode))
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      setMenuAt(null)
      setHudMode('closed')
    }
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [menuAt, hudMode])

  const openTarget = useCallback((target: ActionableTarget) => {
    setMenuAt(null)
    setHudMode('closed')
    setNotice(null)
    if (target.kind === 'task') selectTask(target.id)
    else openConversationTarget(target.id)
  }, [])

  const openPendingRequests = useCallback(() => {
    if ((allPendingSummary?.pendingQueue.length ?? 0) === 0) return
    setDismissedRequests(new Set())
    setHudMode('closed')
    setMenuAt(null)
    setPermissionForced(true)
  }, [allPendingSummary?.pendingQueue.length])

  const dismissPermissionEntry = useCallback((entry: PopupEntry) => {
    const key = popupKey(entry.conversationId, entry.request)
    setDismissedRequests((prev) => new Set([...prev, key]))
    if (activePermissionQueue.length <= 1) setPermissionForced(false)
  }, [activePermissionQueue.length])

  const switchMode = useCallback((nextMode: PetMode) => {
    if (nextMode !== 'off' && usePreferences.getState().petLevel === 'off') {
      setPreference('petLevel', 'medium')
    }
    setPreference('petMode', nextMode)
  }, [])

  const handlePetHover = useCallback((hovering: boolean) => {
    hoveringPet.current = hovering
    clearHoverTimers()
    if (hovering) {
      if (showHud && !menuAt && !permissionVisible && hudMode === 'closed') {
        hoverOpenTimer.current = setTimeout(() => {
          if (hoveringPet.current) setHudMode('hover')
        }, HOVER_OPEN_MS)
      }
    } else {
      hoverCloseTimer.current = setTimeout(() => {
        if (!hoveringPet.current && !hoveringOverlay.current) {
          setHudMode((mode) => (mode === 'hover' ? 'closed' : mode))
        }
      }, HOVER_CLOSE_MS)
    }
  }, [clearHoverTimers, showHud, menuAt, permissionVisible, hudMode])

  const handlePetClick = useCallback(() => {
    setMenuAt(null)
    if ((allPendingSummary?.pendingQueue.length ?? 0) > 0 && showPermissionBubble && !dnd && !permissionVisible) {
      openPendingRequests()
      return
    }
    if (showHud) {
      setHudMode((current) => (current === 'pinned' ? 'closed' : 'pinned'))
      return
    }
    stageRef.current?.play('greet')
  }, [allPendingSummary?.pendingQueue.length, showPermissionBubble, dnd, permissionVisible, openPendingRequests, showHud])

  if (!activeInApp || settingsOpen || guiding || !summary || !allPendingSummary) return null

  const overlayKind = menuAt
    ? 'menu'
    : permissionVisible
      ? 'permission'
      : hudMode !== 'closed' && showHud
        ? 'hud'
        : notice && !dnd
          ? 'speech'
          : 'none'

  const overlayStyle: CSSProperties = menuAt
    ? {
        left: Math.max(12, Math.min((typeof window !== 'undefined' ? window.innerWidth : 1280) - 248, menuAt.x)),
        top: Math.max(12, Math.min((typeof window !== 'undefined' ? window.innerHeight : 800) - 340, menuAt.y))
      }
    : overlayKind === 'permission'
      ? computeInAppOverlayStyle(spot, size, 380, 320)
      : overlayKind === 'hud'
        ? computeInAppOverlayStyle(spot, size, 316, 320)
        : computeInAppOverlayStyle(spot, size, 276, 92)

  return (
    <>
      <PetStage
        ref={stageRef}
        skin={skin}
        level={level}
        mood={summary.mood}
        message={null}
        reduced={reduced}
        opacity={opacity}
        dnd={dnd}
        overlayOpen={overlayKind !== 'none'}
        statusBadge={<PetStatusBadge summary={summary} dnd={dnd} reduced={reduced} />}
        onPetClick={handlePetClick}
        onPetContextMenu={(at) => { setHudMode('closed'); setMenuAt(at) }}
        onPetHoverChange={handlePetHover}
        onSpotChange={setSpot}
      />

      {overlayKind !== 'none' && (
        <div
          ref={overlayRef}
          className="pet-inapp-overlay"
          style={overlayStyle}
          onPointerEnter={() => { hoveringOverlay.current = true; clearHoverTimers() }}
          onPointerLeave={() => {
            hoveringOverlay.current = false
            clearHoverTimers()
            hoverCloseTimer.current = setTimeout(() => {
              if (!hoveringPet.current && !hoveringOverlay.current) {
                setHudMode((mode) => (mode === 'hover' ? 'closed' : mode))
              }
            }, HOVER_CLOSE_MS)
          }}
        >
          {overlayKind === 'menu' && (
            <PetContextMenu
              mode="in-app"
              pendingCount={allPendingSummary.pendingQueue.length}
              hudOpen={hudMode !== 'closed'}
              dnd={dnd}
              miniEdge={null}
              onOpenMain={() => openOverview()}
              onNewConversation={(projectPath) => openConversationDraft(projectPath ? [projectPath] : undefined)}
              onPickProject={() => {
                void pickFolder().then((picked) => { if (picked) openConversationDraft([picked]) }).catch(() => {})
              }}
              onViewPending={openPendingRequests}
              onToggleHud={() => setHudMode((mode) => (mode === 'closed' ? 'pinned' : 'closed'))}
              onToggleDnd={() => setPreference('petDnd', !usePreferences.getState().petDnd)}
              onSwitchMode={switchMode}
              onOpenSettings={() => setSettingsOpen(true, 'pet')}
              onClose={() => setMenuAt(null)}
            />
          )}
          {overlayKind === 'permission' && (
            <PetPermissionBubble
              queue={activePermissionQueue}
              pickedId={pickedRequestId}
              onPick={setPickedRequestId}
              onOpenTarget={openTarget}
              onDismiss={dismissPermissionEntry}
            />
          )}
          {overlayKind === 'hud' && (
            <PetHud
              summary={summary}
              mode="in-app"
              dnd={dnd}
              miniEdge={null}
              onOpenTarget={openTarget}
              onOpenPermission={openPendingRequests}
              onOpenMain={() => openOverview()}
              onNewConversation={() => openConversationDraft()}
              onToggleDnd={() => setPreference('petDnd', !usePreferences.getState().petDnd)}
              onOpenSettings={() => setSettingsOpen(true, 'pet')}
              onClose={() => setHudMode('closed')}
            />
          )}
          {overlayKind === 'speech' && notice && (
            <PetEventToast
              event={notice}
              onOpen={() => openTarget(notice.target)}
              onDismiss={() => setNotice(null)}
            />
          )}
        </div>
      )}
    </>
  )
}
