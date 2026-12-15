import { SupportActions } from './ContactAuthor'
import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { agentDescriptor, agentMode, agentSupportsReadOnly, AgentProfileFields, DELEGATION_MODES, AGENT_KINDS, delegatesUnattended, forChannels, allowsChannels, unattendedPermission, savesMemoryDirectly, takesWork, rerolledAvatar, type AgentKind, type AgentProfile, type DelegationMode, type SkillRef, type SkillRepo } from '@antumi/protocol'
import { agentDefaultModelChoice, useAgentCatalogState } from '../agent-models'
import { agentProfileTemplateModel, type AgentProfileTemplate } from '../agent-profile-templates'
import { perform, useReadsByInstruction, useAgentAvatarSupported, useAgentCoordinatorSupported, useAgentMemorySupported, useAgentPermissionsSupported, useCodingRulesEnabled, useCore, useProfileDelegationModeSupported } from '../core-store'
import { coordinatesNow, newlyCoordinating } from '../agent-coordinator-fields'
import { useInstalledAgents } from '../installed-agents'
import { agentLabel, channelBlockerText } from '../labels'
import { t } from '../i18n'
import { usePreferences } from '../preferences'
import { useAgentProfileDraft } from '../agent-profile-drafts'
import { downloadAgentProfileMarkdown, type AgentProfileMarkdownWarning } from '../agent-profile-markdown'
import { askConfirm } from '../confirm-dialog'
import { channelAgentChoices, channelBlocker, newlyAllowed, openChannelRun, withMemory, withMode, withUnattendedDelegation } from '../agent-permission-fields'
import { MascotAvatar } from './AgentAvatar'
import { AgentIcon, BoardIcon, BookmarkIcon, ChatIcon, CheckIcon, ClockIcon, DownloadIcon, GroupChatIcon, PersonIcon, PlugIcon, SlidersIcon } from './icons'
import { hasWork, useAgentWork, useAgentWorkSupported, workCounts } from '../agent-work'
import { agentPageSection, agentPageSections, type AgentPageSection } from '../agent-page-sections'
import { conversationState } from '../conversation-state'
import { AgentWork } from './AgentWork'
import { AgentModelPicker } from './AgentModelPicker'
import { ChatPicker } from './ChatPicker'
import { modeLabel, modeOptions } from './ChatOptionsBar'
import { ProviderPicker } from './ProviderPicker'
import { AgentWechatAccess } from './AgentWechatAccess'
import { InfoTip } from './InfoTip'
import { Toggle } from './SettingsControls'
import { GroupedChecklist } from './GroupedChecklist'
import type { ChecklistGroup } from '../grouped-checklist'
import { AgentChannels } from './AgentChannels'
import { useChannelOpenSupported, useChannels, useChannelsSupported } from '../channels'
import { AgentMemories } from './AgentMemories'
import { ProjectPicker } from './ProjectPicker'
import { agentHome, openAgentHome, resetAgentHome, useAgentHomeSupported } from '../agent-home'
import { useAgentMemories } from '../agent-memories'
import { useAgentPatrolSupported } from '../agent-patrol'
import { AgentPatrol } from './AgentPatrol'
import { AgentRoutines } from './AgentRoutines'
import { AgentHomeStatus } from './AgentHomeStatus'
import { AgentChannelThreads } from './AgentChannelThreads'
import { groupSections } from '../agent-groups'
import './agent-profile-editor.css'

// A skill as the checklist names it, and the skills of each repository as its groups.
const skillId = (ref: SkillRef) => `${ref.repo}/${ref.skill}`
function skillGroups(repos: readonly SkillRepo[]): ChecklistGroup[] {
  return repos.flatMap((repo) => {
    const items = repo.skills.filter((skill) => skill.problem === null).map((skill) => ({ id: skillId({ repo: repo.id, skill: skill.name }), label: skill.name, detail: skill.description }))
    return items.length > 0 ? [{ id: repo.id, label: repo.plugin?.name ?? repo.id, items }] : []
  })
}

// The skills picked, back from the checklist's names: one no longer installed keeps its reference.
function skillRefs(ids: readonly string[], repos: readonly SkillRepo[], current: readonly SkillRef[]): SkillRef[] {
  const known = new Map([...current, ...repos.flatMap((repo) => repo.skills.map((skill) => ({ repo: repo.id, skill: skill.name })))].map((ref) => [skillId(ref), ref]))
  return ids.flatMap((id) => known.get(id) ?? [])
}

// The modes a developing profile can be delegated in: those of its agent's that Antumi may pick for it.
const delegationModes = (agent: AgentKind): DelegationMode[] => DELEGATION_MODES.filter((mode) => mode in agentDescriptor(agent).modes)
const CALLER_MODE = 'caller'
// Allowing everything also needs a native bypass or an unattended mode Antumi can answer for.
const HELD_MODES: readonly DelegationMode[] = ['ask', 'acceptEdits', 'auto']
const heldModes = (agent: AgentKind): DelegationMode[] => HELD_MODES.filter((mode) => mode in agentDescriptor(agent).modes)
const HANDS = 'hands'
const COORDINATES = 'coordinates'

// How an agent open on chat platforms runs there, in words (openChannelRun): an agent held to no
// mode runs everything allowed, which a bare "in its permission mode" would hide.
function openChannelRunText(fields: Parameters<typeof openChannelRun>[0]): string {
  const run = openChannelRun(fields)
  return run.kind === 'reads' ? t('AgentPermissions.channelsRunReads')
    : run.kind === 'waits' ? t('AgentPermissions.channelsRunWaits', { mode: modeLabel(fields.agent, run.mode) })
    : t(run.modeSet ? 'AgentPermissions.channelsRunAllowed' : 'AgentPermissions.channelsRunUnset')
}

export type ProfileEditorSection = AgentPageSection

function markdownWarningText(warning: AgentProfileMarkdownWarning): string {
  if (warning.kind === 'truncated') {
    const field = warning.field === 'name' ? t('AgentProfiles.name')
      : warning.field === 'description' ? t('AgentProfiles.expertise')
      : warning.field === 'instructions' ? t('AgentProfiles.instructions')
      : warning.field === 'skills' ? t('AgentProfiles.skills')
      : 'MCP'
    return t('AgentMarkdown.warningTruncated', { field, limit: warning.limit })
  }
  if (warning.kind === 'unmatched-skills') return t('AgentMarkdown.warningUnmatchedSkills', { names: warning.names.join(', ') })
  return t('AgentMarkdown.warningUnmatchedMcp', { names: warning.names.join(', ') })
}

// initialSection: the one to open on, for whatever leads here about one of them. groupId: the group
// a new profile goes in; the form has no group field, and saving an existing profile keeps its own.
export function AgentProfileEditor({ profile, seed, template, copyFrom, imported, draftKey, onCancelCopy, initialSection, groupId = null, onSaved }: { profile: AgentProfile | null; seed: AgentProfileFields | null; template: AgentProfileTemplate | null; copyFrom?: string | null; imported?: { sourceName: string | null; warnings: readonly AgentProfileMarkdownWarning[] } | null; draftKey?: string; onCancelCopy?: () => void; initialSection?: ProfileEditorSection; groupId?: string | null; onSaved: (profile: AgentProfile) => void }) {
  const formId = useId()
  const installed = useInstalledAgents()
  const agentDefaultModels = useCore((s) => s.chatSettings?.agentDefaultModels)
  const draft = useAgentProfileDraft(profile, seed, template?.id, installed[0] ?? 'claude', copyFrom, draftKey)
  const { fields, setFields, replaceBaseline } = draft
  const [picked, setSection] = useState<ProfileEditorSection | null>(initialSection ?? null)
  const [saved, setSaved] = useState(false)
  const profiles = useCore((state) => state.agentProfiles)
  const squads = useCore((state) => state.squads)
  const groups = useCore((state) => state.agentGroups)
  const groupName = groups.find((group) => group.id === (profile ? profile.groupId : groupId))?.name ?? null
  const repos = useCore((state) => state.skillRepos)
  // Only once the library has loaded: before, every picked skill would read as gone.
  const skillsMissing = repos.length > 0 && !!fields.skills?.some((ref) => !repos.some((repo) => repo.id === ref.repo && repo.skills.some((skill) => skill.name === ref.skill && skill.problem === null)))
  const servers = useCore((state) => state.mcpServers)
  const provider = useCore((state) => state.modelProviders.find((item) => item.id === fields.modelProvider) ?? null)
  const hasProviders = agentDescriptor(fields.agent).capabilities.modelProviders.length > 0
  const modeSupported = useProfileDelegationModeSupported()
  const permissionsSupported = useAgentPermissionsSupported()
  const coordinatorSupported = useAgentCoordinatorSupported()
  const codingRulesEnabled = useCodingRulesEnabled()
  // Only a saved agent has a face to reroll, and only on a core that keeps it.
  const rerolls = useAgentAvatarSupported() && profile !== null
  const homes = useAgentHomeSupported()
  const patrols = useAgentPatrolSupported()
  // The agent as core has it now, which names its home conversation once one is open.
  const home = useCore((state) => { const current = profile ? state.agentProfiles[profile.id] : null; return current ? agentHome(current, state.conversations) : null })
  // Left out where the agent never had any, so a form opened and closed again is not a change.
  const setProjects = (paths: string[]) => {
    const { projectPaths: _none, ...rest } = fields
    setFields(paths.length > 0 || profile?.projectPaths ? { ...rest, projectPaths: paths } : rest)
  }
  const channels = useChannels()
  // A core that tells one that only reads to read takes any agent kind for it.
  const readsByInstruction = useReadsByInstruction()
  const readOnlyUnsupported = !readsByInstruction && !forChannels(fields) && fields.capability !== 'develop' && !agentSupportsReadOnly(fields.agent)
  const { catalog, refreshing, refreshFailed, refresh } = useAgentCatalogState(readOnlyUnsupported ? null : fields.agent, true, provider, fields.modelProvider)
  const quickPreference = usePreferences((state) => state.quickModels[fields.agent])
  const [modelPending, setModelPending] = useState(Boolean(template))
  // Only check imported model/effort while still targeting the imported engine/provider; if a
  // restored draft already switched engines, checking baseline against the new catalog would
  // wipe a valid model from the imported baseline.
  const [importedModelCheck, setImportedModelCheck] = useState(Boolean(
    imported && (seed?.model || seed?.effort)
    && fields.agent === seed?.agent
    && (fields.modelProvider ?? null) === (seed?.modelProvider ?? null)
  ))
  useEffect(() => {
    if (!template || !modelPending || catalog === undefined) return
    setFields((current) => ({ ...current, ...agentProfileTemplateModel(template, current.agent, catalog, provider?.smallModel ?? quickPreference, Boolean(provider)) }))
    setModelPending(false)
  }, [template, modelPending, catalog, provider, quickPreference])
  useEffect(() => {
    if (!importedModelCheck || readOnlyUnsupported || catalog === undefined) return
    setImportedModelCheck(false)
    if (!catalog?.models.length) return
    replaceBaseline((current) => {
      if (!current.model && !current.effort) return current
      const matched = current.model
        ? catalog.models.find((item) => item.id === current.model)
        : catalog.models.find((item) => item.isDefault) ?? catalog.models[0]
      if (!matched) return { ...current, model: null, effort: null }
      if (current.effort && !matched.efforts.includes(current.effort)) return { ...current, effort: null }
      return current
    })
  }, [importedModelCheck, readOnlyUnsupported, catalog, replaceBaseline])
  const form = useRef<HTMLFormElement>(null)
  const usage = useRef<HTMLDivElement>(null)
  const saving = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const save = async () => {
    if (modelPending || importedModelCheck || readOnlyUnsupported || platformUnsupported || saving.current) return
    if (!fields.name.trim()) { setError(t('ProfileEditor.nameRequired')); setSection('config'); requestAnimationFrame(() => document.getElementById(`${formId}-name`)?.focus()); return }
    const parsed = AgentProfileFields.safeParse(permissionsSupported ? { ...fields, permissions: fields.permissions ?? null } : fields)
    if (!parsed.success) { setError(parsed.error.issues[0]?.message ?? ''); return }
    // Allowing everything, and memory taking effect at once, are said out loud once more before they
    // take effect, however they got into the form: picked here, copied from another agent or read
    // from a file. Opening a chat platform is said where its connection is opened (AgentChannels).
    // Turned down, the form stays as it is.
    const opening = newlyAllowed(profile, parsed.data)
    if (permissionsSupported && opening.bypass && !await askConfirm({
      message: t('AgentPermissions.confirmEverything', { name: parsed.data.name }) + (opening.memory ? t('AgentPermissions.confirmMemory') : ''), confirm: t('ChatPlan.allowEverything')
    })) return
    if (permissionsSupported && opening.memory && !opening.bypass && !await askConfirm({
      message: t('AgentPermissions.confirmMemoryOnly', { name: parsed.data.name }), confirm: t('AgentPermissions.memoryDirect')
    })) return
    // Coming to only coordinate changes where its conversations work and what it takes, said once;
    // going back to doing the work itself is not asked about.
    if (coordinatorSupported && newlyCoordinating(profile, parsed.data) && !await askConfirm({
      message: t('AgentCoordinator.confirm', { name: parsed.data.name }), confirm: t('AgentCoordinator.coordinates')
    })) return
    if (saving.current || !form.current) return
    saving.current = true
    setBusy(true)
    setError(null)
    const saved = await perform((rpc) => rpc.call('agentProfiles.save', { ...parsed.data, ...(profile ? { id: profile.id } : groupId ? { groupId } : {}) }))
    saving.current = false
    if (saved) {
      useCore.setState((state) => ({ agentProfiles: { ...state.agentProfiles, [saved.id]: saved } }))
      draft.commit(saved, saved.id)
    }
    if (!form.current) return
    setBusy(false)
    if (!saved) { setError(useCore.getState().error); return }
    setSaved(true)
    onSaved(saved)
  }
  const agents = installed.includes(fields.agent) ? installed : [fields.agent, ...installed]
  const onPlatform = channels.some((channel) => channel.profileId === profile?.id)
  const channelsSupported = useChannelsSupported()
  const audience = fields.audience ?? 'user'
  const toChannels = audience === 'channels'
  const channelsEnabled = audience !== 'user'
  // Open on a connection of its, which is the user's choice for each (ChannelFields.open): there it
  // runs as it does anywhere else. Locked down on all, an agent that only answers on chat platforms
  // has no tools, mode or memory of its own to set.
  const channelOpen = useChannelOpenSupported()
  const ownedChannels = channels.filter((channel) => channel.profileId === profile?.id)
  const opened = channelOpen && ownedChannels.some((channel) => channel.open === true)
  const lockedDown = toChannels && !opened
  const antumiMcp = agentDescriptor(fields.agent).capabilities.antumiMcp !== false
  const targets = [
    {
      field: 'callableProfiles', label: t('AgentProfiles.callable'), empty: t('ProfileEditor.noAgents'),
      records: profiles, available: Object.values(profiles).filter((item) => item.archivedAt === null && !forChannels(item) && takesWork(item) && item.id !== profile?.id)
    },
    {
      field: 'callableSquads', label: t('TeamCalls.callable'), empty: t('ProfileEditor.noTeams'),
      records: squads, available: Object.values(squads).filter((item) => item.archivedAt === null)
    }
  ] as const
  // Agents it may call under their groups' names; teams have no groups.
  const targetSections = (field: (typeof targets)[number]['field'], available: readonly { id: string; name: string; groupId?: string | null }[]) =>
    field === 'callableProfiles' ? groupSections(available, (item) => item.groupId, groups, t('AgentGroups.ungrouped')) : [{ id: field, label: null, items: available }]
  const targetGroups = antumiMcp ? targets.map((group) => {
    const selected = fields[group.field] ?? []
    const missing = selected.filter((id) => !group.available.some((item) => item.id === id))
    return { ...group, selected, missing }
  }) : []
  // An agent for a chat platform is one its agent kind can run on each of its connections as set.
  const opens = channelOpen ? ownedChannels.map((channel) => channel.open === true) : null
  const blocker = channelsEnabled ? channelBlocker(fields, opens) : null
  const platformUnsupported = blocker !== null
  const problem = error ?? (blocker ? channelBlockerText(blocker, channelOpen) : readOnlyUnsupported ? t('AgentTemplates.readOnlyUnsupported') : null)
  // Who has a memory is core's to say, a conversation at a time (docs/ARCHITECTURE.md, 智能体记忆);
  // this only leaves out a page that would stay empty. A saved agent's conversations have one
  // except those a chat platform opens locked down, and an agent that only answers there locked
  // down has no others. core still keeps and lists one for it, should it come to work for the user.
  // A new agent has the section too, saying where its memories will be, so a form saved and the
  // page it becomes list the same sections.
  const memoryOn = useAgentMemorySupported() && (!forChannels(profile ?? fields) || opened)
  const remembering = memoryOn ? profile : null
  const memory = useAgentMemories(remembering?.id ?? null)
  const waiting = memory?.memories.filter((each) => each.status === 'pending').length ?? 0
  const memoryCount = !remembering ? t('ProfileEditor.afterSaving') : !memory ? '' : !memory.enabled ? t('ProfileEditor.memoryOff')
    : waiting > 0 ? t('ProfileEditor.memoryCountWaiting', { count: memory.memories.length - waiting, waiting }) : t('ProfileEditor.memoryCount', { count: memory.memories.length })
  // What it has on its hands is read from what is saved, so an agent being made has none to show.
  const workSupported = useAgentWorkSupported()
  const working = workSupported ? profile : null
  // Read while the page is open: its work, its routines' runs and its threads on chat platforms.
  const work = useAgentWork(working?.id ?? null, true)
  const { underWay, waiting: waitingOnUser } = work ? workCounts(work) : { underWay: 0, waiting: 0 }
  const workSummary = [underWay > 0 && t('ProfileEditor.workUnderWay', { count: underWay }), waitingOnUser > 0 && t('ProfileEditor.workWaiting', { count: waitingOnUser })].filter(Boolean).join(' · ')
  const threads = work?.threads ?? []
  const threadsWaiting = threads.filter((thread) => thread.awaiting).length
  // What the user lets it do, wherever it runs. An agent that only reads has no mode to be held to.
  const develops = fields.capability === 'develop'
  // One that only reads has a mode of its own on a core that holds it to reading by its instructions.
  const holdsMode = develops || readsByInstruction
  const mode = agentMode(fields)
  const direct = savesMemoryDirectly(fields)
  // What this core has come to read beyond the mode and the memory: offered once there is an entry that reads it.
  const routineProfiles = useCore((state) => state.rpc?.features.includes('routine-profiles') ?? false)
  const offers = { unattendedDelegation: routineProfiles && antumiMcp }
  const delegating = delegatesUnattended(fields)
  // How it works, for a developing agent of the user's own: doing the work too, or coordinating only.
  const workModes = coordinatorSupported && develops && !toChannels
  const coordinating = workModes && coordinatesNow(fields)
  // Left out where the agent never had it, so picking it and back again is no change.
  const setCoordinating = (on: boolean) => {
    const { coordinator: _none, ...rest } = fields
    setFields(on || profile?.coordinator !== undefined ? { ...rest, coordinator: on } : rest)
  }
  const inheritCodingRules = fields.inheritCodingRules !== false
  const setInheritCodingRules = (on: boolean) => {
    const { inheritCodingRules: _none, ...rest } = fields
    setFields(!on || profile?.inheritCodingRules !== undefined ? { ...rest, inheritCodingRules: on } : rest)
  }
  const coordinatorHint = coordinating ? [
    t('AgentCoordinator.coordinatesHint'),
    ...(offers.unattendedDelegation && !delegating ? [t('AgentCoordinator.unattendedHint')] : [])
  ].join('') : null
  const widest = unattendedPermission(fields.agent, 'bypass', Object.keys(agentDescriptor(fields.agent).modes))
  const ownBypass = 'bypass' in agentDescriptor(fields.agent).modes
  const modeShown = permissionsSupported && holdsMode && !lockedDown
  const modeSummary = !permissionsSupported || !mode ? null : mode === 'bypass' && !ownBypass ? t('ChatPlan.allowEverything') : modeLabel(fields.agent, mode)
  const memoryWriteShown = permissionsSupported && memoryOn
  const memorySummary = [memoryCount, memoryWriteShown && direct && t('AgentPermissions.memoryDirect')].filter(Boolean).join(' · ')
  const routines = useCore((state) => profile ? state.routines.filter((routine) => routine.target.kind === 'profile' && routine.target.profileId === profile.id).length : 0)
  // The same sections for an agent being made and a saved one, whatever it has on; what each has
  // going on decides only where the page opens.
  const shown = agentPageSections({
    home: homes, work: workSupported, routines: routineProfiles, channels: channelsSupported, memory: memoryOn
  })
  const activity = {
    home: !toChannels && home !== null, work: work !== null && hasWork(work), routines: routines > 0,
    channels: channelsEnabled && (ownedChannels.length > 0 || threads.length > 0)
  }
  const configDetail = lockedDown ? t('ProfileEditor.platformOnly')
    : [t(fields.capability === 'develop' ? 'Squads.developmentTesting' : 'Squads.readOnlyAnalysis'), coordinating && t('AgentCoordinator.coordinates'), modeSummary].filter(Boolean).join(' · ')
  const homeDetail = toChannels ? t('ProfileEditor.platformOnly') : !profile ? t('ProfileEditor.afterSaving') : home ? conversationState(home).label : t('ProfileEditor.homeNone')
  const workDetail = !working ? t('ProfileEditor.afterSaving') : workSummary || t('ProfileEditor.workIdle')
  const routinesDetail = toChannels ? t('ProfileEditor.platformOnly') : !profile ? t('ProfileEditor.afterSaving') : routines > 0 ? t('ProfileEditor.routineCount', { count: routines }) : t('ProfileEditor.none')
  const channelsDetail = !channelsEnabled ? t('ProfileEditor.notEnabled') : !profile ? t('ProfileEditor.afterSaving')
    : [ownedChannels.length > 0 ? t('ProfileEditor.connectionCount', { count: ownedChannels.length }) : t('ProfileEditor.none'), threadsWaiting > 0 && t('ProfileEditor.workWaiting', { count: threadsWaiting })].filter(Boolean).join(' · ')
  const nav: Record<ProfileEditorSection, { title: string; detail: string; icon: typeof PersonIcon }> = {
    config: { title: t('ProfileEditor.config'), detail: configDetail, icon: SlidersIcon },
    home: { title: t('AgentHome.title'), detail: homeDetail, icon: ChatIcon },
    work: { title: t('ProfileEditor.work'), detail: workDetail, icon: BoardIcon },
    routines: { title: t('ProfileEditor.routines'), detail: routinesDetail, icon: ClockIcon },
    channels: { title: t('ProfileEditor.channels'), detail: channelsDetail, icon: GroupChatIcon },
    memory: { title: t('ProfileEditor.memory'), detail: memorySummary, icon: BookmarkIcon }
  }
  const sections = shown.map((id) => ({ id, ...nav[id] }))
  const section = agentPageSection(shown, picked, activity)
  // Opened on what it has going on once that is known, then held there: work arriving while the
  // user fills in its configuration does not take the page away.
  const settled = !working || work !== null
  useEffect(() => { if (picked === null && settled) setSection(section) }, [picked, settled, section])
  // Where an ability that needs it used elsewhere points: the setting that turns it on.
  const showUsage = () => { setSection('config'); requestAnimationFrame(() => usage.current?.scrollIntoView({ block: 'start' })) }
  const usagePointer = (text: string) => <p className="profile-editor-note">{text}<button type="button" className="link-button" onClick={showUsage}>{t('ProfileEditor.toUsage')}</button></p>
  // A field's name with its why behind an info icon, so the form reads as a list of choices.
  const named = (text: string, tip?: string | null) => <span className="profile-editor-label">{text}{tip && <InfoTip text={tip} />}</span>
  const capabilityTip = t(fields.capability !== 'develop' ? (readsByInstruction ? 'AgentTemplates.readOnlyByInstructionHint' : 'AgentTemplates.readOnlyHint')
    : permissionsSupported ? 'AgentPermissions.developHint' : !modeSupported || !fields.delegationMode ? 'AgentTemplates.developHint' : fields.delegationMode === 'bypass' ? 'AgentTemplates.developBypassHint' : 'AgentTemplates.developModeHint')
  const modeTip = !mode ? t(develops ? 'AgentPermissions.modeUnsetHint' : 'AgentPermissions.modeUnsetReadOnly')
    : t(mode !== 'bypass' ? 'AgentPermissions.modeHeldHint' : ownBypass ? 'AgentPermissions.modeBypassHint' : 'AgentPermissions.modeBypassAnsweredHint', { agent: agentLabel(fields.agent), mode: widest ? modeLabel(fields.agent, widest) : '' })
  // Saving to memory is one of the agent's fields, saved with the form, set among its memory's switches.
  // A choice of two, on or off, is a switch, as the memory's other settings are.
  const memoryWrite = memoryWriteShown && <div className="agent-memories-review">
    <div><h4 id={`${formId}-memory-direct`}>{t('AgentPermissions.memoryDirectSwitch')}<InfoTip text={t(direct ? 'AgentPermissions.memoryDirectHint' : 'AgentPermissions.memoryConfirmHint')} /></h4></div>
    <Toggle labelId={`${formId}-memory-direct`} checked={direct} onChange={(on) => setFields(withMemory(fields, on))} />
  </div>
  const discard = async () => {
    if (!draft.dirty || !await askConfirm({ message: t('ProfileEditor.discardQuestion'), confirm: t('ProfileEditor.discard'), danger: true })) return
    draft.reset()
    if (imported && (seed?.model || seed?.effort)) setImportedModelCheck(true)
    setError(null)
    setSaved(false)
  }
  return <div className="squad-page-body profile-editor" onKeyDown={(event) => { if (event.target instanceof HTMLElement && event.target.closest('dialog')) return; if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); if (!busy && (draft.dirty || !profile)) event.currentTarget.querySelector('form')?.requestSubmit() } }}>
    <header className="profile-editor-summary">
      <div className="profile-editor-face">
        <span className="profile-editor-avatar">{profile ? <MascotAvatar id={profile.id} avatar={fields.avatar} /> : <AgentIcon agent={fields.agent} />}</span>
        {rerolls && <button type="button" className="link-button profile-editor-reroll" disabled={busy} title={t('ProfileEditor.rerollAvatarHint')} onClick={() => setFields({ ...fields, avatar: rerolledAvatar(profile.id, fields.avatar) })}>{t('ProfileEditor.rerollAvatar')}</button>}
      </div>
      <div><h3>{fields.name.trim() || t('AgentProfiles.create')}</h3><p>{[agentLabel(fields.agent), fields.model].filter(Boolean).join(' · ')} · {t(toChannels ? 'ProfileEditor.platformOnly' : 'ProfileEditor.localAvailable')}{permissionsSupported && !lockedDown && mode === 'bypass' ? ` · ${t('ChatPlan.allowEverything')}` : ''}{groupName && <> · {t('AgentGroups.inGroup', { name: groupName })}</>}</p></div>
    </header>
    <div className="profile-editor-layout">
      <nav className="profile-editor-nav" aria-label={t('ProfileEditor.navigation')}>
        {sections.map(({ id, title, detail, icon: Icon }) => <button key={id} type="button" aria-current={section === id ? 'page' : undefined} onClick={() => setSection(id)}><Icon /><span><strong>{title}</strong><small>{detail}</small></span></button>)}
      </nav>
      <div className="profile-editor-content" data-tip-area="">

  <form ref={form} id={formId} className="profile-editor-fields" onInvalidCapture={(event) => { event.preventDefault(); setSection('config'); setError(t('ProfileEditor.nameRequired')); const field = event.target; if (field instanceof HTMLElement) requestAnimationFrame(() => field.focus()) }} onSubmit={(event) => { event.preventDefault(); void save() }}>
    <fieldset className="squad-fields" disabled={busy}>
    <div hidden={section !== 'config'} className="profile-editor-basics">
      {template && <p className="agent-template-origin">{t('AgentTemplates.fromTemplate', { name: template.name })}</p>}
      {imported && <div className="agent-template-origin">
        <strong>{imported.sourceName ? t('AgentMarkdown.fromFile', { name: imported.sourceName }) : t('AgentMarkdown.fromMarkdown')}</strong>
        {imported.warnings.length > 0 && <ul>{imported.warnings.map((warning, index) => <li key={index}>{markdownWarningText(warning)}</li>)}</ul>}
      </div>}
      <div ref={usage} className="profile-editor-section-heading"><h3>{t('ProfileEditor.usage')}</h3></div>
      {channelsSupported && <div className="profile-editor-audience" role="group" aria-label={t('AgentProfiles.audience')}>
        {([['user', PersonIcon, 'AgentProfiles.audienceUser', 'AgentProfiles.audienceUserHint', null], ['channels', GroupChatIcon, 'AgentProfiles.audienceChannels', 'AgentProfiles.audienceChannelsHint', 'AgentProfiles.audienceChannelsDetail']] as const).map(([value, Icon, title, hint, detail]) =>
          <button key={value} type="button" role="checkbox" aria-checked={value === 'user' ? !toChannels : channelsEnabled} className="profile-editor-entry" disabled={(audience === value) || (onPlatform && value === 'channels' && channelsEnabled)}
            title={onPlatform && value === 'channels' ? t('AgentProfiles.audienceLocked') : undefined} data-tooltip={detail ? t(channelOpen ? 'AgentProfiles.audienceChannelsOpenDetail' : detail) : t(hint)}
            onClick={() => setFields({ ...fields, audience: audience === 'both' ? (value === 'user' ? 'channels' : 'user') : 'both' })}>
            <span className="profile-editor-entry-icon"><Icon /></span>
            <span className="profile-editor-entry-text"><strong>{t(title)}</strong></span>
            <span className="profile-editor-entry-check" aria-hidden="true"><CheckIcon /></span>
          </button>)}
      </div>}
      <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><PersonIcon /></span><div><h3>{t('AgentProfiles.sectionIdentity')}</h3></div></header>
      <div className="squad-field"><label htmlFor={`${formId}-name`}>{t('AgentProfiles.name')}</label><input id={`${formId}-name`} className="input" required autoFocus={!profile} maxLength={60} value={fields.name} onChange={(event) => setFields({ ...fields, name: event.target.value })} /></div>
      <div className="squad-field"><label htmlFor={`${formId}-description`}>{t('AgentProfiles.expertise')}</label><textarea id={`${formId}-description`} className="input" rows={2} maxLength={2000} value={fields.description ?? ''} onChange={(event) => setFields({ ...fields, description: event.target.value })} /></div>
      <div className="squad-field"><label htmlFor={`${formId}-instructions`}>{t('AgentProfiles.instructions')}</label><textarea id={`${formId}-instructions`} className="input" rows={6} maxLength={20000} value={fields.instructions ?? ''} onChange={(event) => setFields({ ...fields, instructions: event.target.value })} /></div>
      </section>
      <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><SlidersIcon /></span><div><h3>{t('AgentProfiles.sectionRuntime')}{lockedDown && <InfoTip text={t('AgentProfiles.channelsRunHint')} />}</h3></div></header>
      <div className="agent-profile-options"><div className="squad-field">{named(t('AgentProfiles.engine'), agentDescriptor(fields.agent).capabilities.keepsOwnMemory ? t('AgentProfiles.engineOwnMemory', { agent: agentLabel(fields.agent) }) : null)}<ChatPicker label={t('AgentProfiles.engine')} value={fields.agent} placeholder="" size="field" placement="below" options={channelAgentChoices(fields, agents, opens).map(({ agent, blocker: unfit }) => ({ value: agent, label: agentLabel(agent), icon: <AgentIcon agent={agent} />, ...(channelsEnabled && unfit ? { disabled: agent !== fields.agent, description: t(ownedChannels.length > 0 ? 'ProfileEditor.agentUnfitForConnections' : 'labels.agentNoLockdown') } : {}) }))} onChange={(value) => { const agent = agents.find((item) => item === value); if (agent) { setImportedModelCheck(false); setFields({ ...fields, agent, model: null, effort: null, modelProvider: null, ...(permissionsSupported ? {} : { delegationMode: fields.delegationMode && delegationModes(agent).includes(fields.delegationMode) ? fields.delegationMode : null }) }); setModelPending(Boolean(template)) } }} /></div>
        {hasProviders && <div className="squad-field">{t('ProviderPicker.provider')}<ProviderPicker agent={fields.agent} value={fields.modelProvider ?? null} size="field" placement="below" onChange={(modelProvider) => { setImportedModelCheck(false); setFields({ ...fields, modelProvider, model: null, effort: null }); setModelPending(Boolean(template)) }} /></div>}
        <div className="squad-field">{named(t('AgentModelPicker.model'), template ? t('AgentTemplates.modelHint') : null)}<AgentModelPicker catalog={catalog} choice={{ model: fields.model ?? undefined, effort: fields.effort ?? undefined }} defaultSelection={agentDefaultModelChoice(fields.agent, fields.modelProvider, agentDefaultModels, catalog)} size="field" disabled={busy || readOnlyUnsupported} onRefresh={busy || readOnlyUnsupported ? undefined : refresh} refreshing={refreshing} refreshFailed={refreshFailed} onChange={(choice) => { setImportedModelCheck(false); setModelPending(false); setFields({ ...fields, model: choice.model ?? null, effort: choice.effort ?? null }) }} /></div>
        {!lockedDown && <div className="squad-field">{named(t('Squads.capability_1905'), readOnlyUnsupported ? null : capabilityTip)}<ChatPicker label={t('Squads.capability_1905')} value={fields.capability ?? 'readOnly'} placeholder="" size="field" placement="below" options={[{ value: 'readOnly', label: t('Squads.readOnlyAnalysis') }, { value: 'develop', label: t('Squads.developmentTesting') }]} onChange={(value) => setFields(value === 'develop' ? { ...fields, capability: 'develop' } : permissionsSupported ? { ...withMode(fields, null), capability: 'readOnly' } : { ...fields, capability: 'readOnly', delegationMode: null })} /></div>}
        {modeSupported && !permissionsSupported && !lockedDown && fields.capability === 'develop' && <div className="squad-field">{t('AgentProfiles.delegationMode')}<ChatPicker label={t('AgentProfiles.delegationMode')} value={fields.delegationMode ?? CALLER_MODE} placeholder="" size="field" placement="below"
          options={[{ value: CALLER_MODE, label: t('AgentProfiles.delegationModeCaller') }, ...modeOptions(fields.agent, delegationModes(fields.agent))]}
          onChange={(value) => setFields({ ...fields, delegationMode: delegationModes(fields.agent).find((mode) => mode === value) ?? null })} /></div>}
        {modeShown && <div className="squad-field">{named(t('ChatHandoff.permissionMode'), modeTip)}<ChatPicker label={t('ChatHandoff.permissionMode')} value={mode ?? CALLER_MODE} placeholder="" size="field" placement="below"
          options={[{ value: CALLER_MODE, label: t('AgentPermissions.modeUnset'), description: t(develops ? 'AgentPermissions.modeUnsetHint' : 'AgentPermissions.modeUnsetReadOnly') }, ...modeOptions(fields.agent, heldModes(fields.agent)),
            ...(ownBypass ? modeOptions(fields.agent, ['bypass']) : widest ? [{ value: 'bypass', label: t('ChatPlan.allowEverything'), description: t('AgentPermissions.bypassAnswered', { mode: modeLabel(fields.agent, widest) }) }] : [])]}
          onChange={(value) => setFields(withMode(fields, [...heldModes(fields.agent), 'bypass' as const].find((each) => each === value) ?? null))} /></div>}
        {workModes && <div className="squad-field">{named(t('AgentCoordinator.workMode'), coordinatorHint ?? t('AgentCoordinator.coordinatesHint'))}<ChatPicker label={t('AgentCoordinator.workMode')} value={coordinating ? COORDINATES : HANDS} placeholder="" size="field" placement="below"
          options={[{ value: HANDS, label: t('AgentCoordinator.hands') }, { value: COORDINATES, label: t('AgentCoordinator.coordinates') }]}
          onChange={(value) => setCoordinating(value === COORDINATES)} /></div>}
      </div>
      {blocker && <p className="modal-error" role="alert">{channelBlockerText(blocker, channelOpen)}</p>}
      {!lockedDown && readOnlyUnsupported && <p className="modal-error" role="alert">{t('AgentTemplates.readOnlyUnsupported')}</p>}
      </section>
      {lockedDown && <p className="profile-editor-note">{t('ProfileEditor.channelToolsNotice')}</p>}
      {(!lockedDown || targetGroups.some((group) => group.missing.length > 0)) && <section className="profile-editor-section"><header className="agent-card-head"><span className="agent-card-icon"><PlugIcon /></span><div><h3>{t('AgentProfiles.sectionTools')}<InfoTip text={t('AgentTemplates.toolsHint')} /></h3></div></header>
      {permissionsSupported && offers.unattendedDelegation && !lockedDown && <>
        <div className="profile-editor-switch">
          <span id={`${formId}-unattended`}>{t('AgentPermissions.unattendedDelegation')}</span><InfoTip text={t(delegating ? 'AgentPermissions.unattendedDelegationOnHint' : 'AgentPermissions.unattendedDelegationOffHint')} />
          <Toggle labelId={`${formId}-unattended`} checked={delegating} onChange={(on) => setFields(withUnattendedDelegation(fields, on))} />
        </div>
      </>}
      {codingRulesEnabled && !lockedDown && (
        <div className="profile-editor-switch">
          <span id={`${formId}-coding-rules`}>{t('CodingRules.profileInherit')}</span>
          <InfoTip text={t(inheritCodingRules ? 'CodingRules.profileInheritOnHint' : 'CodingRules.profileInheritOffHint')} />
          <Toggle labelId={`${formId}-coding-rules`} checked={inheritCodingRules} onChange={setInheritCodingRules} />
        </div>
      )}
      <div className="profile-editor-resources">
        {targetGroups.filter((group) => !lockedDown || group.missing.length > 0).map(({ field, label, empty, records, available, selected, missing }) =>
          <details key={field} className="profile-editor-resource" open={missing.length > 0 || undefined}>
            <summary>{label}<span>{selected.length}</span></summary>
            <div className="profile-editor-resource-body">
              {missing.map((id) => <label key={id} className="agent-profile-check"><input type="checkbox" checked onChange={() => setFields({ ...fields, [field]: selected.filter((each) => each !== id) })} />{t('ProfileEditor.unavailableTarget', { name: records[id]?.name ?? id })}</label>)}
              {!lockedDown && available.length === 0 && <p className="muted">{empty}</p>}
              {!lockedDown && targetSections(field, available).map((section) => <Fragment key={section.id}>
                {section.label && <p className="profile-editor-group-heading">{section.label}</p>}
                {section.items.map((item) => <label key={item.id} className="agent-profile-check"><input type="checkbox" checked={selected.includes(item.id)} onChange={(event) => setFields({ ...fields, [field]: event.target.checked ? [...selected, item.id] : selected.filter((id) => id !== item.id) })} />{item.name}</label>)}
              </Fragment>)}
            </div>
          </details>
        )}
        {!lockedDown && <>
        {/* A selection kept for an agent that cannot take skills would read as working: it is kept, not shown. */}
        {agentDescriptor(fields.agent).capabilities.skills
          ? <details className="profile-editor-resource" open={skillsMissing || undefined}><summary>{t('AgentProfiles.skills')}<span>{fields.skills == null ? t('ProfileEditor.inherited') : fields.skills.length}</span></summary><div className="profile-editor-resource-body">
            <label className="agent-profile-check"><input type="checkbox" checked={fields.skills == null} onChange={(event) => setFields({ ...fields, skills: event.target.checked ? null : [] })} />{t('AgentProfiles.inherit')}</label>
            {fields.skills != null && <GroupedChecklist groups={skillGroups(repos)} selected={fields.skills.map(skillId)} searchLabel={t('AgentProfiles.searchSkills')} onChange={(ids) => setFields({ ...fields, skills: skillRefs(ids, repos, fields.skills ?? []) })} />}
          </div></details>
          : <details className="profile-editor-resource"><summary>{t('AgentProfiles.skills')}<span>{t('AgentProfiles.skillsUnsupportedShort')}</span></summary><div className="profile-editor-resource-body">
            <p className="muted">{t('AgentProfiles.skillsUnsupported', { agent: agentLabel(fields.agent) })}</p>
          </div></details>}
        {antumiMcp && <details className="profile-editor-resource"><summary>MCP<span>{fields.mcpServers == null ? t('ProfileEditor.inherited') : fields.mcpServers.length}</span></summary><div className="profile-editor-resource-body">
          <label className="agent-profile-check"><input type="checkbox" checked={fields.mcpServers == null} onChange={(event) => setFields({ ...fields, mcpServers: event.target.checked ? null : [] })} />{t('AgentProfiles.inherit')}</label>
          {fields.mcpServers != null && <GroupedChecklist groups={[{ id: 'mcp', label: '', items: servers.map((server) => ({ id: server.name, label: server.name })) }]} selected={fields.mcpServers} searchLabel={t('AgentProfiles.searchMcp')} onChange={(mcpServers) => setFields({ ...fields, mcpServers })} />}
        </div></details>}
        </>}
      </div>
      </section>}
    </div>
    {homes && <div hidden={section !== 'home'}>
      <section className="profile-editor-section">
        <div className="profile-editor-section-heading"><h3>{t('AgentHome.title')}<InfoTip text={`${t('AgentHome.hint')}${t('AgentHome.followsHint')}`} /></h3></div>
        {toChannels ? usagePointer(t('AgentHome.forChannels')) : <>
          {profile && <AgentHomeStatus profile={profile} />}
          {!profile ? <div className="agent-home-actions">
            <p className="muted" role="status">{t('ProfileEditor.afterSaving')}</p>
            <button type="button" className="button" disabled>{t('AgentHome.open')}</button>
          </div> : profile.archivedAt === null && <div className="agent-home-actions">
            <p className="muted" role="status">{home ? null : t('AgentHome.none')}</p>
            {home && <button type="button" className="button" onClick={() => void resetAgentHome(profile.id)}>{t('AgentHome.reset')}</button>}
            <button type="button" className="button" onClick={() => void openAgentHome(profile.id)}>{t('AgentHome.open')}</button>
          </div>}
          {profile && <AgentWechatAccess profile={profile} />}
          <div className="squad-field">{named(t('AgentHome.projects'), t('AgentHome.projectsHint'))}<ProjectPicker projects={(fields.projectPaths ?? []).map((path) => ({ path, worktreePath: null }))} onChange={setProjects} locked={busy} /></div>
        </>}
      </section>
    </div>}
    </fieldset>
  </form>
  {workSupported && <div hidden={section !== 'work'}>{working ? <AgentWork work={work} />
    : <section className="profile-editor-section"><div className="profile-editor-section-heading"><h3>{t('ProfileEditor.work')}</h3></div><p className="profile-editor-note">{t('ProfileEditor.afterSaving')}</p></section>}</div>}
  {routineProfiles && <div hidden={section !== 'routines'}>
    <section className="agent-work">
      <div className="profile-editor-section-heading"><h3>{t('ProfileEditor.routines')}<InfoTip text={t('AgentRoutines.hint')} /></h3></div>
      {toChannels ? usagePointer(t('ProfileEditor.routinesForChannels')) : <>
        {patrols && <AgentPatrol profile={profile} />}
        {profile ? <AgentRoutines profile={profile} work={work} /> : !patrols && <p className="profile-editor-note">{t('ProfileEditor.afterSaving')}</p>}
      </>}
    </section>
  </div>}
  {channelsSupported && <div hidden={section !== 'channels'} className="profile-editor-connections">
    {!channelsEnabled ? <section className="profile-editor-section">
      <div className="profile-editor-section-heading"><h3>{t('ProfileEditor.channels')}</h3></div>
      {usagePointer(t('ProfileEditor.platformOffHint'))}
    </section> : <>
      {profile && (draft.dirty || !allowsChannels(profile)) && <p className="profile-editor-note">{t('ProfileEditor.saveBeforeConnect')}</p>}
      <fieldset className="profile-editor-connection" disabled={draft.dirty || busy} aria-label={t('ProfileEditor.channels')}><AgentChannels profileId={profile && allowsChannels(profile) ? profile.id : null} agent={profile?.agent ?? fields.agent} hasProvider={Boolean(profile ? profile.modelProvider : fields.modelProvider)}
        capability={profile?.capability ?? fields.capability} blocker={channelBlocker(profile ?? fields, opens)} how={openChannelRunText(profile ?? fields)} /></fieldset>
      <AgentChannelThreads work={work} />
    </>}
  </div>}
  {memoryOn && <div hidden={section !== 'memory'}>{remembering ? <AgentMemories profile={remembering} settings={memoryWrite} />
    : <section className="profile-editor-section"><div className="profile-editor-section-heading"><h3>{t('ProfileEditor.memory')}<InfoTip text={t('AgentMemories.hint')} /></h3></div>{memoryWrite}<p className="profile-editor-note">{t('ProfileEditor.afterSaving')}</p></section>}</div>}
      </div>
    </div>
    <footer className="profile-editor-save">
      <div role="status">{problem ? <p className="modal-error" role="alert">{problem}<SupportActions error={problem} /></p> : <><strong>{draft.dirty ? t('ProfileEditor.unsaved') : saved ? t('ProfileEditor.saved') : t(profile ? 'ProfileEditor.savedConfiguration' : 'ProfileEditor.newDraft')}</strong>{(draft.dirty || section !== 'work') && <p>{draft.dirty ? t(copyFrom || imported ? 'ProfileEditor.unsavedNewDiscarded' : draft.persisted ? 'ProfileEditor.draftRetained' : 'ProfileEditor.draftMemory') : t(section === 'memory' && profile ? 'ProfileEditor.memorySaveHint' : section === 'home' ? 'ProfileEditor.homeSaveHint' : section === 'routines' ? 'ProfileEditor.routinesSaveHint' : section === 'channels' ? 'ProfileEditor.channelsSaveHint' : 'ProfileEditor.saveHint')}</p>}</>}</div>
      <button type="button" className="button ghost" disabled={busy || (!fields.name.trim() && !(fields.instructions ?? '').trim())} onClick={() => downloadAgentProfileMarkdown(fields)}><DownloadIcon />{t('AgentMarkdown.exportShort')}</button>
      {copyFrom && <button type="button" className="button ghost" disabled={busy} onClick={onCancelCopy}>{t('ChatCommandSettings.cancel')}</button>}
      {!copyFrom && draft.dirty && <button type="button" className="button ghost" disabled={busy} onClick={() => void discard()}>{t('ProfileEditor.discard')}</button>}
      <button type="submit" form={formId} className="button primary" disabled={busy || modelPending || importedModelCheck || readOnlyUnsupported || platformUnsupported || (!draft.dirty && Boolean(profile))}>{t(busy ? 'ProfileEditor.saving' : 'FileEditor.save')}</button>
    </footer>
  </div>
}
