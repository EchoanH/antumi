import { rmSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { QuickRequests } from './quick-request'
import { Rejection } from './rejection'

// As on Windows while the agent's process tree still holds the folder it ran in.
vi.mock('node:fs/promises', async (original) => ({
  ...await original<typeof import('node:fs/promises')>(),
  rm: vi.fn(async () => { throw Object.assign(new Error("EBUSY: resource busy or locked, rmdir 'antumi-quick-x'"), { code: 'EBUSY' }) })
}))

describe('quick requests', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
    vi.restoreAllMocks()
  })
  const quick = (answer: () => string) => new QuickRequests({
    catalog: async () => null,
    run: async (_command, cwd) => { dirs.push(cwd); return answer() }
  })

  it('keeps the answer when its scratch folder cannot be removed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await quick(() => JSON.stringify({ result: '缓存优化' })).ask('claude', 'summarize a title')).toEqual({ text: '缓存优化', model: null })
    expect(rm).toHaveBeenCalledWith(dirs[0], expect.objectContaining({ recursive: true, force: true, maxRetries: expect.any(Number) }))
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(dirs[0] ?? ''), expect.stringContaining('EBUSY'))
  })

  it('fails with the agent\'s own error, not the cleanup\'s', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const asked = quick(() => JSON.stringify({ is_error: true, result: 'model unavailable' })).ask('claude', 'summarize a title')
    await expect(asked).rejects.toBeInstanceOf(Rejection)
    await expect(asked).rejects.toThrow('model unavailable')
  })
})
