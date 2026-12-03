import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PluginManifest, PluginMessage } from '../../protocol/src/plugin'
import { runPlugin, runSourcePlugin, type PluginPages } from './plugin-runtime'
import { SourceError } from './source-error'
import type { SourcePlugin } from './source-plugin'

const manifest = PluginManifest.parse({
  id: 'test.source', version: '1.0.0', engines: { antumi: '>=0.15.11 <1.0.0' },
  contributes: { sources: [{ id: 'demo', name: 'Demo', settings: [] }] },
  entry: { runtime: 'node', main: 'main.mjs' }
})
const source: SourcePlugin = {
  id: 'demo', normalizeSettings: (settings) => ({ ...settings }),
  login: async (session) => {
    session.notify({ message: 'Signing in' })
    const account = await session.prompt({ kind: 'text', label: 'Account' })
    const token = await session.prompt({ kind: 'secret', label: 'Token' })
    return { account, credential: { kind: 'token', payload: { token } } }
  },
  list: async () => [],
  fetch: async () => { throw new SourceError('not-found', 'No such issue') }
}

const cleanup: (() => void)[] = []
afterEach(() => { vi.restoreAllMocks(); for (const close of cleanup.splice(0)) close() })

function harness(overrides: Partial<SourcePlugin> = {}) {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages: (typeof PluginMessage._output)[] = []
  output.on('data', (chunk: Buffer) => messages.push(PluginMessage.parse(JSON.parse(chunk.toString()))))
  const runtime = runSourcePlugin({ manifest, sources: [{ ...source, ...overrides }], input, output })
  cleanup.push(() => { runtime.close(); input.destroy(); output.destroy() })
  const send = (value: unknown) => input.write(`${JSON.stringify(value)}\n`)
  const call = (method: string, params: unknown) => send({ type: 'call', id: method, method, params })
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  return { input, messages, send, call, tick, source: { ...source, ...overrides }, async hello() { call('handshake', { protocolVersion: 1 }); await tick() } }
}

describe('source SDK protocol runtime', () => {
  it('uses the existing v1 handshake and default optional methods', async () => {
    const h = harness()
    await h.hello()
    expect(h.messages[0]).toMatchObject({ type: 'result', result: { protocolVersion: 1, sources: ['demo'] } })
    h.call('normalizeKey', { source: 'demo', key: 'DEMO-1' })
    await h.tick()
    expect(h.messages[1]).toEqual({ type: 'result', id: 'normalizeKey', result: 'DEMO-1' })
  })

  it('dispatches incremental comment pages through the optional v1 operation', async () => {
    const h = harness({ comments: async (_settings, _credential, _key, _signal, options) => ({ comments: [], continuation: null, checkpoint: options.checkpoint }) })
    await h.hello()
    h.call('comments', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1', checkpoint: { createdAt: 1000, ids: ['one'] }, continuation: null })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'result', result: { comments: [], checkpoint: { createdAt: 1000, ids: ['one'] } } })
  })

  it('hands over a comment image by id, encoded for the host', async () => {
    const h = harness({ image: async (_settings, _credential, key, id) => ({ name: `${key}-${id}.png`, bytes: new Uint8Array([1, 2, 3]) }) })
    await h.hello()
    h.call('image', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1', id: '42' })
    await h.tick(); await h.tick()
    expect(h.messages[1]).toEqual({ type: 'result', id: 'image', result: { name: 'DEMO-1-42.png', base64: 'AQID' } })
  })
  it('requires implementations for advertised comment capabilities', () => {
    expect(() => runSourcePlugin({ manifest: { ...manifest, contributes: { sources: [{ ...manifest.contributes.sources[0], commentSync: 1 }] } }, sources: [source] })).toThrow('comments implementation')
  })

  it('dispatches writeback operations and passes the write id on with a comment', async () => {
    const posted: unknown[] = []
    const credential = { kind: 'token', payload: {} }
    const writeId = '2f1c4f5e-8b5a-4b1e-9a51-0e6a2d7f3c11'
    const h = harness({
      transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [{ id: '21', name: 'In Progress', action: 'Start', category: 'doing' }] }),
      comment: async (_settings, _credential, key, comment) => { posted.push({ key, ...comment }); return { id: '9', url: null } }
    })
    await h.hello()
    h.call('comment', { source: 'demo', settings: {}, credential, key: 'DEMO-1', markdown: 'Done in #12', writeId })
    await h.tick()
    expect(posted).toEqual([{ key: 'DEMO-1', markdown: 'Done in #12', writeId }])
    expect(h.messages[1]).toEqual({ type: 'result', id: 'comment', result: { id: '9', url: null } })
    const other = harness({ transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [{ id: '21', name: 'In Progress', action: 'Start', category: 'doing' }] }) })
    await other.hello()
    other.call('transitions', { source: 'demo', settings: {}, credential, key: 'DEMO-1' })
    await other.tick()
    expect(other.messages[1]).toMatchObject({ type: 'result', result: { status: 'Open', options: [{ id: '21', category: 'doing' }] } })
  })

  it('hands a comment whom to mention, and keeps who wrote each synced comment', async () => {
    const posted: unknown[] = []
    const credential = { kind: 'token', payload: {} }
    const writeId = '2f1c4f5e-8b5a-4b1e-9a51-0e6a2d7f3c12'
    const h = harness({
      transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [] }),
      comment: async (_settings, _credential, _key, comment) => { posted.push(comment); return { id: '9', url: null } },
      comments: async (_settings, _credential, _key, _signal, options) => ({
        comments: [{ id: 'c1', author: 'PM', authorId: 'u-7', createdAt: 2000, updatedAt: null, url: 'https://tracker.test/c1', markdown: 'Chrome', truncated: false },
          { id: 'c2', author: 'CI', authorId: 'app-1', bot: true, createdAt: 2001, updatedAt: null, url: 'https://tracker.test/c2', markdown: 'Build green', truncated: false }],
        continuation: null, checkpoint: options.checkpoint
      })
    })
    await h.hello()
    h.call('comment', { source: 'demo', settings: {}, credential, key: 'DEMO-1', markdown: 'Which browser?', writeId, mentions: [{ id: 'u-7', name: 'PM' }] })
    await h.tick()
    expect(posted).toEqual([{ markdown: 'Which browser?', writeId, mentions: [{ id: 'u-7', name: 'PM' }] }])
    // One operation a process: the comments in another.
    const synced = harness({ comments: h.source.comments! })
    await synced.hello()
    synced.call('comments', { source: 'demo', settings: {}, credential, key: 'DEMO-1', checkpoint: { createdAt: 1000, ids: [] }, continuation: null })
    await synced.tick()
    expect(synced.messages[1]).toMatchObject({ type: 'result', result: { comments: [{ id: 'c1', authorId: 'u-7' }, { id: 'c2', authorId: 'app-1', bot: true }] } })
    const writeback = { ...manifest.contributes.sources[0], writeback: 1 as const, commentMentions: 1 as const }
    expect(() => runSourcePlugin({ manifest: { ...manifest, contributes: { sources: [{ ...writeback, writebackComment: false }] } }, sources: [{ ...source, transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [] }), transition: async () => ({ status: 'Done', statusCategory: 'done' }) }] })).toThrow('Comment mentions capability')
  })

  it('passes on who an issue is with and what it is, and still takes an answer without them', async () => {
    const credential = { kind: 'token', payload: {} }
    const facts = { statusId: 's1', viewer: { id: 'u1', name: 'Ann' }, assignees: [{ id: 'u1', name: 'Ann' }], reporter: null, type: { id: 'bug', name: 'Bug' }, scope: { id: 'APP', name: 'App' } }
    const h = harness({ transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [{ id: '21', name: 'Resolved', category: 'done', toStatusId: 's5' }], ...facts }) })
    await h.hello()
    h.call('transitions', { source: 'demo', settings: {}, credential, key: 'DEMO-1' })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'result', result: { ...facts, options: [{ toStatusId: 's5' }] } })
    const bad = harness({ transitions: async () => ({ status: 'Open', statusCategory: 'todo', options: [], viewer: { id: '', name: 'Ann' } }) })
    await bad.hello()
    bad.call('transitions', { source: 'demo', settings: {}, credential, key: 'DEMO-1' })
    await bad.tick()
    expect(bad.messages[1]).toMatchObject({ type: 'error', error: { code: 'request-failed' } })
  })

  it('requires every writeback operation once a source advertises it', () => {
    const writeback = { ...manifest, contributes: { sources: [{ ...manifest.contributes.sources[0], writeback: 1 }] } }
    expect(() => runSourcePlugin({ manifest: writeback, sources: [{ ...source, comment: async () => ({ id: '1', url: null }) }] })).toThrow('Writeback capability')
  })

  it('keeps sequential login questions and notifications in the same operation', async () => {
    const h = harness()
    await h.hello()
    h.call('login', { source: 'demo', settings: {} })
    await h.tick()
    expect(h.messages[1]).toEqual({ type: 'notify', notice: { message: 'Signing in' } })
    expect(h.messages[2]).toMatchObject({ type: 'prompt', id: 'prompt-1' })
    h.send({ type: 'answer', id: 'prompt-1', value: 'alice' })
    await h.tick()
    expect(h.messages[3]).toMatchObject({ type: 'prompt', id: 'prompt-2', prompt: { kind: 'secret' } })
    h.send({ type: 'answer', id: 'prompt-2', value: 'secret' })
    await h.tick()
    expect(h.messages[4]).toEqual({ type: 'result', id: 'login', result: { account: 'alice', credential: { kind: 'token', payload: { token: 'secret' } } } })
  })

  it('rejects operations before handshake and unsupported protocol versions', async () => {
    const h = harness()
    h.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await h.tick()
    expect(h.messages[0]).toMatchObject({ type: 'error', error: { code: 'request-failed' } })
    const other = harness()
    other.call('handshake', { protocolVersion: 2 })
    await other.tick()
    expect(other.messages[0]).toMatchObject({ type: 'error' })
  })

  it('validates returned issues without exposing the invalid payload', async () => {
    const h = harness({ list: async () => [{ key: '../secret', title: 'token-secret', url: '', status: '', statusCategory: 'todo', type: '', priority: null, updatedAt: null }] })
    await h.hello()
    h.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { code: 'request-failed' } })
    expect(JSON.stringify(h.messages)).not.toContain('token-secret')
  })

  it('preserves deliberate source errors and hides unexpected failures', async () => {
    const h = harness()
    await h.hello()
    h.call('fetch', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1' })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { code: 'not-found', message: 'No such issue' } })
    const other = harness({ list: async () => { throw new Error('token-secret') } })
    await other.hello()
    other.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await other.tick()
    expect(JSON.stringify(other.messages)).not.toContain('token-secret')
  })

  it('tells a plugin whether the images are wanted now, and passes on how many it left out', async () => {
    const asked: unknown[] = []
    const h = harness({ fetch: async (_settings, _credential, key, _signal, options) => {
      asked.push(options)
      return { key, title: 'Demo', url: 'https://example.test/1', status: 'open', statusCategory: 'todo', type: 'Issue', priority: null, updatedAt: null, markdown: 'Text', ...(options?.images === false ? { imagesDeferred: 2 } : {}) }
    } })
    await h.hello()
    h.call('fetch', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1', images: false })
    await h.tick()
    expect(asked).toEqual([{ images: false }])
    expect(h.messages[1]).toMatchObject({ type: 'result', result: { imagesDeferred: 2 } })
    const other = harness({ fetch: async (_settings, _credential, key, _signal, options) => {
      asked.push(options)
      return { key, title: 'Demo', url: 'https://example.test/1', status: 'open', statusCategory: 'todo', type: 'Issue', priority: null, updatedAt: null, markdown: 'Text' }
    } })
    await other.hello()
    other.call('fetch', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} }, key: 'DEMO-1' })
    await other.tick()
    expect(asked[1]).toEqual({ images: true })
  })

  it('aborts a running operation when the host disconnects', async () => {
    let signal: AbortSignal | undefined
    const h = harness({ list: async (_settings, _credential, current) => { signal = current; return new Promise(() => {}) } })
    await h.hello()
    h.call('list', { source: 'demo', settings: {}, credential: { kind: 'token', payload: {} } })
    await h.tick()
    h.input.end()
    await h.tick()
    expect(signal?.aborted).toBe(true)
  })

  it('rejects duplicate source registrations', () => {
    expect(() => runSourcePlugin({ manifest, sources: [source, source] })).toThrow('match the manifest')
  })
})

const pageManifest = PluginManifest.parse({ ...manifest, contributes: { pages: [{ id: 'dashboard', label: 'Dashboard', entry: 'page/index.html' }] } })
function pageHarness(pages: PluginPages) {
  const input = new PassThrough()
  const output = new PassThrough()
  const messages: (typeof PluginMessage._output)[] = []
  output.on('data', (chunk: Buffer) => messages.push(PluginMessage.parse(JSON.parse(chunk.toString()))))
  const runtime = runPlugin({ manifest: pageManifest, pages, input, output })
  cleanup.push(() => { runtime.close(); input.destroy(); output.destroy() })
  const call = (method: string, params: unknown) => input.write(`${JSON.stringify({ type: 'call', id: method, method, params })}\n`)
  const tick = () => new Promise<void>((resolve) => setImmediate(resolve))
  return { runtime, input, call, tick, messages, async hello(features?: string[]) { call('handshake', { protocolVersion: 1, features }); await tick() } }
}

describe('plugin SDK pages', () => {
  it('round-trips a browser callback only when the host advertises support', async () => {
    const pages: PluginPages = { dashboard: { status: (_params, context) => context.browser({ action: 'status', site: 'forum' }) } }
    const old = pageHarness(pages)
    await old.hello()
    old.call('page', { page: 'dashboard', method: 'status', params: null })
    await old.tick()
    expect(old.messages.at(-1)).toMatchObject({ type: 'error', error: { message: expect.stringContaining('升级 Antumi') } })
    const h = pageHarness(pages)
    await h.hello(['browser-sessions'])
    h.call('page', { page: 'dashboard', method: 'status', params: null })
    await h.tick()
    expect(h.messages.at(-1)).toMatchObject({ type: 'browser', request: { action: 'status', site: 'forum' } })
    const callback = h.messages.at(-1)
    if (callback?.type !== 'browser') throw new Error('missing browser callback')
    h.input.write(`${JSON.stringify({ type: 'browserResult', id: callback.id, result: { connected: true } })}\n`)
    await h.tick()
    expect(h.messages.at(-1)).toMatchObject({ type: 'result', result: { result: { connected: true } } })
  })
  it('sends a binary body only to a host that decodes it', async () => {
    const upload = { action: 'request' as const, site: 'forum', path: '/uploads.json', method: 'POST' as const, bodyEncoding: 'base64' as const, body: 'AAEC' }
    const pages: PluginPages = { dashboard: { upload: (_params, context) => context.browser(upload) } }
    const old = pageHarness(pages)
    await old.hello(['browser-sessions'])
    old.call('page', { page: 'dashboard', method: 'upload', params: null })
    await old.tick()
    expect(old.messages.at(-1)).toMatchObject({ type: 'error', error: { message: expect.stringContaining('上传文件') } })
    const h = pageHarness(pages)
    await h.hello(['browser-sessions', 'browser-binary'])
    h.call('page', { page: 'dashboard', method: 'upload', params: null })
    await h.tick()
    expect(h.messages.at(-1)).toMatchObject({ type: 'browser', request: { bodyEncoding: 'base64', body: 'AAEC' } })
  })

  it('handshakes pages alone and permits just one operation', async () => {
    const h = pageHarness({ dashboard: { echo: (params) => params } })
    await h.hello()
    expect(h.messages[0]).toMatchObject({ result: { sources: [], pages: ['dashboard'] } })
    h.call('page', { page: 'dashboard', method: 'echo', params: { ok: true } })
    await h.tick()
    expect(h.messages[1]).toEqual({ type: 'result', id: 'page', result: { result: { ok: true } } })
    h.call('page', { page: 'dashboard', method: 'echo', params: null })
    await h.tick()
    expect(h.messages[2]).toMatchObject({ type: 'error' })
  })

  it.each([['missing', 'echo'], ['dashboard', 'missing'], ['dashboard', 'constructor'], ['dashboard', 'toString'], ['constructor', 'echo']])('refuses unknown or inherited handlers %s.%s', async (page, method) => {
    const h = pageHarness({ dashboard: { echo: (params) => params } })
    await h.hello()
    h.call('page', { page, method, params: null })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { code: 'not-found' } })
  })

  it.each([new Error('Readable page failure'), new SourceError('not-found', 'Readable page failure')])('passes page errors through', async (error) => {
    const h = pageHarness({ dashboard: { fail: () => { throw error } } })
    await h.hello()
    h.call('page', { page: 'dashboard', method: 'fail', params: null })
    await h.tick()
    expect(h.messages[1]).toMatchObject({ type: 'error', error: { message: 'Readable page failure' } })
  })

  it('requires exact page registrations', () => {
    expect(() => runPlugin({ manifest: pageManifest })).toThrow('pages must match')
    expect(() => runPlugin({ manifest: pageManifest, pages: { other: {} } })).toThrow('pages must match')
    expect(() => runPlugin({ manifest: pageManifest, pages: { dashboard: {}, extra: {} } })).toThrow('pages must match')
  })

  it('aborts a page after 30 seconds and when the host stops', async () => {
    let signal: AbortSignal | undefined
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const h = pageHarness({ dashboard: { wait: (_params, context) => { signal = context.signal; return new Promise(() => {}) } } })
    await h.hello()
    h.call('page', { page: 'dashboard', method: 'wait', params: null })
    await h.tick()
    expect(timeout).toHaveBeenCalledWith(30_000)
    h.runtime.close()
    expect(signal?.aborted).toBe(true)
  })
})
