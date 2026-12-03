import { describe, expect, it } from 'vitest'
import { caretOutside, fileTarget, insertMention, markedRuns, matchConversations, matchProjects, mentionBeside, mentionLabel, mentionQuery, mentionText, pathTarget, placeMention, placeTargets, shiftMentions, writeMentions, writeMentionedText, messageReferences, readMentionedText, type Mention, type MentionTarget } from './chat-mentions'
import { conversationReference, type Conversation } from '@antumi/protocol'

describe('mentionQuery', () => {
  it('reads the @word up to the caret, leaving text to the right untouched', () => {
    expect(mentionQuery('@', 1)).toEqual({ start: 0, end: 1, query: '' })
    expect(mentionQuery('look at @src/co', 15)).toEqual({ start: 8, end: 15, query: 'src/co' })
    expect(mentionQuery('fix\n@comp please', 6)).toEqual({ start: 4, end: 6, query: 'c' })
    expect(mentionQuery('请看@然后继续', 3)).toEqual({ start: 2, end: 3, query: '' })
    expect(mentionQuery('请看@a然后继续', 4)).toEqual({ start: 2, end: 4, query: 'a' })
  })

  it('ignores an @ inside an existing mention', () => {
    expect(mentionQuery('关于 @auth ', 8, [{ start: 0, end: 8 }])).toBeNull()
    expect(mentionQuery('请看 @font.ts', 4, [{ start: 4, end: 11 }])).toEqual({ start: 3, end: 4, query: '' })
  })

  it('reads one straight after Chinese text or punctuation', () => {
    expect(mentionQuery('看看@rea', 6)).toEqual({ start: 2, end: 6, query: 'rea' })
    expect(mentionQuery('回答：@rea', 7)).toEqual({ start: 3, end: 7, query: 'rea' })
  })

  it('ignores an @ inside a word, or a caret past the word', () => {
    expect(mentionQuery('mail me@host', 12)).toBeNull()
    expect(mentionQuery('v1.2@x', 6)).toBeNull()
    expect(mentionQuery('@src done', 9)).toBeNull()
    expect(mentionQuery('', 0)).toBeNull()
  })
})

describe('mentionText', () => {
  const inCwd = fileTarget({ path: '/repo/src/a.ts', root: '/repo', relative: 'src/a.ts', kind: 'file' }, '/repo')
  const elsewhere = fileTarget({ path: '/other/lib/b.ts', root: '/other', relative: 'lib/b.ts', kind: 'file' }, '/repo')
  const folder = fileTarget({ path: '/repo/src/lib', root: '/repo', relative: 'src/lib', kind: 'directory' }, '/repo')

  it('gives Claude its own @ mentions, relative inside its working folder', () => {
    expect(mentionText(inCwd, 'claude')).toBe('@src/a.ts')
    expect(mentionText(elsewhere, 'claude')).toBe('@/other/lib/b.ts')
    expect(mentionText(folder, 'claude')).toBe('@src/lib/')
    expect(mentionText({ kind: 'file', path: '/repo/my notes.md', relative: 'my notes.md' }, 'claude')).toBe('@"my notes.md"')
  })

  it('gives Codex the bare path, and either agent a project as a path only', () => {
    expect(mentionText(inCwd, 'codex')).toBe('src/a.ts')
    expect(mentionText(folder, 'codex')).toBe('src/lib/')
    expect(mentionText({ kind: 'file', path: '/repo/my notes.md', relative: 'my notes.md' }, 'codex')).toBe('`my notes.md`')
    expect(mentionText({ kind: 'project', path: '/work/api', relative: null }, 'claude')).toBe('/work/api')
  })

  it('gives every agent the same exact conversation reference, with its full title in the input', () => {
    const target: MentionTarget = { kind: 'conversation', id: 'aaaaaaaa-0000-4000-8000-000000000001', title: '方案 / API' }
    const placed = placeMention({ text: '参考 @方案', mentions: [] }, { start: 3, end: 6, query: '方案' }, target)
    expect(placed.value.text).toBe('参考 方案 / API ')
    expect(mentionLabel(target)).toBe('方案 / API')
    for (const agent of ['claude', 'codex', 'pi'] as const) {
      expect(writeMentions(placed.value, agent)).toBe(`参考 ${conversationReference(target.id, target.title)} `)
    }
    expect(shiftMentions(placed.value.mentions, placed.value.text, '参考 ', 3)).toEqual([])
  })
})

describe('matchConversations', () => {
  const base: Conversation = {
    id: 'aaaaaaaa-0000-4000-8000-000000000001', title: '鉴权方案', titleLocked: false, agent: 'claude',
    workspacePath: '/code/api', projectPaths: ['/code/api'], managedWorkspace: false, sessionId: null, createdAt: 1, updatedAt: 2
  }
  const older = { ...base, id: 'bbbbbbbb-0000-4000-8000-000000000002', agent: 'codex' as const, archivedAt: 3, updatedAt: 1 }

  it('finds other agents and archived conversations by title, project, agent or id, newest first', () => {
    const items = [older, base]
    expect(matchConversations(items, '鉴权').map((c) => c.id)).toEqual([base.id, older.id])
    expect(matchConversations(items, 'API')).toHaveLength(2)
    expect(matchConversations(items, 'Codex')).toEqual([older])
    expect(matchConversations(items, older.id.slice(0, 8))).toEqual([older])
    expect(items[0]).toBe(older)
  })

  it('excludes the current conversation and private task, helper, group and delegation conversations', () => {
    const children = [
      { ...base, taskId: 'task' }, { ...base, discussionId: 'group' }, { ...base, squadRunId: 'team' },
      { ...base, helperOf: 'parent' }, { ...base, parentConversationId: 'parent' }
    ]
    expect(matchConversations([base, older, ...children], '', base.id)).toEqual([older])
    expect(matchConversations(children, '')).toEqual([])
  })
})

describe('insertMention', () => {
  it('replaces the whole word and puts the caret past a space', () => {
    const text = 'see @sr/x and'
    expect(insertMention(text, { start: 4, end: 9, query: 'sr' }, '@src/a.ts', true)).toEqual({ text: 'see @src/a.ts and', caret: 14 })
    expect(insertMention('@co', { start: 0, end: 3, query: 'co' }, '@config.ts', true)).toEqual({ text: '@config.ts ', caret: 11 })
  })

  it('puts a space between it and the text it follows', () => {
    expect(insertMention('看看@rea', { start: 2, end: 6, query: 'rea' }, '@README.md', true)).toEqual({ text: '看看 @README.md ', caret: 14 })
    expect(insertMention('看看@s', { start: 2, end: 4, query: 's' }, '@src/', false)).toEqual({ text: '看看 @src/', caret: 8 })
  })

  it('leaves a folder being opened without a space, the caret at its end', () => {
    expect(insertMention('@sr', { start: 0, end: 3, query: 'sr' }, '@src/', false)).toEqual({ text: '@src/', caret: 5 })
  })
})

const fontFile: MentionTarget = { kind: 'file', path: '/repo/src/font.ts', relative: 'src/font.ts' }
const orca: MentionTarget = { kind: 'project', path: '/work/orca', relative: null }
const at = (start: number, end: number, target: MentionTarget = fontFile): Mention => ({ start, end, target })

describe('mentionLabel', () => {
  it('names a file, folder or project by its last part, a folder with a slash', () => {
    expect(mentionLabel(fontFile)).toBe('font.ts')
    expect(mentionLabel(orca)).toBe('orca')
    expect(mentionLabel({ kind: 'directory', path: '/repo/src/lib', relative: 'src/lib' })).toBe('lib/')
  })
})

describe('placeMention', () => {
  it('puts the name in for the @word, spaced, and marks it', () => {
    expect(placeMention({ text: '看看@fo', mentions: [] }, { start: 2, end: 5, query: 'fo' }, fontFile)).toEqual({
      value: { text: '看看 font.ts ', mentions: [at(3, 10)] },
      caret: 11
    })
  })

  it('moves the mentions after it, and keeps them in order', () => {
    const value = { text: '@or then font.ts', mentions: [at(9, 16)] }
    expect(placeMention(value, { start: 0, end: 3, query: 'or' }, orca)).toEqual({
      value: { text: 'orca then font.ts', mentions: [at(0, 4, orca), at(10, 17)] },
      caret: 5
    })
  })

  it('preserves text and existing mentions to the right when inserting mid-sentence and consecutively', () => {
    const a: MentionTarget = { kind: 'file', path: '/repo/a.ts', relative: 'a.ts' }
    const b: MentionTarget = { kind: 'file', path: '/repo/b.ts', relative: 'b.ts' }

    const firstRange = mentionQuery('请看@然后继续', 3)!
    const first = placeMention({ text: '请看@然后继续', mentions: [] }, firstRange, a)
    expect(first).toEqual({
      value: { text: '请看 a.ts 然后继续', mentions: [{ start: 3, end: 7, target: a }] },
      caret: 8
    })

    const secondInput = `${first.value.text.slice(0, first.caret)}@${first.value.text.slice(first.caret)}`
    const secondRange = mentionQuery(secondInput, first.caret + 1, first.value.mentions)!
    const second = placeMention({ text: secondInput, mentions: first.value.mentions }, secondRange, b)
    expect(second).toEqual({
      value: {
        text: '请看 a.ts b.ts 然后继续',
        mentions: [{ start: 3, end: 7, target: a }, { start: 8, end: 12, target: b }]
      },
      caret: 13
    })

    const beforeExisting = mentionQuery('请看 @font.ts', 4, [at(4, 11)])!
    expect(placeMention({ text: '请看 @font.ts', mentions: [at(4, 11)] }, beforeExisting, orca)).toEqual({
      value: { text: '请看 orca font.ts', mentions: [at(3, 7, orca), at(8, 15)] },
      caret: 8
    })
  })
})

describe('shiftMentions', () => {
  const mentions = [at(3, 10)]
  const text = '看看 font.ts 的'

  it('keeps a mention the change is before or after, moving it with the text', () => {
    expect(shiftMentions(mentions, text, `${text}内容`, 15)).toEqual(mentions)
    expect(shiftMentions(mentions, text, `改${text}`, 1)).toEqual([at(4, 11)])
    expect(shiftMentions(mentions, text, `新

${text}`, null)).toEqual([at(6, 13)])
  })

  it('drops a mention the change reaches into', () => {
    expect(shiftMentions(mentions, text, '看看 font.s 的', 8)).toEqual([])
    expect(shiftMentions(mentions, text, '', 0)).toEqual([])
  })

  it('takes typing beside a mention as outside it, where equal letters leave it unclear', () => {
    // An s typed straight after font.ts, or straight before a mention named s.ts.
    expect(shiftMentions(mentions, text, '看看 font.tss 的', 11)).toEqual(mentions)
    expect(shiftMentions([at(0, 4)], 's.ts', 'ss.ts', 1)).toEqual([at(1, 5)])
  })
})

describe('writeMentions', () => {
  it('retains short names and targets independently of the native text, including trim and quote wrappers', () => {
    const reviewer: MentionTarget = { kind: 'agent', id: 'bbbbbbbb-0000-4000-8000-000000000002', name: '代码审查员' }
    const value = { text: ' font.ts 代码审查员 ', mentions: [at(1, 8), at(9, 14, reviewer)] }
    const written = writeMentionedText(value, 'claude')
    expect(written.text).toBe(' @src/font.ts @代码审查员 ')
    expect(written.references.map((reference) => written.text.slice(reference.start, reference.end))).toEqual(['@src/font.ts', '@代码审查员'])
    expect(readMentionedText(written.text, written.references)).toEqual(value)
    const message = `> 上一条引用\n\n${written.text.trim()}`
    const references = messageReferences(written, message)
    expect(references.map((reference) => message.slice(reference.start, reference.end))).toEqual(['@src/font.ts', '@代码审查员'])
    expect(messageReferences(written, '/help')).toEqual([])
  })

  it('writes each mention out as the agent reads it', () => {
    const value = { text: '看看 font.ts 和 orca', mentions: [at(3, 10), at(13, 17, orca)] }
    expect(writeMentions(value, 'claude')).toBe('看看 @src/font.ts 和 /work/orca')
    expect(writeMentions(value, 'codex')).toBe('看看 src/font.ts 和 /work/orca')
  })

  it('sets a mention apart from text running into it', () => {
    expect(writeMentions({ text: '看看font.ts的', mentions: [at(2, 9)] }, 'claude')).toBe('看看 @src/font.ts 的')
    expect(writeMentions({ text: 'font.tsfont.ts', mentions: [at(0, 7), at(7, 14)] }, 'claude')).toBe('@src/font.ts @src/font.ts')
  })
})

describe('caretOutside', () => {
  it('sends a caret inside a mention to its nearer end, and leaves one outside alone', () => {
    const mentions = [at(3, 10)]
    expect(caretOutside(mentions, 5)).toBe(3)
    expect(caretOutside(mentions, 8)).toBe(10)
    expect(caretOutside(mentions, 10)).toBe(10)
    expect(caretOutside(mentions, 1)).toBe(1)
  })
})

describe('mentionBeside', () => {
  it('finds the mention a step to either side would go into', () => {
    const mentions = [at(3, 10)]
    expect(mentionBeside(mentions, 10, false)).toEqual(at(3, 10))
    expect(mentionBeside(mentions, 3, true)).toEqual(at(3, 10))
    expect(mentionBeside(mentions, 3, false)).toBeNull()
  })
})

describe('markedRuns', () => {
  it('splits the text at mentions and what an input method composes', () => {
    expect(markedRuns('看看 font.ts 的', [at(3, 10)], { start: 11, end: 12 })).toEqual([
      { text: '看看 ', mention: false, composing: false },
      { text: 'font.ts', mention: true, composing: false },
      { text: ' ', mention: false, composing: false },
      { text: '的', mention: false, composing: true }
    ])
  })
})

describe('matchProjects', () => {
  it('puts folder names starting with the query first, then paths holding it', () => {
    const paths = ['/work/web-app', '/work/api', '/apps/legacy']
    expect(matchProjects(paths, 'ap')).toEqual(['/work/api', '/work/web-app', '/apps/legacy'])
    expect(matchProjects(paths, '')).toEqual(paths)
    expect(matchProjects(paths, 'zzz')).toEqual([])
  })
})

describe('pathTarget', () => {
  it('names a dropped path by its place in the working folder, and only there', () => {
    expect(pathTarget('/work/app/src/a.ts', 'file', '/work/app')).toEqual({ kind: 'file', path: '/work/app/src/a.ts', relative: 'src/a.ts' })
    expect(pathTarget('C:\\work\\app\\docs', 'directory', 'C:\\work\\app')).toEqual({ kind: 'directory', path: 'C:\\work\\app\\docs', relative: 'docs' })
    expect(pathTarget('/work/app-old/a.ts', 'file', '/work/app')).toEqual({ kind: 'file', path: '/work/app-old/a.ts', relative: null })
    expect(pathTarget('/tmp/a.log', 'file', null)).toEqual({ kind: 'file', path: '/tmp/a.log', relative: null })
  })
})

describe('placeTargets', () => {
  it('puts several picks in one after another, spaced, over the selection', () => {
    const a: MentionTarget = { kind: 'file', path: '/work/a.ts', relative: 'a.ts' }
    const b: MentionTarget = { kind: 'directory', path: '/work/docs', relative: 'docs' }
    const placed = placeTargets({ text: '看看XX这些', mentions: [] }, 2, 4, [a, b])
    expect(placed.value.text).toBe('看看 a.ts docs/ 这些')
    expect(placed.value.mentions).toEqual([{ start: 3, end: 7, target: a }, { start: 8, end: 13, target: b }])
    expect(placed.caret).toBe(14)
  })
})

describe('a long paste kept as a file', () => {
  const pasted: MentionTarget = { kind: 'file', path: '/home/me/.antumi/attachments/pasted/c/pasted-1.txt', relative: null, pasted: { lines: 120 } }

  it('shows its size, and goes to every agent as a bare path it reads when it needs to', () => {
    expect(mentionLabel(pasted)).toBe('粘贴的文本 · 120 行')
    expect(mentionText(pasted, 'claude')).toBe(pasted.path)
    expect(mentionText(pasted, 'codex')).toBe(pasted.path)
    expect(mentionText({ ...pasted, path: '/Users/Jo Doe/p.txt' }, 'claude')).toBe('`/Users/Jo Doe/p.txt`')
  })
})

it('keeps the exact team identity through serialization and draft restore', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const value = { text: '@Team', mentions: [{ start: 0, end: 5, target: { kind: 'squad' as const, id, name: 'Team [special]' } }] }
  const written = writeMentionedText(value, 'claude')
  expect(written.text).toContain(`antumi://squad/${id}`)
  const restored = readMentionedText(written.text, written.references)
  expect(restored.mentions[0]?.target).toEqual(value.mentions[0]!.target)
})
