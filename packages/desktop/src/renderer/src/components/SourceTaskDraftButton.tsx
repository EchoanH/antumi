import { useEffect, useId, useState } from 'react'
import type { SourceTaskDraft, TaskSource } from '@antumi/protocol'
import { perform, selectTask, setNewTaskOpen, useCore } from '../core-store'
import { t } from '../i18n'
import { agentLabel } from '../labels'
import { ChatMarkdown } from './ChatMarkdown'

export function SourceTaskDraftButton({ id, source, inline = false, blocked = false, started = false }: { id: string; source: TaskSource; inline?: boolean; blocked?: boolean; started?: boolean }) {
  const rpc = useCore((s) => s.rpc)
  const canStart = rpc?.features.includes('source-start-repair') ?? false
  const [starting, setStarting] = useState(false)
  const [planOpen, setPlanOpen] = useState(false)
  const planId = useId()
  const [draft, setDraft] = useState<SourceTaskDraft | null>(null)
  const linked = useCore((s) => Object.values(s.tasks).find((task) => task.sourceInvestigationConversationId === id))
  const imported = useCore((s) => Object.values(s.tasks).some((task) =>
    task.source?.provider === source.provider && task.source.instance === source.instance && task.source.key === source.key))
  useEffect(() => {
    setDraft(null)
    if (!rpc?.features.includes('source-task-drafts')) return
    let current = 0
    const load = () => {
      const request = ++current
      void rpc.call('sources.taskDraft', { id }).then((result) => {
        if (request === current) setDraft(result)
      }).catch(() => {
        if (request === current) setDraft(null)
      })
    }
    const stop = rpc.on('sources.autoInvestigationChanged', ({ run }) => {
      if (run?.id === id) load()
    })
    load()
    return () => { ++current; stop() }
  }, [id, rpc])
  if (!inline) {
    if (canStart || !draft || (imported && !linked?.sourceInvestigationOnly)) return null
    return <button type="button" className="link-button" onClick={() => editDraft(draft)}>{t('SourceTaskDraft.review')}</button>
  }
  if (!canStart) return null
  if (started && linked && !linked.sourceInvestigationOnly) {
    return <div className="chat-entry source-repair-entry">
      {linked.status === 'running' && <span className="muted">{t('SourceTaskDraft.running')}</span>}
      <button type="button" className="link-button" onClick={() => selectTask(linked.id, 'detail')}>{t('SourceFix.openTask')}</button>
    </div>
  }
  const configured = linked?.sourceInvestigationOnly ? null : linked
  const draftId = draft?.id ?? configured?.id
  if (!draftId || (imported && !linked) || (configured && configured.status !== 'pending')) return null
  const start = async () => {
    if (starting || blocked || !draftId) return
    setStarting(true)
    try { await perform((rpc) => rpc.call('sources.startRepair', { id, draftId })) }
    finally { setStarting(false) }
  }
  return <div className="chat-entry source-repair-entry">
    {starting ? <span role="status" className="muted">{t('SourceTaskDraft.starting')}</span> : <>
      <button type="button" className="button primary" disabled={blocked} onClick={() => void start()}>{t('SourceTaskDraft.start')}</button>
      {draft && <button type="button" className="button ghost" aria-controls={planId} aria-expanded={planOpen} onClick={() => setPlanOpen(!planOpen)}>{t('SourceTaskDraft.plan')}</button>}
      {linked && <button type="button" className="link-button" onClick={() => selectTask(linked.id, 'detail')}>{t('SourceFix.openTask')}</button>}
    </>}
    {draft && <div id={planId} className="source-repair-plan" hidden={!planOpen || starting}>
      <div className="muted">{agentLabel(draft.task.agent)} · {draft.task.repos.map(({ path }) => path).join(' · ')}</div>
      <ChatMarkdown text={draft.task.details} />
      <button type="button" className="link-button" onClick={() => editDraft(draft)}>{t('SourceTaskDraft.edit')}</button>
    </div>}
  </div>

  function editDraft(draft: SourceTaskDraft) {
    const { task } = draft
    setNewTaskOpen(true, {
      title: task.title, repos: task.repos.map(({ path }) => path), agent: task.agent,
      sourceDraft: { conversationId: id, source, draft }
    })
  }
}
