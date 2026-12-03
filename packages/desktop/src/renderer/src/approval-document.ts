export const LONG_DOCUMENT_LINES = 6
export const LONG_DOCUMENT_CHARS = 240

export type ApprovalDocument = {
  path: string | null
  content: string
  lineCount: number
  charCount: number
  isLong: boolean
}

const PATH_KEYS = ['file_path', 'filePath', 'path', 'notebook_path', 'TargetFile', 'targetFile', 'target_file']
const WRITE_KEYS = ['content', 'new_source', 'file_text', 'CodeContent']
const EDIT_KEYS = ['new_string', 'newString', 'newText', 'ReplacementContent']

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype
}

function documentPath(input: Record<string, unknown>): string | null {
  for (const key of PATH_KEYS) {
    const value = input[key]
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return null
}

function documentBody(input: Record<string, unknown>): { content: string; generic: boolean } | null {
  for (const key of [...WRITE_KEYS, ...EDIT_KEYS]) {
    const value = input[key]
    if (typeof value === 'string') return { content: value, generic: key === 'content' }
  }
  if (Array.isArray(input.edits)) {
    const replacements: string[] = []
    for (const edit of input.edits) {
      if (!isPlainObject(edit)) continue
      for (const key of [...EDIT_KEYS, 'content']) {
        const value = edit[key]
        if (typeof value !== 'string') continue
        replacements.push(value)
        break
      }
    }
    if (replacements.length) return { content: replacements.join('\n\n---\n\n'), generic: false }
  }
  return null
}

export function extractApprovalDocument(raw: string | null | undefined): ApprovalDocument | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed.startsWith('{')) return null

  let input: unknown
  try {
    input = JSON.parse(trimmed)
  } catch {
    return null
  }
  if (!isPlainObject(input)) return null

  let path = documentPath(input)
  let body = documentBody(input)
  if (!body) {
    for (const key of ['arguments', 'input']) {
      const wrapped = input[key]
      if (!isPlainObject(wrapped)) continue
      body = documentBody(wrapped)
      if (body) {
        path = documentPath(wrapped) ?? path
        break
      }
    }
  }
  if (!body) return null

  const { content, generic } = body
  const charCount = content.length
  const lineCount = charCount === 0 ? 0 : content.replace(/\r?\n$/, '').split(/\r?\n/).length
  const isLong = lineCount > LONG_DOCUMENT_LINES || charCount > LONG_DOCUMENT_CHARS
  if (path === null && generic && !isLong) return null
  return { path, content, lineCount, charCount, isLong }
}
