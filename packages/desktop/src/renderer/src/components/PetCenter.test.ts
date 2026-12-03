import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CodexPetManifest } from '@antumi/protocol'
import { setLocale } from '../i18n'
import { BUILTIN_PET } from '../pet-library'
import { DEFAULT_PREFERENCES, usePreferences } from '../preferences'
import { PetCreationGuide } from './PetCreationGuide'
import { PetDetailModal } from './PetDetailModal'
import { PetSettings } from './PetSettings'
import { petSkin } from './PetSprite'

const codexManifest = CodexPetManifest.parse({
  id: 'rem--l1',
  version: '1.0.0',
  name: { zh: 'Rem', en: 'Rem' },
  description: { zh: 'A cute Rem pet', en: 'A cute Rem pet' },
  format: 'codex',
  source: 'codex',
  spriteVersion: 1,
  codex: { columns: 8, rows: 9, frameWidth: 192, frameHeight: 208, spriteVersion: 1 },
  assets: { 'spritesheet.webp': { size: 1234, sha256: 'a'.repeat(64) } }
})

beforeEach(() => {
  setLocale('zh-CN')
  usePreferences.setState({ ...DEFAULT_PREFERENCES }, true)
})

afterEach(() => {
  vi.unstubAllGlobals()
  setLocale('zh-CN')
})

describe('Pet Center and dual-format skin integration', () => {
  it('renders Pet Center tabs alongside Stage 1 settings without regressions', () => {
    vi.stubGlobal('window', { antumi: { desktopPetSync: () => Promise.resolve() } })
    const html = renderToStaticMarkup(createElement(PetSettings))
    expect(html).toContain('官方宠物')
    expect(html).toContain('我的宠物')
    expect(html).toContain('社区宠物')
    expect(html).toContain('创作与导入指南')
    expect(html).toContain('运行模式')
    expect(html).toContain('工作状态面板（HUD）')
    expect(html).toContain('权限与请求气泡')
    expect(html).toContain('勿扰模式')
  })

  it('builds a unified PetSkin for both Antumi native and Codex V1/V2 resources', () => {
    const nativeSkin = petSkin(BUILTIN_PET, 96)
    expect(nativeSkin.id).toBe('clay')
    expect(nativeSkin.width).toBe(96)
    const nativeHtml = renderToStaticMarkup(
      createElement('div', null, nativeSkin.render({ pose: 'running', walking: false, facing: 1, lookX: 0, lookY: 0, reduced: false }))
    )
    expect(nativeHtml).toContain('pet-art')

    const codexSkin = petSkin({ format: 'codex', manifest: codexManifest, spritesheet: 'blob:rem' }, 96)
    expect(codexSkin.id).toBe('rem--l1')
    expect(codexSkin.width).toBe(96)
    expect(codexSkin.head).toBeDefined()
    const codexHtml = renderToStaticMarkup(
      createElement('div', null, codexSkin.render({ pose: 'running', walking: false, facing: 1, lookX: 0, lookY: 0, reduced: false }))
    )
    expect(codexHtml).toContain('data-codex-state="running"')
    expect(codexHtml).toContain('blob:rem')

    const codexWalkLeft = renderToStaticMarkup(
      createElement('div', null, codexSkin.render({ pose: 'idle', walking: true, facing: -1, lookX: 0, lookY: 0, reduced: false }))
    )
    expect(codexWalkLeft).toContain('data-codex-state="running-left"')
    expect(codexWalkLeft).toContain('scaleX(-1)')
  })

  it('separates native and Codex creation guides clearly', () => {
    const html = renderToStaticMarkup(createElement(PetCreationGuide))
    expect(html).toContain('Antumi 原生宠物创作指南')
    expect(html).toContain('Codex Pet 导入与创作说明')
    expect(html).toContain('poses.webp')
  })

  it('renders PetDetailModal without fabricating missing license metadata', () => {
    const html = renderToStaticMarkup(
      createElement(PetDetailModal, {
        target: {
          kind: 'community',
          entry: {
            slug: 'sakiko-pixel-pet',
            id: 'sakiko-pixel-pet',
            displayName: 'Sakiko Togawa',
            description: 'Nine animations and sixteen look directions.',
            kind: 'creature',
            vibes: ['calm'],
            tags: ['pixel'],
            author: 'ppepperkok-hue',
            authorAvatarUrl: null,
            license: null,
            spriteVersion: 2,
            spritesheetUrl: 'https://assets.petdex.dev/pets/sakiko-pixel-pet-a822963c7d6f/sprite.webp',
            petJsonUrl: 'https://assets.petdex.dev/pets/sakiko-pixel-pet-a822963c7d6f/petjson.json',
            zipUrl: 'https://assets.petdex.dev/pets/sakiko-pixel-pet-a822963c7d6f/zip.zip',
            pageUrl: 'https://petdex.dev/pets/sakiko-pixel-pet',
            dominantColor: null,
            dexNumber: 1,
            installCount: 100,
            likeCount: 10,
            approvedAt: null
          }
        },
        selectedId: 'clay',
        installedEntry: undefined,
        download: undefined,
        busy: false,
        error: null,
        onClose: () => {},
        onUse: () => {},
        onInstall: () => {},
        onCancelDownload: () => {}
      })
    )
    expect(html).toContain('Sakiko Togawa')
    expect(html).toContain('Codex V2')
    expect(html).toContain('ppepperkok-hue')
    expect(html).toContain('未声明')
  })

  it('never mistakes a community pet whose slug is clay for the built-in pet', () => {
    const html = renderToStaticMarkup(
      createElement(PetDetailModal, {
        target: {
          kind: 'community',
          entry: {
            slug: 'clay',
            id: 'clay',
            displayName: 'Community Clay',
            description: 'Community mascot named clay',
            kind: 'character',
            vibes: [],
            tags: [],
            author: 'someone',
            authorAvatarUrl: null,
            license: null,
            spriteVersion: 1,
            spritesheetUrl: 'https://assets.petdex.dev/pets/clay/sprite.webp',
            petJsonUrl: null,
            zipUrl: null,
            pageUrl: 'https://petdex.dev/pets/clay',
            dominantColor: null,
            dexNumber: null,
            installCount: null,
            likeCount: null,
            approvedAt: null
          }
        },
        selectedId: 'clay',
        installedEntry: undefined,
        download: undefined,
        busy: false,
        error: null,
        onClose: () => {},
        onUse: () => {},
        onInstall: () => {},
        onCancelDownload: () => {}
      })
    )
    expect(html).toContain('安装并使用')
    expect(html).not.toContain('使用中')
  })
})
