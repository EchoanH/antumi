import { appendComposerInsertion, useComposerInsertions } from '../composer-insertions'
import { mergeComposerImages } from '../browser-context'
import { useShortcutLabel } from '../keyboard-shortcuts'
import { getLocale, t, tr } from '../i18n'
import { useEffect, useMemo, useState } from 'react'
import { agentDescriptor, ChatPermissionMode, needsCatalogForMode, resolveDefaultPermissionMode, type AgentKind, type AgentProfile, type ChatCatalog, type ConversationConfiguration } from '@antumi/protocol'
import { closeConversationDraft, perform, reusableAgentAccount, reusableAgentProfile, selectConversation, switchDraftMode, type DraftCarry, useChatImagesSupported, useChatOptionsSupported, useConversationWorktreesSupported, useCore, useDiscussionModelProvidersSupported, useDiscussionsSupported, useFileMentionsSupported, usePastedTextSupported, useSourceInvestigateSupported, useStartBranchSupported } from '../core-store'
import { keepHeldPastes, lostPastes, useComposerFiles } from '../composer-files'
import { OtherProjectsHint } from './OtherProjectsHint'
import { ConversationTip } from './ConversationTip'
import { defaultAgent } from '../default-agent'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel } from '../labels'
import { agentEntries, antumiEntries, commandQuery } from '../chat-commands'
import { useAgentCommands } from '../agent-command-catalog'
import { AgentQuotaHint, confirmQuota, modelText, RecommendedMark, useRecommendation } from './AgentQuota'
import { setPreference, usePreferences } from '../preferences'
import { useChatTypeface } from '../chat-typeface'
import { openWithFirstMessage, startOptions } from './ConversationActions'
import { sendsMessage } from './ChatComposer'
import { ChatAddMenu, ChatImageStrip, useComposerImages } from './ChatImages'
import { useChatCommandMenu } from './ChatCommandMenu'
import { useChatMentionMenu } from './ChatMentionMenu'
import { MentionField, useMentionedText } from './ChatMentionField'
import { useVoiceInput } from '../voice/use-voice-input'
import { VoiceErrorNotice, VoiceInputButton, VoicePreviewBar } from './VoiceInputButton'
import { messageReferences, writeMentionedText } from '../chat-mentions'
import { defaultStartMode, effortLabel, globalPermissionModeLabel, modeDescription, modeLabel, modeOptions, modeTone, startModes, useAgentBackend } from './ChatOptionsBar'
import { ChatModelPicker, ChatPicker, modelMeta } from './ChatPicker'
import { AgentIcon, CloseIcon, EnterIcon, ExternalIcon, SourceIcon } from './icons'
import { ProjectPicker } from './ProjectPicker'
import { DraftBranchPicker, useNonGitProjects, useProjectBranches } from './DraftBranchPicker'
import { composerDraft, EMPTY_DRAFT, saveComposerDraft } from '../composer-drafts'
import { inboxKey, investigationMode, rememberInvestigationProjects } from '../source-inboxes'
import { draftChoiceFor, providerChoiceKey, rememberedPick, type DraftChoice } from '../draft-choices'
import { catalogKey, providerFor } from '../model-provider-choice'
import { ProviderPicker } from './ProviderPicker'
import { AccountPicker } from './AccountPicker'
import { ModelsUnavailableNote } from './ModelsUnavailableNote'
import { DraftModeSwitch } from './DraftModeSwitch'
import { AgentAvatar } from './AgentAvatar'

type DraftPicks = Record<string, { model?: string; effort?: string }>

export function initialDraftPicks(initial: ConversationConfiguration | undefined, profile: AgentProfile | null, carry: DraftCarry | null, providerId: string | null): DraftPicks {
  return initial ? {
    [`${initial.agent}|${providerId ?? ''}`]: profile && (profile.modelProvider ?? null) !== (initial.modelProvider ?? null)
      ? { model: profile.model ?? undefined, effort: profile.effort ?? undefined }
      : { model: initial.model ?? profile?.model ?? undefined, effort: initial.effort ?? (initial.model == null ? profile?.effort ?? undefined : undefined) }
  } : profile ? { [`${profile.agent}|${providerId ?? ''}`]: { model: profile.model ?? undefined, effort: profile.effort ?? undefined } } : carry?.agent && carry.model ? { [`${carry.agent}|${providerId ?? ''}`]: { model: carry.model } } : {}
}

export function resolveDraftModel(picks: DraftPicks, agent: AgentKind | null, providerId: string | null, profile: AgentProfile | null, remembered: DraftChoice | undefined, catalog: ChatCatalog | null | undefined) {
  const pickKey = agent ? `${agent}|${providerId ?? ''}` : null
  const profilePick = profile ? { model: profile.model ?? undefined, effort: profile.effort ?? undefined } : undefined
  const pick = (pickKey ? picks[pickKey] : undefined) ?? profilePick ?? rememberedPick(remembered, catalog?.models)
  const selectedModel = pick.model && (!catalog || catalog.models.some((each) => each.id === pick.model)) ? pick.model : null
  const modelId = selectedModel ?? catalog?.models.find((each) => each.isDefault)?.id ?? null
  return { pick, selectedModel, modelId }
}

export type DraftPermissionResolution = {
  mode: ChatPermissionMode | null
  // Non-null when the global default permission mode is not offered by the agent (after its catalog
  // settled where relevant) and the draft fell back to that agent's default mode.
  fallbackFrom: ChatPermissionMode | null
}

export function resolveDraftPermissionMode(input: {
  agent: AgentKind | null
  offeredModes: readonly ChatPermissionMode[]
  profile: AgentProfile | null
  issue: boolean
  reused: boolean
  explicitMode: ChatPermissionMode | undefined
  rememberedMode: ChatPermissionMode | undefined
  investigationMode: ChatPermissionMode | null
  globalDefault: ChatPermissionMode | null | undefined
  catalogLoading: boolean
  backend?: string | null
  onProvider?: boolean
}): DraftPermissionResolution {
  const { agent, offeredModes, profile, issue, reused, explicitMode, rememberedMode, investigationMode: reading, globalDefault, catalogLoading, backend, onProvider } = input
  if (!agent) return { mode: null, fallbackFrom: null }
  if (profile?.capability === 'readOnly') return { mode: agentDescriptor(agent).readOnlyMode, fallbackFrom: null }
  if (explicitMode !== undefined) {
    return {
      mode: offeredModes.includes(explicitMode) ? explicitMode : (issue ? reading : null) ?? defaultStartMode(agent, offeredModes),
      fallbackFrom: null
    }
  }
  if (issue) return { mode: reading ?? defaultStartMode(agent, offeredModes), fallbackFrom: null }
  if (reused) {
    const mode = rememberedMode && offeredModes.includes(rememberedMode) ? rememberedMode : defaultStartMode(agent, offeredModes)
    return { mode, fallbackFrom: null }
  }
  if (globalDefault) {
    const resolved = resolveDefaultPermissionMode(agent, globalDefault, offeredModes)
    const waitingCatalog = catalogLoading && needsCatalogForMode(agent, globalDefault, backend, Boolean(onProvider))
    return { mode: resolved.mode, fallbackFrom: resolved.fallback && !waitingCatalog ? globalDefault : null }
  }
  const mode = rememberedMode && offeredModes.includes(rememberedMode) ? rememberedMode : defaultStartMode(agent, offeredModes)
  return { mode, fallbackFrom: null }
}

// A new conversation while chats are the default: the agent and projects are picked on the page,
// and the first message creates the conversation and starts the agent, so none is left empty.
// Opened on an inbox issue, it looks into that issue: the agent reads it first, in a mode that only
// reads and plans unless another is picked, and the message is what the user adds, if anything.
export function ConversationDraft() {
  const sendKey = useShortcutLabel('send-message')
  const sendLabel = [t('ChatComposer.send'), sendKey].filter(Boolean).join(' · ')
  const sendHint = sendKey ? t('ChatComposer.sendKeyHint', { keys: sendKey }) : ''
  const investigateLabel = [t('ConversationDraft.investigateEnter'), sendKey].filter(Boolean).join(' · ')
  const installed = useInstalledAgents()
  const recommendation = useRecommendation(installed)
  const from = useCore((s) => s.conversationDraftFrom)
  const draftProfileId = useCore((state) => state.draftProfileId)
  const profiles = useCore((state) => state.agentProfiles)
  const accounts = useCore((state) => state.accounts)
  const initial = from?.configuration
  const draftProfile = reusableAgentProfile(profiles, draftProfileId, initial?.agent)
  const composerId = from?.key ?? null
  // Back from a group chat draft: its topic, projects and first member come along.
  const [carry] = useState(() => useCore.getState().conversationDraftCarry)
  // Unset when nothing settles it, for each start to pick.
  const [agent, setAgent] = useState<AgentKind | null>(() => draftProfile?.agent ?? initial?.agent ?? carry?.agent ?? defaultAgent(useCore.getState().tasks, useCore.getState().conversations))
  const profile = draftProfile?.agent === agent ? draftProfile : null
  // Asked for again while the page is open (another project's ＋), it takes the new ones.
  const requested = useCore((s) => s.conversationDraftProjects)
  const [projectPaths, setProjectPaths] = useState<string[]>(() => [...(carry?.projects ?? requested?.paths ?? [])])
  useEffect(() => { if (requested) setProjectPaths([...requested.paths]) }, [requested])
  const investigateSupported = useSourceInvestigateSupported()
  const draftIssue = useCore((s) => s.conversationDraftIssue)
  const issue = investigateSupported ? draftIssue : null
  const [worktree, setWorktree] = useState(false)
  // Mentions stay only while the text they mark is unchanged.
  const [draft] = useState(() => {
    const saved = composerDraft(composerId)
    return carry && carry.text !== saved.text ? { ...saved, text: carry.text, mentions: [] } : saved
  })
  const { value, setText, setValue } = useMentionedText({ text: draft.text, mentions: draft.mentions })
  const { text } = value
  const [busy, setBusy] = useState(false)
  // Kept per agent, so switching back finds the mode picked for it.
  const [modes, setModes] = useState<Partial<Record<AgentKind, ChatPermissionMode>>>(() => {
    const mode = ChatPermissionMode.safeParse(initial?.permissionMode)
    return initial && mode.success ? { [initial.agent]: mode.data } : {}
  })
  // The model provider picked, for whichever agent it serves; null is the agent's own account.
  const [pickedProviderId, setProviderId] = useState<string | null>(() => profile ? profile.modelProvider ?? null : initial ? initial.modelProvider ?? null : carry?.modelProvider ?? (agent ? usePreferences.getState().defaultProviders[agent] : null) ?? null)
  const providerId = profile ? profile.modelProvider ?? null : pickedProviderId
  const pickKey = agent ? `${agent}|${providerId ?? ''}` : null
  // A model or effort left unpicked is the agent's own default, which the start does not pass.
  const [picks, setPicks] = useState<DraftPicks>(() => initialDraftPicks(initial, profile, carry, providerId))
  const providers = useCore((s) => s.modelProviders)
  const providerOf = (kind: AgentKind | null) => providerFor(providers, providerId, kind)
  // The account picked for each agent, kept for the conversation; unpicked follows the active one.
  const [accountPicks, setAccountPicks] = useState<Partial<Record<AgentKind, string>>>(() => {
    const initialAccount = initial ? reusableAgentAccount(useCore.getState().accounts, initial.agent, initial.account, providerId) : null
    return initial && initialAccount ? { [initial.agent]: initialAccount } : {}
  })
  const pickedAccount = agent ? reusableAgentAccount(accounts, agent, accountPicks[agent], providerId) : null
  // Each agent's models (a provider's where it runs on one), asked for once it is picked; absent
  // while asking, null when core cannot say.
  const [catalogs, setCatalogs] = useState<Record<string, ChatCatalog | null>>({})
  const rpc = useCore((s) => s.rpc)
  const deferStart = rpc?.features.includes('deferred-conversation-start') ?? false
  const optionsSupported = useChatOptionsSupported()
  const chatImagesSupported = useChatImagesSupported()
  const imagesSupported = chatImagesSupported && (!issue || (rpc?.features.includes('source-investigate-images') ?? false))
  const mentionsSupported = useFileMentionsSupported()
  const pastedTextSupported = usePastedTextSupported()
  // The primary project's branch: where its worktree starts, or what it is switched to; null keeps
  // the one checked out. Picked again for each primary.
  const startBranchSupported = useStartBranchSupported()
  // A worktree needs every project to be a git repo; core without projects.branches cannot say.
  const nonGit = useNonGitProjects(startBranchSupported ? projectPaths : [])
  const worktreesSupported = useConversationWorktreesSupported()
  const worktreeOffered = worktreesSupported && projectPaths.length > 0 && nonGit.size === 0
  const inWorktree = worktree && worktreeOffered
  const primary = startBranchSupported ? (projectPaths[0] ?? null) : null
  const branches = useProjectBranches(primary)
  const [branch, setBranch] = useState<string | null>(null)
  useEffect(() => setBranch(null), [primary])
  const startBranch = branches.options?.git ? branch : null
  const attached = useComposerImages(draft.images)
  useComposerInsertions(composerId, (insertion) => {
    setValue((current) => appendComposerInsertion(current, insertion))
    attached.setImages((current) => mergeComposerImages(current, insertion.images))
  })
  useEffect(() => saveComposerDraft(composerId, { ...value, images: attached.images }), [composerId, value, attached.images])
  const width = usePreferences((s) => s.chatWidth)
  const typeface = useChatTypeface()
  const chatCommands = useCore((s) => s.chatCommands)

  const provider = providerOf(agent)
  const key = agent ? providerId ? `${agent}|${providerId}|${provider?.revision ?? 'missing'}` : agent : null
  useEffect(() => {
    if (!agent || !key || !rpc || !optionsSupported || key in catalogs) return
    let current = true
    const settle = (catalog: ChatCatalog | null) => current && setCatalogs((known) => ({ ...known, [key]: catalog }))
    // Not through perform: an older core without the method just offers no models.
    rpc.call('conversations.chatCatalog', { agent, ...(providerId ? { modelProvider: providerId } : {}) }).then(settle, () => settle(null))
    return () => { current = false }
  }, [agent, key, provider, providerId, rpc, optionsSupported, catalogs])

  const catalog = key ? catalogs[key] : null
  // A page starts where the agent (and its picked provider, if any) was last started from it.
  const draftChoices = usePreferences((s) => s.draftChoices)
  const providerDraftChoices = usePreferences((s) => s.providerDraftChoices)
  const rememberedProvider = provider?.id ?? null
  const remembered = agent && !profile && (!providerId || rememberedProvider)
    ? draftChoiceFor(agent, rememberedProvider, draftChoices, providerDraftChoices)
    : undefined
  const { pick, selectedModel, modelId } = resolveDraftModel(picks, agent, providerId, profile, remembered, catalog)
  const model = catalog?.models.find((each) => each.id === modelId)
  const efforts = model?.efforts ?? []
  // A mode the model or settings no longer allow falls back to that agent's available default.
  const activeBackend = useAgentBackend(agent, Boolean(provider))
  const offeredModes = agent ? startModes(agent, model, activeBackend, Boolean(provider)) : []
  const investigationModes = usePreferences((s) => s.investigationModes)
  const reading = agent && issue ? investigationMode(agent, offeredModes, investigationModes[agent]) : null
  const globalDefaultPermission = useCore((s) => s.chatSettings?.defaultPermissionMode)
  const { mode, fallbackFrom } = resolveDraftPermissionMode({
    agent,
    offeredModes,
    profile,
    issue: Boolean(issue),
    reused: Boolean(initial),
    explicitMode: agent ? modes[agent] : undefined,
    rememberedMode: remembered?.mode,
    investigationMode: reading,
    globalDefault: globalDefaultPermission,
    catalogLoading: Boolean(agent && optionsSupported && catalog === undefined),
    backend: activeBackend,
    onProvider: Boolean(provider)
  })
  const currentModeDescription = agent && mode ? modeDescription(agent, mode) : null
  const permissionNote = agent && optionsSupported && mode
    ? fallbackFrom
      ? {
          tone: 'fallback' as const,
          text: currentModeDescription
            ? t('ConversationDraft.defaultPermissionFallbackWithDescription', { requested: globalPermissionModeLabel(fallbackFrom), agent: agentLabel(agent), actual: modeLabel(agent, mode), description: currentModeDescription })
            : t('ConversationDraft.defaultPermissionFallback', { requested: globalPermissionModeLabel(fallbackFrom), agent: agentLabel(agent), actual: modeLabel(agent, mode) })
        }
      : (mode === 'acceptEdits' || mode === 'auto' || mode === 'bypass') && currentModeDescription
        ? {
            tone: mode === 'bypass' ? ('bypass' as const) : undefined,
            text: t('ConversationDraft.permissionModeSummary', { mode: modeLabel(agent, mode), description: currentModeDescription })
          }
        : null
    : null
  const effort = pick.effort && (!catalog || efforts.includes(pick.effort)) ? pick.effort : null
  // The agent will work in the first project picked.
  const mentionMenu = useChatMentionMenu({ value, setText, setValue, roots: projectPaths, cwd: projectPaths[0] ?? null, agent, draft: { profileId: profile?.id, permissionMode: mode ?? undefined, ...startOptions() } })
  const voice = useVoiceInput({ input: mentionMenu.inputProps.input, setText, disabled: busy })
  const discoveredCommands = useAgentCommands(agent ? {
    agent, projectPaths, ...(profile ? { profileId: profile.id } : {}),
    ...(providerId ? { modelProvider: providerId } : {}),
    ...(pickedAccount ? { account: pickedAccount } : {})
  } : null, commandQuery(text, mentionMenu.caret, value.mentions) !== null)
  const commandEntries = useMemo(() => [...antumiEntries(chatCommands, projectPaths), ...agentEntries(discoveredCommands.commands ?? [])], [chatCommands, projectPaths, discoveredCommands.commands, getLocale()])
  const commandMenu = useChatCommandMenu({ text, caret: mentionMenu.caret, mentions: value.mentions, entries: commandEntries, agentLabel: agent ? agentLabel(agent) : '', input: mentionMenu.inputProps.input, completeOnly: true, loading: discoveredCommands.loading, sendCommand: () => {} })
  // An issue's note goes with the conversation's start, so a long paste in it stays text.
  const files = useComposerFiles({
    conversationId: null, cwd: projectPaths[0] ?? null, input: mentionMenu.inputProps.input, setValue, addImages: attached.add,
    images: imagesSupported, mentions: mentionsSupported, pastes: pastedTextSupported && !issue, readOnly: busy
  })
  // Written out for the agent picked when it goes, which may not be the one picked before.
  const writtenMessage = agent ? writeMentionedText(value, agent) : { text, references: [] }
  const written = writtenMessage.text

  const settingsLoading = Boolean(initial && agent && optionsSupported && catalog === undefined)
  const canSend = agent !== null && !busy && !voice.active && !settingsLoading && attached.uploading === 0 && (issue !== null || text.trim() !== '' || attached.images.length > 0)
  // The model a start would run, as quota windows name models; unknown until its catalog is in.
  const modelFor = (kind: AgentKind) => {
    const models = catalogs[catalogKey(kind, providerOf(kind))]?.models ?? []
    const id = (kind === agent ? selectedModel : picks[`${kind}|${providerId ?? ''}`]?.model) ?? models.find((each) => each.isDefault)?.id
    return modelText(models.find((each) => each.id === id))
  }
  const remember = (choice: DraftChoice) => {
    if (!agent || profile) return
    if (rememberedProvider) {
      const route = providerChoiceKey(agent, rememberedProvider)
      setPreference('providerDraftChoices', { ...providerDraftChoices, [route]: { ...providerDraftChoices[route], ...choice } })
    } else if (!providerId) {
      setPreference('draftChoices', { ...draftChoices, [agent]: { ...draftChoices[agent], ...choice } })
    }
  }
  const choose = (next: { model?: string; effort?: string }) => {
    if (!pickKey) return
    setPicks({ ...picks, [pickKey]: next })
    remember({ model: next.model ?? modelId ?? undefined, effort: next.effort })
  }
  const discussionsSupported = useDiscussionsSupported()
  const discussionProvidersSupported = useDiscussionModelProvidersSupported()
  const toGroup = () => ({
    text, projects: projectPaths, agent,
    ...(providerId && discussionProvidersSupported ? { modelProvider: providerId } : {}),
    model: provider && !discussionProvidersSupported ? null : selectedModel
  })
  const groupBlocked = issue ? t('DraftModeSwitch.issueBlocks') : profile ? t('DraftModeSwitch.profileBlocks') : null

  const chosen = {
    ...(optionsSupported ? { permissionMode: mode ?? undefined, ...(selectedModel ? { model: selectedModel } : {}), ...(effort ? { effort } : {}) } : {}),
    ...(providerId ? { modelProvider: providerId } : {}),
    ...(pickedAccount ? { account: pickedAccount } : {}),
    ...(profile ? { profileId: profile.id } : {})
  }
  // A start on a provider spends its plan, not the agent's own quota.
  const quotaAllows = async (kind: AgentKind) => Boolean(providerId) || confirmQuota(kind, modelFor(kind))
  const where = { projectPaths, ...(inWorktree ? { worktree: true } : {}), ...(startBranch ? { branch: startBranch } : {}) }
  // The page is how a chat start begins, as settings choose; a terminal start has its dialog.
  const create = async () => {
    if (!agent || !await quotaAllows(agent)) return null
    return perform((rpc) => rpc.call('conversations.create', { agent, ...where, ...(deferStart ? { deferStart: true, ...(rpc.features.includes('deferred-workspace') ? { deferWorkspace: true } : {}) } : {}), ...startOptions(), ...chosen }))
  }
  // A current core answers at once and fetches the issue behind the open conversation; an older
  // one fetches it and starts the agent before answering, so the page waits.
  const investigate = async () => {
    if (!agent || !issue || !await quotaAllows(agent)) return
    setBusy(true)
    const note = written.trim()
    const opened = await perform((rpc) => rpc.call('sources.investigate', {
      provider: issue.provider, instance: issue.instance, key: issue.key, agent, ...where, ...(note ? { note } : {}), ...(imagesSupported && attached.images.length > 0 ? { images: attached.images.map((image) => image.id) } : {}), ...(rpc.features.includes('chat-references') ? { references: messageReferences(writtenMessage, note) } : {}), ...startOptions(), ...chosen
    }))
    if (!opened) {
      setBusy(false)
      return
    }
    rememberInvestigationProjects(inboxKey(issue), projectPaths)
    saveComposerDraft(composerId, imagesSupported ? EMPTY_DRAFT : { ...EMPTY_DRAFT, images: attached.images })
    useCore.setState((state) => ({ conversations: { ...state.conversations, [opened.id]: opened }, conversationDraftIssue: null }))
    selectConversation(opened.id)
  }
  // Open before launching; the first message keeps its own delivery and retry state.
  const send = async () => {
    const expanded = commandMenu.expand(written)
    if (expanded !== null) {
      setText(expanded)
      return
    }
    if (!canSend) return
    if (issue) return investigate()
    if (lostPastes(value)) {
      useCore.setState({ error: t('composerFiles.pasteLost') })
      return
    }
    setBusy(true)
    const created = await create()
    if (created) {
      // The long pastes go to the conversation now that there is one, their paths into the message.
      const kept = agent ? writeMentionedText(await keepHeldPastes(created.id, value), agent) : writtenMessage
      const message = kept.text.trim()
      if (await openWithFirstMessage(created, message, attached.images, deferStart, messageReferences(kept, message))) saveComposerDraft(composerId, EMPTY_DRAFT)
      return
    }
    setBusy(false)
  }
  return (
    <section className="detail terminal-view conversation-view" aria-label={t('ConversationDraft.newConversation')}>
      <header className="detail-header conversation-header">
        <span className="terminal-view-title">{issue ? t('ConversationDraft.investigateIssue') : t('ConversationDraft.newConversation')}</span>
        <div className="toolbar">
          <button type="button" className="tool-button" aria-label={t('BackdropPicker.close')} data-tooltip={t('BackdropPicker.close')} onClick={closeConversationDraft}><CloseIcon /></button>
        </div>
      </header>
      <div className="terminal-body">
        <div className="chat-view" data-width={width} {...typeface}>
          <div className="chat-list chat-draft">
            <div className="chat-draft-start" data-investigation={Boolean(issue) || undefined}>
              {!profile && <DraftModeSwitch mode="single" carry={toGroup} blocked={groupBlocked} disabled={busy} />}
              {issue && (
                <section className="chat-draft-source" aria-label={t('ConversationDraft.investigationContext')}>
                  <div className="chat-draft-source-meta">
                    <span>{t('ConversationDraft.investigationContext')}</span>
                    <span className="chat-draft-source-divider" aria-hidden="true">·</span>
                    <a href={issue.url} target="_blank" rel="noreferrer" data-tooltip={t('ConversationDraft.openIn', { value1: issue.source })}>
                      <SourceIcon provider={issue.provider} /><span>{issue.source}</span><span className="chat-draft-source-key">{issue.key}</span><ExternalIcon />
                    </a>
                  </div>
                  <h1 className="chat-draft-source-title" title={issue.title}>{issue.title}</h1>
                  <button type="button" className="tool-button chat-draft-source-remove" aria-label={t('ConversationDraft.stopInvestigatingThisIssue')} data-tooltip={t('ConversationDraft.switchToRegularConversation')} disabled={busy}
                    onClick={() => useCore.setState({ conversationDraftIssue: null })}><CloseIcon /></button>
                </section>
              )}
              {profile ? (
                <div className="chat-draft-profile">
                  <AgentAvatar id={profile.id} />
                  <h2 className="chat-draft-title">{profile.name}</h2>
                  {profile.description && <p className="chat-draft-profile-description muted">{profile.description}</p>}
                </div>
              ) : <h2 className="chat-draft-title">{issue ? t('ConversationDraft.chooseInvestigationAgent') : from ? t('ConversationDraft.startANewConversation') : t('ConversationDraft.chooseAnAgentToStart')}</h2>}
              {!profile && <div className="chat-draft-agents" role="radiogroup" aria-label="agent">
                {installed.map((kind) => (
                  <button
                    key={kind}
                    type="button"
                    role="radio"
                    aria-checked={agent === kind}
                    className="chat-draft-agent"
                    disabled={busy}
                    onClick={() => { setAgent(kind); setProviderId(usePreferences.getState().defaultProviders[kind] ?? null); setPicks({}) }}
                  >
                    <AgentIcon agent={kind} />
                    <span>{agentLabel(kind)}</span>
                    {providerOf(kind) ? <span className="chat-draft-agent-provider">{providerOf(kind)?.name}</span> : (
                      <>
                        {recommendation?.agent === kind && <RecommendedMark recommendation={recommendation} />}
                        <AgentQuotaHint agent={kind} model={modelFor(kind)} />
                      </>
                    )}
                  </button>
                ))}
              </div>}
              {discussionsSupported && !groupBlocked && (
                <button type="button" className="link-button chat-draft-invite" disabled={busy} onClick={() => switchDraftMode('group', toGroup())}>{t('DraftModeSwitch.invite')}</button>
              )}
              <p className="chat-draft-hint muted">
                {issue
                  ? t('ConversationDraft.agentReadsTheOriginalIssueAndInvestigatesIn')
                  : from ? t('ConversationDraft.usingTheConfigurationOfWithAFreshConversation', { value1: from.title }) : t('ConversationDraft.sendingTheFirstMessageCreatesTheConversationAnd')}
              </p>
              <OtherProjectsHint agent={agent} projectCount={projectPaths.length} />
              {!issue && !profile && <ConversationTip agent={agent} agents={installed.length} images={imagesSupported} />}
            </div>
          </div>
          <div className="chat-dock">
            <div className="chat-dock-header chat-draft-projects">
              <ProjectPicker projects={projectPaths.map((path) => ({ path, worktreePath: null }))} onChange={setProjectPaths} locked={busy} />
              {branches.options?.git && (
                <DraftBranchPicker
                  options={branches.options}
                  picked={branch}
                  worktree={inWorktree}
                  locked={busy}
                  onOpen={branches.refresh}
                  onPick={setBranch}
                />
              )}
              {worktreeOffered && (
                <label
                  className="chat-draft-worktree"
                  data-tooltip-side="top"
                  data-tooltip={startBranchSupported
                    ? t('ConversationDraft.createABranchAndWorktreeForEachProject')
                    : t('ConversationDraft.createABranchAndWorktreeFromEachProject')}
                >{tr('ConversationDraft.newWorktree', { value1: <input type="checkbox" checked={worktree} disabled={busy} onChange={(event) => setWorktree(event.target.checked)} /> })}</label>
              )}
            </div>
            <div
              className="chat-input-card"
              data-working={busy || undefined}
              onDragOver={files.onDragOver}
              onDropCapture={files.onDropCapture}
            >
              {commandMenu.menu}
              {mentionMenu.menu}
              {imagesSupported && <ChatImageStrip images={attached.images} uploading={attached.uploading} onRemove={attached.remove} />}
              <MentionField
                value={value}
                setValue={setValue}
                {...commandMenu.inputProps}
                {...mentionMenu.inputProps}
                autoFocus
                readOnly={busy}
                aria-label={t('ConversationDraft.firstMessage')}
                placeholder={!agent ? t('ConversationDraft.chooseAnAgentAboveFirst') : issue ? t('ConversationDraft.additionalInstructionsOptionalEnterToInvestigate', { send: sendHint }) : t('ConversationDraft.sendTheFirstMessageToEnterToSend', { value1: profile?.name ?? agentLabel(agent), send: sendHint })}
                onPasteCapture={(event) => {
                  commandMenu.onPaste(event.clipboardData.getData('text/plain'))
                  files.onPasteCapture(event)
                  if (!event.defaultPrevented && imagesSupported && !busy) attached.handlers.onPaste(event)
                }}
                onKeyDownCapture={(event) => {
                  if (voice.onKeyDown(event) || commandMenu.onKeyDown(event) || mentionMenu.onKeyDown(event) || !sendsMessage(event)) return
                  event.preventDefault()
                  void send()
                }}
              />
              <VoicePreviewBar voice={voice} />
              <VoiceErrorNotice voice={voice} />
              <div className="chat-options">
                {(imagesSupported || files.picksFiles) && <ChatAddMenu disabled={busy} onAdd={attached.add} onFiles={files.picksFiles ? files.addPicked : undefined} />}
                {agent && (
                  <ProviderPicker agent={agent} value={providerId} hideWhenLocalOnly disabled={busy || Boolean(profile)} onChange={(next) => {
                    // Models and remembered modes differ between accounts and providers.
                    setProviderId(next)
                    setPicks({})
                    setModes((current) => {
                      const { [agent]: _dropped, ...rest } = current
                      return rest
                    })
                  }} />
                )}
                {agent && !providerId && (
                  <AccountPicker agent={agent} value={pickedAccount} disabled={busy} onChange={(next) => {
                    const { [agent]: _previous, ...rest } = accountPicks
                    setAccountPicks(next ? { ...rest, [agent]: next } : rest)
                  }} />
                )}
                {agent && optionsSupported && (
                  <>
                    <ChatPicker
                      label={t('ChatHandoff.permissionMode')}
                      value={mode}
                      placeholder={t('ChatHandoff.permissionMode')}
                      options={modeOptions(agent, offeredModes)}
                      tone={modeTone(mode)}
                      title={currentModeDescription ?? undefined}
                      disabled={busy || profile?.capability === 'readOnly'}
                      onChange={(value) => {
                        const picked = ChatPermissionMode.safeParse(value)
                        if (!picked.success) return
                        setModes({ ...modes, [agent]: picked.data })
                        if (issue) setPreference('investigationModes', { ...investigationModes, [agent]: picked.data })
                        else remember({ mode: picked.data })
                      }}
                    />
                    <span className="chat-dock-spacer" />
                    {catalog === undefined && <span className="chat-options-note muted">{t('AgentModelPicker.loadingModels')}</span>}
                    {catalog === null && !provider && <ModelsUnavailableNote agent={agent} />}
                    {catalog && (
                      <ChatModelPicker
                        models={catalog.models.map((each) => ({ value: each.id, label: each.label, description: each.description, suffix: modelMeta(each), efforts: each.efforts.map((one) => ({ value: one, label: effortLabel(one) })) }))}
                        model={modelId}
                        effort={effort}
                        disabled={busy}
                        onModel={(value) => {
                          const next = catalog.models.find((each) => each.id === value)
                          // An effort the new model does not take goes with the old one.
                          if (next) choose({ model: next.id, effort: pick.effort && next.efforts.includes(pick.effort) ? pick.effort : undefined })
                        }}
                        onEffort={(value) => choose({ ...pick, effort: value })}
                      />
                    )}
                  </>
                )}
                <VoiceInputButton voice={voice} />
                <button
                  type="button"
                  className="chat-input-button" data-tooltip-side="top-end"
                  aria-label={sendLabel}
                  data-tooltip={busy && agent ? (issue ? t('ConversationDraft.readingIssueAndStarting', { value1: agentLabel(agent) }) : inWorktree ? t('ConversationDraft.creatingWorktreeAndStarting', { value1: agentLabel(agent) }) : t('ChatComposer.starting', { value1: agentLabel(agent) })) : issue ? investigateLabel : sendLabel}
                  disabled={!canSend}
                  onClick={() => void send()}
                >
                  <EnterIcon />
                </button>
              </div>
            </div>
            {permissionNote && (
              <p className="chat-draft-permission-note" data-tone={permissionNote.tone} role={permissionNote.tone ? 'status' : undefined}>
                {permissionNote.text}
              </p>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
