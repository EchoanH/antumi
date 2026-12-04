import { isValidElement, type ReactElement, type ReactNode } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { Conversation } from '@antumi/protocol'

vi.mock('react-native', () => ({
  Pressable: 'Pressable',
  StyleSheet: { create: <T>(styles: T): T => styles, hairlineWidth: 1 },
  Text: 'Text',
  View: 'View',
  useColorScheme: () => 'light'
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, useState: <T>(initial: T) => [initial, vi.fn()] }
})

vi.mock('lucide-react-native', () => ({
  ChevronDown: 'ChevronDown',
  ChevronRight: 'ChevronRight',
  Folder: 'Folder',
  Pin: 'Pin'
}))

vi.mock('./conversation-swipe', () => ({ ConversationSwipe: 'ConversationSwipe' }))
vi.mock('./ui', () => ({ AgentAvatar: 'AgentAvatar', ListRow: 'ListRow', tap: vi.fn() }))

import { useTheme } from '../theme'
import { ProjectConversations } from './conversation-projects'

interface ElementProps {
  children?: ReactNode
  color?: string
}

function collect(node: ReactNode, out: ReactElement<ElementProps>[] = []): ReactElement<ElementProps>[] {
  if (Array.isArray(node)) {
    for (const child of node) collect(child, out)
  } else if (isValidElement<ElementProps>(node)) {
    out.push(node)
    collect(node.props.children, out)
  }
  return out
}

const sample = Conversation.parse({
  id: '00000000-0000-4000-8000-000000000001',
  title: 'Fix colors',
  titleLocked: false,
  agent: 'codex',
  workspacePath: '/work/antumi',
  projectPaths: ['/work/antumi'],
  managedWorkspace: false,
  sessionId: null,
  createdAt: 1,
  updatedAt: 1
})

describe('ProjectConversations folder color', () => {
  it('tints real project folders with the theme token for the synced color', () => {
    const theme = useTheme()
    const tree = ProjectConversations({
      group: { key: 'project:/work/antumi', name: 'antumi', path: '/work/antumi', conversations: [sample] },
      color: 'purple',
      duplicateName: false,
      folded: true,
      sort: 'recent',
      onFold: () => {},
      onOpen: () => {},
      actionsFor: () => undefined
    })
    const folder = collect(tree).find((node) => node.type === 'Folder')
    expect(folder?.props.color).toBe(theme.projectColors.purple)
  })

  it('keeps pinned and no-project headings muted even if a color prop is passed', () => {
    const theme = useTheme()
    const pinnedTree = ProjectConversations({
      group: { key: 'pinned', name: '', path: null, conversations: [sample] },
      color: 'purple',
      duplicateName: false,
      folded: true,
      sort: 'recent',
      onFold: () => {},
      onOpen: () => {},
      actionsFor: () => undefined
    })
    const pin = collect(pinnedTree).find((node) => node.type === 'Pin')
    expect(pin?.props.color).toBe(theme.textMuted)

    const noProjectTree = ProjectConversations({
      group: { key: 'no-project', name: '', path: null, conversations: [sample] },
      duplicateName: false,
      folded: true,
      sort: 'recent',
      onFold: () => {},
      onOpen: () => {},
      actionsFor: () => undefined
    })
    const folder = collect(noProjectTree).find((node) => node.type === 'Folder')
    expect(folder?.props.color).toBe(theme.textMuted)
  })
})
