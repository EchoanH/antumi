import { useEffect, useMemo, useState } from 'react'
import { Alert, Pressable, StyleSheet, Text, TextInput, View } from 'react-native'
import { Archive, ArrowDownWideNarrow, Bot, ChevronDown, Clock, Trash2, ListTodo, MessageSquare, Plus, Search, Settings, X } from 'lucide-react-native'
import { conversationAsking, conversationCrashed, conversationWaiting, conversationWorking, projectColor, type Conversation } from '@antumi/protocol'
import { canArchiveConversation, canManageConversation } from '../conversation-actions'
import { isListedMobileConversation } from '../listed-conversations'
import { ConversationSwipe } from '../components/conversation-swipe'
import { ProjectConversations } from '../components/conversation-projects'
import { conversationListProject, conversationsByProject } from '../conversation-projects'
import { DEFAULT_CONVERSATION_LIST } from '../storage'
import { ChoiceList, Sheet } from '../components/sheet'
import { QuotaStrip } from '../components/quota'
import { UpdateBanner } from '../components/update-banner'
import { AgentAvatar, Button, EmptyState, FloatingButton, IconButton, ListGroup, ListRow, SectionLabel, Screen, StatusPill, confirmTap, tap } from '../components/ui'
import { ago, locale, strings, t } from '../i18n'
import { folderName, isCommandRequest, relativePath, where } from '../labels'
import { pop, push } from '../navigation'
import { agentsSupported, archiveConversation, deleteConversation, canOperate, computerOf, refresh, respond, searchConversations, setConversationList, useSession } from '../session'
import { mono, radius, space, type, useTheme } from '../theme'
import { groupedUnderRoutine, runStatusLabel } from '../routines'

// Recent conversations shown at a time; scrolling to the bottom shows as many more.
const RECENT = 50

// A conversation waiting on the user, as a card: what it asks, and for a plain approval the
// answer right here.
function WaitingCard({ conversation, snippet, onActions }: { conversation: Conversation; snippet?: string; onActions?: () => void }) {
  const theme = useTheme()
  const [busy, setBusy] = useState<'allow' | 'deny' | null>(null)
  const request = conversation.chat?.request ?? null
  const quick = canOperate() && request?.kind === 'approval' && request.decisions.includes('allow') && request.tool !== null && !/ExitPlanMode|plan/i.test(request.tool)
  const answer = async (decision: 'allow' | 'deny') => {
    if (!request) return
    confirmTap()
    setBusy(decision)
    await respond(conversation.id, request.requestId, decision)
    setBusy(null)
  }
  const project = conversation.projectPaths[0]
  const caller = useSession((s) => conversation.parentConversationId ? s.conversations[conversation.parentConversationId] : undefined)
  const context = caller ? t('delegatedBy', { name: caller.title || where(caller) }) : project ? folderName(project) : where(conversation)
  return (
    <Pressable onLongPress={onActions} onPress={() => { tap(); push({ name: 'chat', id: conversation.id }) }} style={({ pressed }) => [styles.waiting, { backgroundColor: theme.surface, borderColor: theme.border, opacity: pressed ? 0.85 : 1 }]}>
      <View style={styles.waitingHead}>
        <AgentAvatar agent={conversation.agent} size={34} status="waiting" />
        <View style={styles.flex}>
          <Text style={[type.rowTitle, { color: theme.text }]} numberOfLines={1}>{conversation.title || t('untitled')}</Text>
          <Text style={[type.caption, { color: theme.textMuted }]} numberOfLines={1}>{context} · {ago(conversation.updatedAt)}</Text>
        </View>
      </View>
      {snippet ? <Text style={[type.secondary, { color: theme.textMuted }]} numberOfLines={2}>{snippet}</Text> : null}
      <View style={[styles.ask, { backgroundColor: theme.waitingSoft }]}>
        <Text style={[type.caption, styles.askLabel, { color: theme.waiting }]}>{request?.kind === 'question' ? t('asksYou') : t('needsApproval')}</Text>
        <Text style={[type.secondary, { color: theme.text }, isCommandRequest(request?.tool) && styles.command]} numberOfLines={3}>{request ? relativePath(request.title, conversation.projectPaths) : t('waitingShort')}</Text>
      </View>
      {quick ? (
        <View style={styles.quick}>
          <Button label={t('deny')} busy={busy === 'deny'} onPress={() => void answer('deny')} style={styles.flex} />
          <Button label={t('allow')} kind="primary" busy={busy === 'allow'} onPress={() => void answer('allow')} style={styles.flex} />
        </View>
      ) : null}
    </Pressable>
  )
}

export function ConversationsScreen() {
  const theme = useTheme()
  const conversations = useSession((s) => s.conversations)
  const tasks = useSession((s) => s.tasks)
  const projectColors = useSession((s) => s.projectColors)
  const computer = useSession(computerOf)
  const routines = useSession((s) => s.routines)
  const status = useSession((s) => s.status)
  const welcome = useSession((s) => s.welcome)
  const access = welcome?.access
  const online = status === 'online'
  const supported = useSession((s) => s.welcome?.features.includes('mobile-conversation-actions') ?? false)
  const agents = useSession(agentsSupported)
  const list = useSession((s) => s.current ? s.settings.conversationLists?.[s.current] ?? DEFAULT_CONVERSATION_LIST : DEFAULT_CONVERSATION_LIST)
  const [query, setQuery] = useState('')
  const [searchFocused, setSearchFocused] = useState(false)
  const needle = query.trim()
  const searching = needle !== ''
  const request = useMemo(() => needle && online && welcome ? { query: needle } : null, [needle, online, welcome])
  const [result, setResult] = useState<{ request: NonNullable<typeof request>; snippets: Map<string, string>; failed: boolean } | null>(null)
  useEffect(() => {
    if (!request) return
    let current = true
    const timer = setTimeout(() => {
      void searchConversations(request.query).then((hits) => {
        if (current) setResult({ request, snippets: new Map(hits?.map((hit) => [hit.conversationId, hit.snippet])), failed: hits === null })
      })
    }, 200)
    return () => { current = false; clearTimeout(timer) }
  }, [request])
  const search = result?.request === request ? result : null
  const snippets = search?.snippets
  const [sorting, setSorting] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const selected = selectedId ? conversations[selectedId] : undefined
  const manageable = online && access === 'operate' && supported
  const actionsFor = (conversation: Conversation) => manageable && canManageConversation(conversation)
    ? () => { tap(); setSelectedId(conversation.id) } : undefined
  const archive = async () => {
    if (!selected || busy || !canArchiveConversation(selected)) return
    setBusy(true)
    const archived = await archiveConversation(selected.id)
    setBusy(false)
    if (archived) setSelectedId(null)
  }
  const remove = () => {
    if (!selected || busy) return
    const id = selected.id
    const computerKey = computer?.key
    setSelectedId(null)
    Alert.alert(t('deleteConversation'), t('deleteConversationConfirm', { title: selected.title || t('untitled') }), [
      { text: t('close'), style: 'cancel' },
      { text: t('deleteConversation'), style: 'destructive', onPress: () => {
        if (useSession.getState().current === computerKey) void deleteConversation(id)
      } }
    ])
  }
  const [recentShown, setRecentShown] = useState(RECENT)
  // Managed members (delegated, squad, group chat) are listed only while they wait on the user.
  const visible = useMemo(() => Object.values(conversations).filter((conversation) =>
    isListedMobileConversation(conversation, conversation.taskId ? tasks[conversation.taskId]?.status : undefined)), [conversations, tasks])
  const routineIds = useMemo(() => new Set(routines?.map((routine) => routine.id)), [routines])
  const matching = useMemo(() => {
    if (!needle) return visible.filter((conversation) => !groupedUnderRoutine(conversation, routineIds))
    const text = needle.toLocaleLowerCase()
    return visible.filter((conversation) => [conversation.title, ...conversation.projectPaths.map(folderName), folderName(conversationListProject(conversation, tasks) ?? '')]
      .some((value) => value.toLocaleLowerCase().includes(text)) || snippets?.has(conversation.id))
  }, [visible, needle, snippets, routineIds, tasks])
  const shownRoutines = routines?.filter((routine) => !searching || routine.title.toLocaleLowerCase().includes(needle.toLocaleLowerCase())) ?? []
  const projects = useMemo(() => conversationsByProject(matching, list.sort, locale, tasks), [matching, list.sort, tasks])
  const groups = useMemo(() => {
    const shown = [...matching].sort((a, b) => b.updatedAt - a.updatedAt)
    const waiting = shown.filter((conversation) => conversationWaiting(conversation) || conversationAsking(conversation))
    const running = shown.filter((conversation) => conversationWorking(conversation) && !waiting.includes(conversation))
    const recent = shown.filter((conversation) => !waiting.includes(conversation) && !running.includes(conversation))
    return { waiting, running, recent }
  }, [matching])
  const more = groups.recent.length > recentShown
  const open = (conversation: Conversation) => push({ name: 'chat', id: conversation.id })
  const pill = online ? <StatusPill label={t('online')} tone="success" /> : status === 'connecting' ? <StatusPill label={t('connecting')} tone="running" /> : <StatusPill label={t('offline')} tone="neutral" />
  return (
    <Screen
      large
      title={computer?.name ?? t('appName')}
      subtitle={<View style={styles.pill}>{pill}<QuotaStrip /></View>}
      onBack={() => pop()}
      onRefresh={online ? refresh : undefined}
      onEndReached={list.view === 'status' && more ? () => setRecentShown((count) => count + RECENT) : undefined}
      actions={<>
        {agents ? <IconButton icon={Bot} label={t('agents')} onPress={() => push({ name: 'agents' })} /> : null}
        <IconButton icon={ListTodo} label={t('tasks')} onPress={() => push({ name: 'tasks' })} />
        <IconButton icon={Settings} label={t('settings')} onPress={() => push({ name: 'settings' })} />
      </>}
      floating={online && access === 'operate' ? <FloatingButton icon={Plus} label={t('newConversation')} onPress={() => push({ name: 'new' })} /> : undefined}
    >
      {manageable && selected && canManageConversation(selected) ? (
        <Sheet title={selected.title || t('untitled')} onClose={() => { if (!busy) setSelectedId(null) }}>
          <Button icon={Archive} label={t('archiveConversation')} disabled={!canArchiveConversation(selected)} busy={busy} onPress={() => void archive()} />
          {!canArchiveConversation(selected) ? <Text style={[type.caption, { color: theme.textMuted }]}>{t('archiveWhenIdle')}</Text> : null}
          <Button icon={Trash2} label={t('deleteConversation')} kind="danger" disabled={busy} onPress={remove} />
        </Sheet>
      ) : null}
      <UpdateBanner />
      <View style={[styles.search, { backgroundColor: theme.surface, borderColor: searchFocused ? theme.accent : theme.borderStrong }]}>
        <Search size={18} color={theme.text3} />
        <TextInput accessibilityLabel={t('searchConversations')} placeholder={t('searchConversationsPlaceholder')}
          placeholderTextColor={theme.text3} selectionColor={theme.accent} maxLength={200}
          value={query} onChangeText={setQuery} onFocus={() => setSearchFocused(true)} onBlur={() => setSearchFocused(false)}
          autoCapitalize="none" autoCorrect={false} returnKeyType="search" style={[type.body, styles.searchInput, { color: theme.text }]} />
        {query ? <Pressable accessibilityRole="button" accessibilityLabel={t('clearSearch')} hitSlop={8} onPress={() => setQuery('')} style={styles.clearSearch}>
          <X size={18} color={theme.textMuted} />
        </Pressable> : null}
      </View>
      {searching && (!online || !search || search.failed) ? <Text accessibilityLiveRegion="polite" style={[type.caption, { color: search?.failed ? theme.danger : theme.textMuted }]}>
        {t(!online ? 'searchOffline' : search?.failed ? 'searchConversationsFailed' : 'searchingConversations')}
      </Text> : null}
      <View style={styles.viewBar}>
        <View accessibilityRole="tablist" style={styles.viewTabs}>
          {(['status', 'project'] as const).map((view) => <Pressable key={view} accessibilityRole="tab" accessibilityState={{ selected: list.view === view }}
            onPress={() => { tap(); void setConversationList({ view }) }}
            style={[styles.viewTab, { borderBottomColor: list.view === view ? theme.accent : 'transparent' }]}>
            <Text style={[type.secondary, { color: list.view === view ? theme.text : theme.textMuted, fontWeight: list.view === view ? '600' : '400' }]}>{t(view === 'project' ? 'conversationsByProject' : 'conversationsByStatus')}</Text>
          </Pressable>)}
        </View>
        {list.view === 'project' ? <Pressable accessibilityRole="button" accessibilityLabel={t('sortConversations')}
          onPress={() => { tap(); setSorting(true) }} style={styles.sortButton}>
          <ArrowDownWideNarrow size={15} color={theme.textMuted} />
          <Text style={[type.caption, { color: theme.textMuted }]}>{strings.conversationSort[list.sort]}</Text>
          <ChevronDown size={13} color={theme.textMuted} />
        </Pressable> : null}
      </View>
      {sorting ? <Sheet title={t('sortConversations')} onClose={() => setSorting(false)}>
        <ChoiceList choices={(['recent', 'created', 'title'] as const).map((value) => ({ value, label: strings.conversationSort[value] }))}
          current={list.sort} onPick={(picked) => {
            const sort = (['recent', 'created', 'title'] as const).find((value) => value === picked)
            if (sort) void setConversationList({ sort })
            setSorting(false)
          }} />
      </Sheet> : null}
      {shownRoutines.length > 0 ? <ListGroup title={t('routines')}>
        {shownRoutines.map((routine) => <ListRow key={routine.id} leading={<Clock size={20} color={theme.textMuted} />}
          title={routine.title}
          subtitle={routine.lastRun ? runStatusLabel(routine.lastRun) : t(routine.conversationMode === 'reuse' ? 'routineReuseConversation' : 'routineNewConversation')}
          trailing={routine.lastRun ? <Text style={[type.caption, { color: theme.text3 }]}>{ago(routine.lastRun.dueAt ?? routine.lastRun.createdAt)}</Text> : undefined}
          onPress={() => push({ name: 'routine', id: routine.id })} />)}
      </ListGroup> : null}
      {list.view === 'project' ? <View>
        {projects.map((group) => <ProjectConversations key={group.key} group={group} sort={list.sort}
          color={group.path ? projectColor(group.path, projectColors) : undefined}
          duplicateName={Boolean(group.path) && projects.some((other) => other.key !== group.key && other.path && other.name === group.name)}
          folded={!searching && list.folded.includes(group.key)} searching={searching} snippets={snippets}
          onFold={() => void setConversationList({ folded: list.folded.includes(group.key) ? list.folded.filter((key) => key !== group.key) : [...list.folded, group.key] })}
          onOpen={open} actionsFor={actionsFor} />)}
      </View> : <>
        {groups.waiting.length > 0 ? (
          <View style={styles.section}>
            <SectionLabel title={t('waiting')} count={groups.waiting.length} />
            {groups.waiting.map((conversation) => (
              <ConversationSwipe key={conversation.id} onActions={actionsFor(conversation)}>
                <WaitingCard conversation={conversation} snippet={snippets?.get(conversation.id)} onActions={actionsFor(conversation)} />
              </ConversationSwipe>
            ))}
          </View>
        ) : null}
        {groups.running.length > 0 ? (
          <ListGroup title={t('running')}>
            {groups.running.map((conversation) => (
              <ConversationSwipe key={conversation.id} onActions={actionsFor(conversation)}>
                <ListRow onLongPress={actionsFor(conversation)} leading={<AgentAvatar agent={conversation.agent} status="running" />} title={conversation.title || t('untitled')}
                  subtitle={snippets?.get(conversation.id) ?? conversation.chat?.doing?.title ?? where(conversation)} subtitleLines={snippets?.has(conversation.id) ? 2 : 1}
                  subtitleTone={snippets?.has(conversation.id) ? 'muted' : 'running'} chevron={false} onPress={() => open(conversation)} />
              </ConversationSwipe>
            ))}
          </ListGroup>
        ) : null}
        {groups.recent.length > 0 ? (
          <ListGroup title={t('recent')}>
            {groups.recent.slice(0, recentShown).map((conversation) => (
              <ConversationSwipe key={conversation.id} onActions={actionsFor(conversation)}>
                <ListRow onLongPress={actionsFor(conversation)} leading={<AgentAvatar agent={conversation.agent} status={conversationCrashed(conversation) ? 'failed' : null} />} title={conversation.title || t('untitled')}
                  subtitle={snippets?.get(conversation.id) ?? where(conversation)} subtitleLines={snippets?.has(conversation.id) ? 2 : 1} chevron={false} onPress={() => open(conversation)}
                  trailing={<Text style={[type.caption, { color: theme.text3 }]}>{ago(conversation.updatedAt)}</Text>} />
              </ConversationSwipe>
            ))}
          </ListGroup>
        ) : null}
      </>}
      {matching.length === 0 && shownRoutines.length === 0 && online && (!searching || (search && !search.failed)) ? (
        <EmptyState icon={searching ? Search : MessageSquare} title={t(searching ? 'noSearchMatches' : 'noConversations')}
          body={!searching && access === 'operate' ? t('noConversationsHint') : undefined} />
      ) : null}
    </Screen>
  )
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  search: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingHorizontal: space.md, borderWidth: 1, borderRadius: radius.md },
  searchInput: { flex: 1, minWidth: 0, minHeight: 44, paddingVertical: space.sm },
  clearSearch: { padding: space.sm },
  viewBar: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
  viewTabs: { flexDirection: 'row', gap: space.lg },
  viewTab: { paddingVertical: space.sm, borderBottomWidth: 2 },
  sortButton: { flexDirection: 'row', alignItems: 'center', gap: space.xs, paddingVertical: space.sm },
  pill: { paddingTop: space.xs },
  section: { gap: space.sm },
  waiting: { borderRadius: radius.lg, borderWidth: StyleSheet.hairlineWidth, padding: space.lg, gap: space.md },
  waitingHead: { flexDirection: 'row', alignItems: 'center', gap: space.md },
  ask: { borderRadius: radius.md, padding: space.md, gap: 2 },
  askLabel: { fontWeight: '700' },
  quick: { flexDirection: 'row', gap: space.sm },
  command: { fontFamily: mono, fontSize: 13 }
})
