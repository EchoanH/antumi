import { useEffect, useId, useRef, useState } from 'react'
import type { AgentProfileFields } from '@antumi/protocol'
import {
  MAX_AGENT_PROFILE_MARKDOWN_BYTES,
  parseAgentProfileMarkdown,
  type AgentProfileMarkdownWarning
} from '../agent-profile-markdown'
import { useOccludesBrowser } from '../browser-occlusion'
import { useCore } from '../core-store'
import { useInstalledAgents } from '../installed-agents'
import { usePreferences } from '../preferences'
import { t } from '../i18n'
import { CloseIcon, DocumentIcon } from './icons'

export type ImportedAgentMarkdown = {
  fields: AgentProfileFields
  sourceName: string | null
  warnings: readonly AgentProfileMarkdownWarning[]
}

export function AgentProfileMarkdownDialog({ onImported, onClose }: {
  onImported: (result: ImportedAgentMarkdown) => void
  onClose: () => void
}) {
  useOccludesBrowser()
  const dialog = useRef<HTMLDialogElement>(null)
  const file = useRef<HTMLInputElement>(null)
  const textarea = useRef<HTMLTextAreaElement>(null)
  // Cancels stale async File.text() callbacks if the user picks another file or edits manually.
  const readSeq = useRef(0)
  const titleId = useId()
  const descriptionId = useId()
  const inputId = useId()
  const installed = useInstalledAgents()
  const skillRepos = useCore((state) => state.skillRepos)
  const mcpServers = useCore((state) => state.mcpServers)
  const defaultProviders = usePreferences((state) => state.defaultProviders)

  const [text, setText] = useState('')
  const [filename, setFilename] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    // Focus after showModal(), which otherwise places focus on the header close button.
    textarea.current?.focus()
    return () => {
      readSeq.current++
      element?.close()
    }
  }, [])

  const close = () => {
    readSeq.current++
    dialog.current?.close()
    onClose()
  }

  const pickFile = (picked: File | undefined) => {
    if (!picked) return
    const seq = ++readSeq.current
    if (picked.size > MAX_AGENT_PROFILE_MARKDOWN_BYTES) {
      setError(t('AgentMarkdown.tooLarge'))
      return
    }
    void picked.text().then((content) => {
      if (readSeq.current !== seq) return
      setText(content)
      setFilename(picked.name)
      setError(null)
    }).catch(() => {
      if (readSeq.current !== seq) return
      setError(t('AgentMarkdown.readFailed'))
    })
  }

  const submit = () => {
    const parsed = parseAgentProfileMarkdown(text, {
      filename,
      installed,
      skillRepos,
      mcpServers: mcpServers.map((server) => server.name),
      defaultProviders
    })
    if (!parsed.ok) {
      setError(t(parsed.error === 'too-large' ? 'AgentMarkdown.tooLarge' : 'AgentMarkdown.empty'))
      return
    }
    readSeq.current++
    dialog.current?.close()
    onImported({ fields: parsed.fields, sourceName: parsed.sourceName, warnings: parsed.warnings })
  }

  return (
    <dialog
      ref={dialog}
      className="modal agent-markdown-dialog"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => { event.preventDefault(); close() }}
      onClick={(event) => { if (event.target === event.currentTarget) close() }}
    >
      <div className="modal-body">
        <header className="modal-header">
          <h2 id={titleId}>{t('AgentMarkdown.importTitle')}</h2>
          <button type="button" className="icon-button modal-close" aria-label={t('BackdropPicker.close')} onClick={close}><CloseIcon /></button>
        </header>
        <div className="agent-markdown-body">
          <p id={descriptionId} className="agent-template-dialog-description muted">{t('AgentMarkdown.importHint')}</p>
          <div className="agent-markdown-file-row">
            <button type="button" className="button" onClick={() => file.current?.click()}><DocumentIcon />{t('AgentMarkdown.pickFile')}</button>
            <input
              ref={file}
              type="file"
              accept=".md,.markdown,text/markdown"
              hidden
              onChange={(event) => {
                const picked = event.target.files?.[0]
                event.target.value = ''
                pickFile(picked)
              }}
            />
            {filename && <span className="agent-markdown-filename muted">{filename}</span>}
          </div>
          <div className="squad-field">
            <label htmlFor={inputId}>{t('AgentMarkdown.contentLabel')}</label>
            <textarea
              ref={textarea}
              id={inputId}
              className="input mono agent-markdown-textarea"
              rows={12}
              spellCheck={false}
              value={text}
              placeholder={t('AgentMarkdown.placeholder')}
              onPaste={(event) => {
                const target = event.currentTarget
                if (filename && target.selectionStart === 0 && target.selectionEnd === target.value.length) {
                  setFilename(null)
                }
              }}
              onChange={(event) => {
                readSeq.current++
                const next = event.target.value
                setText(next)
                if (!next.trim()) setFilename(null)
                if (error) setError(null)
              }}
            />
          </div>
          {error && <p className="modal-error" role="alert">{error}</p>}
        </div>
        <footer className="modal-footer">
          <button type="button" className="button ghost" onClick={close}>{t('ChatCommandSettings.cancel')}</button>
          <button type="button" className="button primary" disabled={!text.trim() || Boolean(error)} onClick={submit}>{t('AgentMarkdown.importConfirm')}</button>
        </footer>
      </div>
    </dialog>
  )
}
