import { editAgentProfile, openAgentProfile } from './AgentProfiles'
import { t } from '../i18n'
import { agentDescriptor, canReuseConversation, ChatPermissionMode, conversationCrashed, isLocked, shortTaskId, type AgentKind, type ChatReference, type ChatImage, type ChatItem, type Conversation } from '@antumi/protocol'
import { loadAgentProfiles, openBeside, openConversationDraft, perform, readsByInstruction, reusableAgentAccount, reusableAgentProfile, selectConversation, selectTask, showError, showView, useConversationArchiveSupported, useConversationPinSupported, useCore } from '../core-store'
import { performStart } from '../start-report'
import { proposeHandoff } from '../chat-handoff'
import { agentLabel } from '../labels'
import { offerDraft } from '../chat-drafts'
import { saidText } from '../chat-state'
import { confirmQuota } from './AgentQuota'
import { ContextMenu, MenuItem, type MenuPoint } from './ContextMenu'
import { ArchiveIcon, ArrowUpIcon, ContinueIcon, CopyIcon, HandoffIcon, PencilIcon, PinIcon, SplitIcon, SquadIcon, StopIcon, TrashIcon } from './icons'
import { conversationFailureKeys, dismissPetFailures } from '../pet-dismissed-failures'
import { EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { keepInitialMessage, sendInitialMessage } from '../initial-messages'
import { PRIMARY_KEY_LABEL } from '../shortcut-keys'
import { currentInstalledAgents, otherInstalledAgent, useInstalledAgents } from '../installed-agents'
import { askConfirm, askConfirmWithOption } from '../confirm-dialog'
import { cleanAway, worktreesToOffer } from '../conversation-worktrees'
import { refreshWorktrees } from '../worktree-store'
import { usePreferences } from '../preferences'
import { pinAgent } from '../pinned-agents'
import { sourceProject } from '../project-choices'

// Every way into a handoff ends in the conversation's composer, with the agent picked there (by
// default the other one here), to be sent from it with whatever the user adds.
export function beginHandoff(conversation: Conversation, agent?: AgentKind): void {
  const state = useCore.getState()
  const from = (conversation.taskId ? state.tasks[conversation.taskId]?.agent : null) ?? conversation.agent
  const target = agent ?? otherInstalledAgent(from, currentInstalledAgents())
  if (!target) {
    useCore.setState({ error: t('ConversationActions.onlyWasFoundOnThisComputerInstallAnother', { value1: agentLabel(from) }) })
    return
  }
  proposeHandoff(conversation.id, target)
  if (conversation.taskId) {
    selectTask(conversation.taskId)
    showView('chat')
  } else selectConversation(conversation.id)
}

// A new conversation opens as a page its first message starts.
export function newConversation(projects?: readonly string[]): void {
  openConversationDraft(projects)
}

// A project's group may lead with a chat in one of its worktrees; its ＋ starts in the project itself.
export async function newConversationInProject(project: string): Promise<void> {
  const { rpc } = useCore.getState()
  newConversation([rpc ? await sourceProject(rpc, project) : project])
}

export function useReuseConversationSupported(): boolean {
  return useCore((state) => state.rpc?.features.includes('conversation-configuration') ?? false)
}

async function reusableConfiguration(conversation: Conversation) {
  if (!canReuseConversation(conversation)) return
  const { rpc } = useCore.getState()
  const configuration = await perform((rpc) => rpc.call('conversations.configuration', { id: conversation.id }))
  if (!configuration || !rpc || useCore.getState().rpc !== rpc) return
  const retryingProfiles = Boolean(configuration.profileId && useCore.getState().agentProfilesUnavailable)
  if (retryingProfiles && !await loadAgentProfiles(rpc)) {
    if (useCore.getState().rpc === rpc) showError(t('ConversationActions.savedAgentUnavailable'))
    return
  }
  const state = useCore.getState()
  if (state.rpc !== rpc) return
  const profile = reusableAgentProfile(state.agentProfiles, configuration.profileId, configuration.agent)
  if (retryingProfiles && !profile) {
    showError(t('labels.profileNotFound'))
    return
  }
  return { configuration, state, profile }
}

export async function newConversationFrom(conversation: Conversation): Promise<void> {
  const reusable = await reusableConfiguration(conversation)
  if (!reusable) return
  const { configuration, profile, state } = reusable
  const previous = state.conversationDraftFrom
  if (previous) saveComposerDraft(previous.key, EMPTY_DRAFT)
  const key = `new-from:${crypto.randomUUID()}`
  openConversationDraft(configuration.projectPaths, null, { key, title: conversation.title, configuration }, profile?.id ?? null)
}

export function deferredStartSupported(): boolean {
  return useCore.getState().rpc?.features.includes('deferred-conversation-start') ?? false
}

// A conversation core just made, opened on its first message. Created with deferStart, it shows
// the message at once while the agent starts; an older core started it already. Resolves whether
// the message is in its hands, so the input it came from knows to clear.
export async function openWithFirstMessage(created: Conversation, text: string, images: readonly ChatImage[], deferred: boolean, references?: ChatReference[]): Promise<boolean> {
  const { rpc } = useCore.getState()
  if (deferred && rpc) {
    keepInitialMessage(created.id, text, images, references)
    useCore.setState((state) => ({ conversations: { ...state.conversations, [created.id]: created } }))
    selectConversation(created.id)
    void sendInitialMessage(created.id, rpc)
    return true
  }
  const ids = images.map((image) => image.id)
  const sent = await perform((rpc) => rpc.call('conversations.send', { id: created.id, text, ...(rpc.features.includes('chat-references') ? { references } : {}), ...(ids.length ? { images: ids } : {}) }))
  selectConversation(created.id)
  return sent !== null
}

// The composer's other send: the message opens a new conversation on this one's settings, read in
// core as the button in the header reads them, while this one keeps running.
export async function sendToNewConversation(conversation: Conversation, text: string, images: readonly ChatImage[], references?: ChatReference[]): Promise<boolean> {
  const reusable = await reusableConfiguration(conversation)
  if (!reusable) return false
  const { configuration, profile, state } = reusable
  const { agent, projectPaths } = configuration
  const modelProvider = profile ? profile.modelProvider ?? null : configuration.modelProvider ?? null
  const providerChanged = Boolean(profile && (profile.modelProvider ?? null) !== (configuration.modelProvider ?? null))
  const model = providerChanged ? profile?.model ?? null : configuration.model
  const effort = providerChanged ? profile?.effort ?? null : configuration.effort
  const account = reusableAgentAccount(state.accounts, agent, configuration.account, modelProvider)
  // A start on a provider spends its plan, not the agent's own quota.
  if (!modelProvider && !await confirmQuota(agent, model, account)) return false
  const options = useCore.getState().rpc?.features.includes('chat-options') ?? false
  const mode = ChatPermissionMode.safeParse(configuration.permissionMode)
  // An older core fences one that only reads in its agent's read-only mode; a newer one tells it.
  const fenced = profile?.capability === 'readOnly' && !readsByInstruction(state.rpc?.features)
  const permissionMode = fenced ? agentDescriptor(agent).readOnlyMode : mode.success ? mode.data : undefined
  const deferred = deferredStartSupported()
  const created = await perform(async (rpc) => {
    const current = useCore.getState()
    if (rpc !== state.rpc || rpc !== current.rpc || (profile && current.agentProfiles[profile.id] !== profile)) return null
    if (account && !reusableAgentAccount(current.accounts, agent, account, modelProvider)) {
      showError(t('ConversationDraft.accountChanged'))
      return null
    }
    return rpc.call('conversations.create', {
      agent,
      projectPaths,
      ...(deferred ? { deferStart: true, ...(rpc.features.includes('deferred-workspace') ? { deferWorkspace: true } : {}) } : {}),
      ...startOptions(),
      ...(options ? { ...(permissionMode ? { permissionMode } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : {}),
      ...(modelProvider ? { modelProvider } : {}),
      ...(profile ? { profileId: profile.id } : {}),
      ...(account ? { account } : {})
    })
  })
  return created ? openWithFirstMessage(created, text, images, deferred, references) : false
}

// A new conversation holding this one's chat up to a message, opened once core has it. A fork
// before one of the user's messages leaves that message in the new chat's input, to change or send.
export async function forkConversation(id: string, item: ChatItem): Promise<void> {
  const forked = await perform((rpc) => rpc.call('conversations.fork', { id, stageId: item.stageId, itemId: item.id }))
  if (!forked) return
  if (item.kind === 'user') offerDraft(forked.id, { text: item.text, images: item.images, references: item.references })
  selectConversation(forked.id)
}

// What a start tells core: that it may offer bypass, which an older core does not take.
export function startOptions(): { allowBypass?: boolean } {
  const options = useCore.getState().rpc?.features.includes('chat-options') ?? false
  return options ? { allowBypass: true } : {}
}

export async function continueConversation(id: string) {
  const state = useCore.getState()
  const before = state.conversations[id]
  const failureKeys = before ? conversationFailureKeys(before, state.workFailure) : []
  if (before && !await confirmQuota(before.agent)) return null
  const started = await performStart(() => id, (rpc) => rpc.call('conversations.continue', { id, ...startOptions() }))
  if (started && failureKeys.length > 0) void dismissPetFailures(failureKeys)
  return started
}

export function stopConversation(id: string) {
  return perform((rpc) => rpc.call('conversations.stop', { id }))
}

export function copyConversationId(conversationId: string): void {
  void navigator.clipboard.writeText(conversationId).catch(() => {})
}

export function renameConversation(id: string, title: string) {
  return perform((rpc) => rpc.call('conversations.rename', { id, title }))
}

export function pinConversation(id: string, pinned: boolean) {
  return perform((rpc) => rpc.call('conversations.setPinned', { id, pinned }))
}

// Archiving one with a worktree of its own asks first, offering to clean that worktree as well:
// archived, the work is done, and taking it out lays the worktree out again from its branch.
export async function archiveConversation(id: string, archived: boolean) {
  const worktrees = archived ? await worktreesToOffer(id) : []
  let clean = false
  if (worktrees.length > 0) {
    const answer = await askConfirmWithOption({ message: t('ConversationActions.archiveThisConversationWithItsWorktree'), confirm: t('ConversationActions.archive'), option: { label: t('ConversationActions.alsoCleanItsWorktree'), checked: true } })
    if (!answer) return null
    clean = answer.option
  }
  const result = await perform((rpc) => rpc.call('conversations.setArchived', { id, archived }))
  if (result && clean) await cleanAway(worktrees)
  // Taking it out may have laid its worktrees out again.
  else if (result && !archived) refreshWorktrees(0)
  return result
}

// What deleting them also deletes: the conversations they delegated to go with them.
async function delegatesNote(ids: readonly string[]): Promise<string> {
  const rpc = useCore.getState().rpc
  if (!rpc?.features.includes('agent-profiles')) return ''
  const all = await rpc.call('conversations.list', { includeTasks: true, includeDelegates: true }).catch(() => [])
  const parents = new Set(ids)
  const count = all.filter((each) => each.parentConversationId != null && parents.has(each.parentConversationId)).length
  return count > 0 ? `\n\n${t('ConversationActions.alsoDeletesItsDelegates', { count })}` : ''
}

// Several at once, asked once; resolves how many went. One core refuses stops the rest, and says why.
export async function deleteConversations(ids: readonly string[]): Promise<number> {
  if (ids.length === 0) return 0
  const worktrees = await worktreesToOffer(...ids)
  const delegates = await delegatesNote(ids)
  const message = t('ConversationActions.deleteConversations', { count: ids.length }) + delegates
  let clean = false
  if (worktrees.length > 0) {
    const answer = await askConfirmWithOption({ message, confirm: t('ChatCommandSettings.delete'), danger: true, option: { label: t('ConversationActions.alsoCleanTheirWorktrees', { count: worktrees.length }), checked: true } })
    if (!answer) return 0
    clean = answer.option
  } else if (!await askConfirm({ message, confirm: t('ChatCommandSettings.delete'), danger: true })) {
    return 0
  }
  let deleted = 0
  for (const id of ids) {
    if ((await perform((rpc) => rpc.call('conversations.delete', { id }))) === null) break
    deleted++
  }
  if (deleted > 0 && clean) await cleanAway(worktrees)
  return deleted
}

export async function deleteConversation(conversation: Conversation): Promise<boolean> {
  const worktrees = await worktreesToOffer(conversation.id)
  const delegates = await delegatesNote([conversation.id])
  let clean = false
  if (worktrees.length > 0) {
    const answer = await askConfirmWithOption({ message: t('ConversationActions.deleteThisConversationWithItsWorktree') + delegates, confirm: t('ChatCommandSettings.delete'), danger: true, option: { label: t('ConversationActions.alsoCleanItsWorktree'), checked: true } })
    if (!answer) return false
    clean = answer.option
  } else if (!await askConfirm({ message: t('ConversationActions.deleteThisConversationAndItsChatHistoryProject') + delegates, confirm: t('ChatCommandSettings.delete'), danger: true })) {
    return false
  }
  const deleted = (await perform((rpc) => rpc.call('conversations.delete', { id: conversation.id }))) !== null
  if (deleted && clean) await cleanAway(worktrees)
  return deleted
}

// The row's right-click menu: the header's actions, and the one place a conversation is deleted.
export function ConversationContextMenu({ conversation, at, onClose, onRename, onHandoff, split = null, onOpenSource = null }: {
  conversation: Conversation
  at: MenuPoint
  onClose: () => void
  onRename: () => void
  onHandoff: () => void
  // Where it can open beside the conversation in front: on the right, or in the other column.
  split?: 'right' | 'other' | null
  // Opens what it was delegated, forked or drafted from, while that is still there.
  onOpenSource?: (() => void) | null
}) {
  const pick = (action: () => void) => () => {
    onClose()
    action()
  }
  // Offered only while another agent is installed to take the work.
  const other = otherInstalledAgent(conversation.agent, useInstalledAgents())
  const pinnable = useConversationPinSupported() && !conversation.taskId
  const pinned = conversation.pinnedAt != null
  // A delegated agent's conversation goes with its caller's: it is neither put away nor handed off alone.
  const member = Boolean(conversation.parentConversationId)
  const archivable = useConversationArchiveSupported() && !conversation.taskId && !conversation.discussionId && !member
  const archived = conversation.archivedAt != null
  const busy = conversation.chat?.turn === 'running' || conversation.chat?.turn === 'awaiting'
  const profilesSupported = useCore((state) => state.rpc?.features.includes('agent-profiles') ?? false)
  const savedProfile = useCore((state) => conversation.profile && state.agentProfiles[conversation.profile.id] ? conversation.profile.id : null)
  const pinnedAgents = usePreferences((state) => state.pinnedAgentIds)
  const profileArchived = useCore((state) => savedProfile ? state.agentProfiles[savedProfile]?.archivedAt !== null : true)
  const reusable = useReuseConversationSupported() && canReuseConversation(conversation)
  const handoff = other && !archived && !member
  const restartable = !archived && !member && !conversation.taskId && !conversation.discussionId && !conversation.squadRunId && !isLocked(conversation) && !conversation.starting && !conversation.preparing && conversationCrashed(conversation)
  return (
    <ContextMenu at={at} label={t('ConversationActions.actionsForConversation', { value1: conversation.title })} onClose={onClose}>
      {split && <MenuItem label={split === 'right' ? t('ConversationActions.openInRightSplitPane') : t('ConversationActions.openInOtherPane')} icon={<SplitIcon />} hint={t('ConversationActions.click', { PRIMARY_KEY_LABEL: PRIMARY_KEY_LABEL })} onSelect={pick(() => openBeside(conversation.id))} />}
      {onOpenSource && <MenuItem label={t('ConversationList.openSource')} icon={<ArrowUpIcon />} onSelect={pick(onOpenSource)} />}
      {pinnable && !archived && <MenuItem label={pinned ? t('ConversationActions.unpin') : t('ConversationActions.pin')} icon={<PinIcon />} onSelect={pick(() => void pinConversation(conversation.id, !pinned))} />}
      <MenuItem label={t('ConversationActions.rename')} icon={<PencilIcon />} onSelect={pick(onRename)} />
      <MenuItem label={t('ConversationActions.copyConversationId')} icon={<CopyIcon />} hint={`${shortTaskId(conversation.id)}…`} onSelect={pick(() => copyConversationId(conversation.id))} />
      {/* A chat with an agent the user saved leads to that agent; saving it again would only copy it
          without its skills or servers. A direct call's stand-in profile is saved nowhere: it may be. */}
      {profilesSupported && savedProfile && <MenuItem label={t('AgentProfiles.editAgent')} icon={<SquadIcon />} onSelect={pick(() => openAgentProfile(savedProfile))} />}
      {profilesSupported && savedProfile && !profileArchived && <MenuItem label={t(pinnedAgents.includes(savedProfile) ? 'AgentProfiles.unpinFromSidebar' : 'AgentProfiles.pinToSidebar')} icon={<PinIcon />} onSelect={pick(() => pinAgent(savedProfile, !pinnedAgents.includes(savedProfile)))} />}
      {profilesSupported && !savedProfile && canReuseConversation(conversation) && <MenuItem label={t('AgentProfiles.saveFromConversation')} icon={<SquadIcon />} onSelect={pick(() => editAgentProfile({ name: conversation.title.slice(0, 60), agent: conversation.agent, model: conversation.chatOptions?.model ?? null, effort: conversation.chatOptions?.effort ?? null, modelProvider: conversation.modelProvider ?? null, capability: conversation.workspaceReadOnly || conversation.planOnly ? 'readOnly' : 'develop', instructions: conversation.profile?.instructions ?? '' }))} />}
      {(reusable || handoff || conversation.sessionId || restartable) && <>
        <div className="menu-separator" role="separator" />
        {reusable && <MenuItem label={t('ConversationActions.newWithSameConfiguration')} icon={<CopyIcon />} onSelect={pick(() => void newConversationFrom(conversation))} />}
        {handoff && <MenuItem label={t('ConversationActions.handOff')} icon={<HandoffIcon />} onSelect={pick(onHandoff)} />}
        {restartable && (
          <MenuItem
            label={t('ConversationActions.restartConversation')}
            icon={<ContinueIcon />}
            onSelect={pick(() => void continueConversation(conversation.id))}
          />
        )}
        {conversation.sessionId && <MenuItem label={t('ConversationActions.stopConversation')} icon={<StopIcon />} onSelect={pick(() => void stopConversation(conversation.id))} />}
      </>}
      <div className="menu-separator" role="separator" />
      {archivable && (
        <MenuItem
          label={archived ? t('ArchivedBar.unarchive') : t('ConversationActions.archive')}
          icon={<ArchiveIcon />}
          hint={!archived && busy ? t('ConversationActions.waitUntilTheAgentFinishesThisTurn') : null}
          disabled={!archived && busy}
          onSelect={pick(() => void archiveConversation(conversation.id, !archived))}
        />
      )}
      <MenuItem label={t('ConversationActions.deleteConversation')} icon={<TrashIcon />} danger onSelect={pick(() => void deleteConversation(conversation))} />
    </ContextMenu>
  )
}
