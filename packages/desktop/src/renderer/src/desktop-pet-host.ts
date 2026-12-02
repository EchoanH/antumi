import { canShowDesktopPet, onDesktopPetAction, onDesktopPetMiniChanged, onDesktopPetPositionSaved, pickFolder, syncDesktopPet, tellDesktopPetAttention } from './desktop-bridge'
import { openConversationDraft, openConversationTarget, selectTask, setSettingsOpen, useCore } from './core-store'
import { setPreference, usePreferences } from './preferences'
import { unseenConversations } from './attention'
import type { PetWindowConfig } from '../../shared/desktop-pet'

export function startDesktopPetHost(): () => void {
  if (!canShowDesktopPet()) return () => {}
  let stopped = false
  let sent = ''
  let attentionKey: string | null = null
  const sync = () => {
    const p = usePreferences.getState()
    const config: PetWindowConfig = { mode: p.petMode, size: p.petSize, rememberPosition: p.petRememberPosition,
      savedPosition: p.petSavedPosition, edgeSnap: p.petEdgeSnap, miniEdge: p.petMiniEdge }
    const key = JSON.stringify(config)
    if (key === sent) return
    sent = key
    syncDesktopPet(config)
  }
  const attention = () => {
    if (usePreferences.getState().petMode !== 'desktop') { attentionKey = null; return }
    const unseen = unseenConversations(useCore.getState())
    const key = unseen.join('\n')
    if (key === attentionKey) return
    attentionKey = key
    tellDesktopPetAttention(unseen)
  }
  sync()
  attention()
  const unsubscribes = [
    usePreferences.subscribe((next, prev) => {
      sync()
      if (next.petMode !== prev.petMode) attention()
    }),
    useCore.subscribe((next, prev) => {
      if (next.conversations !== prev.conversations || next.tasks !== prev.tasks || next.unseen !== prev.unseen) attention()
    }),
    onDesktopPetPositionSaved((position) => {
      if (usePreferences.getState().petRememberPosition) setPreference('petSavedPosition', position)
    }),
    onDesktopPetMiniChanged((edge) => setPreference('petMiniEdge', edge)),
    onDesktopPetAction((action) => {
      if (action.kind === 'open-target') {
        if (action.target.kind === 'task') selectTask(action.target.id)
        else openConversationTarget(action.target.id)
      } else if (action.kind === 'new-conversation') openConversationDraft(action.projectPath ? [action.projectPath] : undefined)
      else if (action.kind === 'pick-project-new-conversation') {
        void pickFolder().then((picked) => { if (!stopped && picked) openConversationDraft([picked]) }).catch(() => {})
      } else if (action.kind === 'open-settings') setSettingsOpen(true, action.section)
    })
  ]
  return () => { stopped = true; unsubscribes.forEach((unsubscribe) => unsubscribe()) }
}
