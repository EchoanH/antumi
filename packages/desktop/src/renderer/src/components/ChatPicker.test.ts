import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, describe, expect, it } from 'vitest'
import { setLocale } from '../i18n'
import { ChatModelMenu, type ModelOption } from './ChatPicker'

const opus: ModelOption = {
  value: 'opus',
  label: 'Claude Opus',
  description: 'Deep reasoning model',
  efforts: [
    { value: 'low', label: '低' },
    { value: 'medium', label: '中' },
    { value: 'high', label: '高' }
  ]
}
const sonnet: ModelOption = {
  value: 'sonnet',
  label: 'Claude Sonnet',
  description: 'Balanced model',
  efforts: []
}
const models: ModelOption[] = [opus, sonnet]

beforeEach(() => setLocale('zh-CN'))

describe('ChatModelMenu', () => {
  it('wraps the model list in its own scroll container and renders efforts as a sibling footer outside it', () => {
    const html = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: 'opus',
      effort: 'high',
      switching: null,
      efforts: opus.efforts,
      onPickModel: () => {},
      onEffort: () => {}
    }))

    expect(html).toContain('<div class="chat-picker-scroll" data-menu-scroll="">')
    expect(html).toContain('Claude Opus')
    expect(html).toContain('Claude Sonnet')
    expect(html).toContain('</div><div class="chat-picker-efforts">')
    expect(html).toContain('aria-checked="true" class="chat-picker-chip">高</button>')
  })

  it('omits the effort footer when the active model offers no reasoning efforts', () => {
    const html = renderToStaticMarkup(createElement(ChatModelMenu, {
      models,
      model: 'sonnet',
      effort: null,
      switching: null,
      efforts: [],
      onPickModel: () => {},
      onEffort: () => {}
    }))

    expect(html).toContain('<div class="chat-picker-scroll" data-menu-scroll="">')
    expect(html).not.toContain('chat-picker-efforts')
  })
})
