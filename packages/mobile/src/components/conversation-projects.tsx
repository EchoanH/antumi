import { useState } from 'react'
import { Pressable, StyleSheet, Text, View } from 'react-native'
import { ChevronDown, ChevronRight, Folder, Pin } from 'lucide-react-native'
import { conversationAsking, conversationCrashed, conversationWaiting, conversationWorking, type Conversation, type ConversationSort, type ProjectColor } from '@antumi/protocol'
import type { ConversationProject } from '../conversation-projects'
import { ago, t } from '../i18n'
import { where } from '../labels'
import { space, type, useTheme } from '../theme'
import { ConversationSwipe } from './conversation-swipe'
import { AgentAvatar, ListRow, tap } from './ui'

const PAGE_SIZE = 50

type Props = {
  group: ConversationProject
  color?: ProjectColor
  duplicateName: boolean
  folded: boolean
  searching?: boolean
  snippets?: ReadonlyMap<string, string>
  sort: ConversationSort
  onFold: () => void
  onOpen: (conversation: Conversation) => void
  actionsFor: (conversation: Conversation) => (() => void) | undefined
}

export function ProjectConversations({ group, color, duplicateName, folded, searching = false, snippets, sort, onFold, onOpen, actionsFor }: Props) {
  const theme = useTheme()
  const [shown, setShown] = useState(PAGE_SIZE)
  const name = group.key === 'pinned' ? t('pinnedConversations') : group.path ? group.name : t('noProject')
  const awaiting = group.conversations.filter((conversation) => conversationWaiting(conversation) || conversationAsking(conversation)).length
  const Icon = group.key === 'pinned' ? Pin : Folder
  const iconColor = group.path && color ? theme.projectColors[color] : theme.textMuted
  return <View style={[styles.group, { borderBottomColor: theme.border }]}>
    <Pressable accessibilityRole={searching ? undefined : 'button'} disabled={searching} accessibilityLabel={duplicateName ? group.path ?? name : name} accessibilityState={{ expanded: !folded }}
      onPress={() => { tap(); onFold() }} style={({ pressed }) => [styles.heading, { backgroundColor: pressed ? theme.raised : 'transparent' }]}>
      {folded ? <ChevronRight size={16} color={theme.textMuted} /> : <ChevronDown size={16} color={theme.textMuted} />}
      <Icon size={17} color={iconColor} />
      <View style={styles.name}>
        <Text style={[type.secondary, styles.bold, { color: theme.text }]}>{name}</Text>
        {duplicateName ? <Text style={[type.caption, { color: theme.textMuted }]}>{group.path}</Text> : null}
      </View>
      {awaiting ? <Text style={[type.caption, { color: theme.waiting }]}>{t('waitingCount', { count: awaiting })}</Text> : null}
      <Text style={[type.caption, { color: theme.text3 }]}>{group.conversations.length}</Text>
    </Pressable>
    {!folded ? <>
      {group.conversations.slice(0, shown).map((conversation) => {
        const waiting = conversationWaiting(conversation) || conversationAsking(conversation)
        const running = conversationWorking(conversation)
        const failed = conversationCrashed(conversation)
        const subtitle = waiting ? conversation.chat?.request?.title ?? t('waitingShort') : failed ? t('noticeCrashed') : running ? conversation.chat?.doing?.title ?? t('working') : where(conversation)
        const snippet = snippets?.get(conversation.id)
        return <ConversationSwipe key={conversation.id} onActions={actionsFor(conversation)}>
          <ListRow leading={<AgentAvatar agent={conversation.agent} size={32} status={waiting ? 'waiting' : failed ? 'failed' : running ? 'running' : null} />}
            title={conversation.title || t('untitled')} subtitle={snippet ?? subtitle} subtitleLines={snippet ? 2 : 1}
            subtitleTone={snippet ? 'muted' : waiting ? 'waiting' : failed ? 'danger' : running ? 'running' : 'muted'}
            trailing={<Text style={[type.caption, { color: theme.text3 }]}>{ago(sort === 'created' ? conversation.createdAt : conversation.updatedAt)}</Text>}
            onPress={() => onOpen(conversation)} onLongPress={actionsFor(conversation)} chevron={false} />
        </ConversationSwipe>
      })}
      {group.conversations.length > shown ? <Pressable accessibilityRole="button" onPress={() => setShown((value) => value + PAGE_SIZE)} style={styles.more}>
        <Text style={[type.caption, { color: theme.accent }]}>{t('showMoreConversations')}</Text>
      </Pressable> : null}
    </> : null}
  </View>
}

const styles = StyleSheet.create({
  group: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: space.sm },
  heading: { flexDirection: 'row', alignItems: 'center', gap: space.sm, paddingVertical: space.md },
  name: { flex: 1, gap: space.xs },
  bold: { fontWeight: '600' },
  more: { alignItems: 'center', padding: space.md }
})
