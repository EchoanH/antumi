import { describe, expect, it } from 'vitest'
import { extractApprovalDocument, LONG_DOCUMENT_CHARS, LONG_DOCUMENT_LINES } from './approval-document'

describe('extractApprovalDocument', () => {
  it.each([
    { file_path: '/tmp/a.md', content: '# Plan' },
    { filePath: '/tmp/a.md', content: '# Plan' },
    { path: '/tmp/a.md', content: '# Plan' },
    { notebook_path: '/tmp/a.md', new_source: '# Plan' },
    { TargetFile: '/tmp/a.md', CodeContent: '# Plan' },
    { targetFile: '/tmp/a.md', file_text: '# Plan' },
    { target_file: '/tmp/a.md', file_text: '# Plan' }
  ])('extracts write parameters %j', (input) => {
    expect(extractApprovalDocument(JSON.stringify(input))).toEqual({
      path: '/tmp/a.md', content: '# Plan', lineCount: 1, charCount: 6, isLong: false
    })
  })

  it.each([
    { old_string: 'before', new_string: 'after' },
    { oldString: 'before', newString: 'after' },
    { oldText: 'before', newText: 'after' },
    { ReplacementContent: 'after' }
  ])('extracts edit parameters %j', (edit) => {
    expect(extractApprovalDocument(JSON.stringify({ path: '/tmp/a.md', ...edit }))?.content).toBe('after')
  })

  it('joins only recognized multi-edit replacements in order, including empty strings', () => {
    const input = {
      path: '/tmp/a.md',
      edits: [
        null, [], 'ignored', { old_string: 'ignored' },
        { new_string: 'first', newString: 'lower priority' },
        { new_string: false, newString: 'second' },
        { newText: 'third' },
        { ReplacementContent: 'fourth' },
        { content: 'fifth' },
        { new_string: '' }
      ]
    }
    const content = ['first', 'second', 'third', 'fourth', 'fifth', ''].join('\n\n---\n\n')
    expect(extractApprovalDocument(JSON.stringify(input))).toEqual({
      path: '/tmp/a.md', content, lineCount: 20, charCount: content.length, isLong: true
    })
  })

  it.each([
    ['content', 'new_source'], ['new_source', 'file_text'], ['file_text', 'CodeContent'],
    ['CodeContent', 'new_string'], ['new_string', 'newString'], ['newString', 'newText'],
    ['newText', 'ReplacementContent']
  ])('prefers %s to %s and edits', (first, second) => {
    expect(extractApprovalDocument(JSON.stringify({
      path: '/tmp/a.md', [first]: 'first', [second]: 'second', edits: [{ content: 'third' }]
    }))?.content).toBe('first')
  })

  it('skips non-string content fields without discarding an empty replacement', () => {
    expect(extractApprovalDocument(JSON.stringify({
      path: '/tmp/a.md', content: null, new_source: 42, new_string: '', newString: 'ignored'
    }))?.content).toBe('')
  })

  it.each(['arguments', 'input'])('unwraps one %s object', (key) => {
    expect(extractApprovalDocument(JSON.stringify({
      tool: 'write_file', [key]: { path: '/tmp/a.md', content: '# Plan' }
    }))?.path).toBe('/tmp/a.md')
    expect(extractApprovalDocument(JSON.stringify({
      tool: 'write_file', [key]: { path: '/tmp/a.md', content: '# Plan' }
    }))?.content).toBe('# Plan')
  })

  it('uses the inner path first and falls back to the outer path', () => {
    expect(extractApprovalDocument(JSON.stringify({
      path: '/outer.md', arguments: { filePath: ' /inner.md ', content: 'body' }
    }))?.path).toBe('/inner.md')
    expect(extractApprovalDocument(JSON.stringify({
      path: '/outer.md', input: { path: ' ', content: 'body' }
    }))?.path).toBe('/outer.md')
  })

  it('keeps direct content and its path ahead of wrapped content', () => {
    expect(extractApprovalDocument(JSON.stringify({
      path: '/outer.md', newText: 'outer', arguments: { path: '/inner.md', content: 'inner' }
    }))).toMatchObject({ path: '/outer.md', content: 'outer' })
  })

  it.each([
    { arguments: { input: { path: '/tmp/a.md', content: 'nested' } } },
    { input: { arguments: { path: '/tmp/a.md', content: 'nested' } } },
    { arguments: [{ path: '/tmp/a.md', content: 'array' }] },
    { input: JSON.stringify({ path: '/tmp/a.md', content: 'string' }) },
    { arguments: null }
  ])('rejects unsupported wrappers %j', (input) => {
    expect(extractApprovalDocument(JSON.stringify(input))).toBeNull()
  })

  it('takes the first non-empty trimmed path in the specified order', () => {
    const keys = ['file_path', 'filePath', 'path', 'notebook_path', 'TargetFile', 'targetFile', 'target_file']
    for (let index = 0; index < keys.length; index++) {
      const paths = Object.fromEntries(keys.map((key, position) => [key, position < index ? ' \t ' : ` /${key}.md `]))
      expect(extractApprovalDocument(JSON.stringify({ ...paths, newText: 'body' }))?.path).toBe(`/${keys[index]}.md`)
    }
    expect(extractApprovalDocument(JSON.stringify({ file_path: 123, filePath: false, path: '/valid.md', newText: 'body' }))?.path).toBe('/valid.md')
  })

  it('uses null when no non-empty string path exists', () => {
    expect(extractApprovalDocument(JSON.stringify({
      file_path: ' ', filePath: null, path: 42, notebook_path: '', TargetFile: [], newText: 'body'
    }))?.path).toBeNull()
  })

  it('decodes JSON newlines while preserving literal backslash-n in document text', () => {
    const raw = String.raw`{"file_path":"/tmp/a.ts","content":"const separator = \"\\n\";\nconsole.log(separator);"}`
    const content = 'const separator = "\\n";\nconsole.log(separator);'
    expect(extractApprovalDocument(raw)).toEqual({
      path: '/tmp/a.ts', content, lineCount: 2, charCount: content.length, isLong: false
    })
  })

  it.each([
    { content: '', lineCount: 0 },
    { content: 'one', lineCount: 1 },
    { content: 'one\n', lineCount: 1 },
    { content: 'one\r\n', lineCount: 1 },
    { content: 'one\ntwo\n', lineCount: 2 },
    { content: 'one\r\ntwo\r\n', lineCount: 2 },
    { content: '\n', lineCount: 1 },
    { content: '\r\n', lineCount: 1 },
    { content: 'one\n\n', lineCount: 2 },
    { content: 'one\r\n\r\n', lineCount: 2 },
    { content: 'one\rtwo', lineCount: 1 },
    { content: '中文🙂', lineCount: 1 }
  ])('counts lines and characters without changing $content', ({ content, lineCount }) => {
    expect(extractApprovalDocument(JSON.stringify({ path: '/tmp/a.md', content }))).toEqual({
      path: '/tmp/a.md', content, lineCount, charCount: content.length, isLong: false
    })
  })

  it('exports the documented thresholds', () => {
    expect(LONG_DOCUMENT_LINES).toBe(6)
    expect(LONG_DOCUMENT_CHARS).toBe(240)
  })

  it.each([
    { content: Array(6).fill('a').join('\n'), isLong: false },
    { content: Array(6).fill('a').join('\r\n') + '\r\n', isLong: false },
    { content: Array(7).fill('a').join('\n'), isLong: true },
    { content: 'a'.repeat(240), isLong: false },
    { content: 'a'.repeat(241), isLong: true },
    { content: Array(6).fill('a'.repeat(39)).join('\n') + '\n', isLong: false }
  ])('applies strict long-document thresholds for $content', ({ content, isLong }) => {
    expect(extractApprovalDocument(JSON.stringify({ path: '/tmp/a.md', content }))?.isLong).toBe(isLong)
  })

  it.each(['a'.repeat(241), Array(7).fill('a').join('\n')])('recognizes long pathless content', (content) => {
    expect(extractApprovalDocument(JSON.stringify({ content }))).toMatchObject({ path: null, content, isLong: true })
    expect(extractApprovalDocument(JSON.stringify({ arguments: { content } }))).toMatchObject({ path: null, content, isLong: true })
  })

  it.each(['', 'short', 'a'.repeat(240), Array(6).fill('a').join('\n')])('rejects short pathless generic content', (content) => {
    expect(extractApprovalDocument(JSON.stringify({ content }))).toBeNull()
    expect(extractApprovalDocument(JSON.stringify({ path: ' ', input: { content } }))).toBeNull()
  })

  it.each(['new_source', 'file_text', 'CodeContent', 'new_string', 'newString', 'newText', 'ReplacementContent'])('recognizes pathless %s', (key) => {
    expect(extractApprovalDocument(JSON.stringify({ [key]: '' }))).toMatchObject({ path: null, content: '', isLong: false })
  })

  it('recognizes a pathless edits array as an edit rather than generic content', () => {
    expect(extractApprovalDocument(JSON.stringify({ edits: [{ content: '' }] }))).toMatchObject({ path: null, content: '' })
  })

  it('accepts whitespace around a JSON object', () => {
    expect(extractApprovalDocument(' \n {"path":"/tmp/a.md","content":"body"} \t ')?.content).toBe('body')
  })

  it.each([
    null, undefined, '', ' ', 'null', '[]', '[{"content":"body"}]', '42', '"text"',
    'plain text', '```json\n{"content":"body"}\n```', '{', '{"path":"/tmp/a.md","content":"unfinished',
    '{"content":"body",}', '{"content":"bad\\q"}', '{"content":"body"} trailing',
    '{}', '{"command":"ls"}', '{"text":"hi"}', '{"agent":"claude","instruction":"write a file"}',
    '{"path":"/tmp/a.md","old_string":"before"}', '{"path":"/tmp/a.md","content":123}',
    '{"path":"/tmp/a.md","content":{"text":"body"}}', '{"path":"/tmp/a.md","content":["body"]}',
    '{"edits":[]}', '{"edits":[null,[],{"new_string":false},{"old_string":"before"}]}',
    '{"edits":{"newText":"body"}}'
  ])('returns null for unrecognized input %j', (raw) => {
    expect(extractApprovalDocument(raw)).toBeNull()
  })

  it.each([{ raw: 0 }, { raw: false }, { raw: {} }, { raw: [] }])('rejects runtime non-string input %j', ({ raw }) => {
    expect(Reflect.apply(extractApprovalDocument, undefined, [raw])).toBeNull()
  })
})
