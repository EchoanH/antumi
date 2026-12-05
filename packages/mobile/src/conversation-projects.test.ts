import { describe, expect, it } from 'vitest'
import { Conversation, TaskRepo } from '@antumi/protocol'
import { conversationsByProject } from './conversation-projects'

const chat = (id: string, changes: Partial<Conversation> = {}) => Conversation.parse({
  id: crypto.randomUUID(), title: id, titleLocked: false, agent: 'codex', workspacePath: '/work', projectPaths: [], managedWorkspace: false,
  sessionId: null, createdAt: 1, updatedAt: 1, ...changes
})

describe('phone project groups', () => {
  it('groups task worktrees by their primary project and keeps unrelated same-name projects apart', () => {
    const original = 'C:\\projects\\app'
    const elsewhere = 'D:\\other\\app'
    const first = 'C:\\worktrees\\first\\app'
    const second = 'C:\\worktrees\\second\\app'
    const extra = 'C:\\projects\\docs'
    const repo = (path: string, worktreePath: string | null) => TaskRepo.parse({ path, worktreePath, branch: null })
    const tasks = {
      'first-task': { repos: [repo(original, first), repo(extra, null)] },
      'second-task': { repos: [repo(original, second)] }
    }
    const conversations = [
      chat('ordinary', { projectPaths: [original] }),
      chat('first task', { taskId: 'first-task', workspacePath: first, projectPaths: [first, extra] }),
      chat('second task', { taskId: 'second-task', workspacePath: second, projectPaths: [second] }),
      chat('other app', { projectPaths: [elsewhere] })
    ]
    const groups = conversationsByProject(conversations, 'recent', 'en', tasks)
    expect(groups.map((group) => [group.path, group.conversations.map((conversation) => conversation.title)])).toEqual([
      [original, ['ordinary', 'first task', 'second task']], [elsewhere, ['other app']]
    ])
    expect(groups[0]?.conversations[1]).toBe(conversations[1])
  })

  it('uses the original project for imported checkouts and separates identical folder names by full path', () => {
    const conversations = [
      chat('one', { projectPaths: ['/work/app', '/work/secondary'] }),
      chat('imported', { projectPaths: ['/worktrees/feature'], projectGroupPath: '/work/app' }),
      chat('other', { projectPaths: ['C:\\other\\app'] }),
      chat('alpha', { projectPaths: ['/work/alpha'] }),
      chat('none')
    ]
    const groups = conversationsByProject(conversations, 'recent', 'en', {})
    expect(groups.map((group) => [group.path, group.conversations.map((conversation) => conversation.title)])).toEqual([
      ['/work/alpha', ['alpha']], ['/work/app', ['one', 'imported']], ['C:\\other\\app', ['other']], [null, ['none']]
    ])
    expect(new Set(groups.map((group) => group.key)).size).toBe(4)
  })

  it.each([
    ['recent', ['b', 'a', 'c']],
    ['created', ['c', 'b', 'a']],
    ['title', ['a', 'b', 'c']]
  ] as const)('sorts within a project by %s using the desktop ordering', (sort, ids) => {
    const conversations = [
      chat('b', { projectPaths: ['/work/app'], createdAt: 2, updatedAt: 3 }),
      chat('a', { projectPaths: ['/work/app'], createdAt: 1, updatedAt: 2 }),
      chat('c', { projectPaths: ['/work/app'], createdAt: 3, updatedAt: 1 })
    ]
    expect(conversationsByProject(conversations, sort, 'en', {})[0]?.conversations.map((conversation) => conversation.title)).toEqual(ids)
    expect(conversations.map((conversation) => conversation.title)).toEqual(['b', 'a', 'c'])
  })

  it('keeps pinned conversations first in the chosen order, as in the desktop sidebar', () => {
    const groups = conversationsByProject([
      chat('z', { pinnedAt: 1, updatedAt: 5, projectPaths: ['/z'] }),
      chat('a', { pinnedAt: 2, updatedAt: 4, projectPaths: ['/a'] }),
      chat('free', { projectPaths: ['/a'] }), chat('none')
    ], 'title', 'en', {})
    expect(groups.map((group) => [group.key, group.conversations.map((conversation) => conversation.title)])).toEqual([
      ['pinned', ['a', 'z']], ['project:/a', ['free']], ['no-project', ['none']]
    ])
  })
})
