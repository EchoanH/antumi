import { useCallback, useEffect, useRef, useState } from 'react'
import { agentDescriptor, formatTps, formatTtfb, turnPerformance, turnPerformanceVisibility, type AgentKind, type ChatItem } from '@antumi/protocol'
import { workedFor } from '../chat-tools'
import { t } from '../i18n'
import { ChevronDownIcon } from './icons'
import { Popover } from './Popover'

type TurnItem = Extract<ChatItem, { kind: 'turn' }>

const NARROW_ACTION_BAR_WIDTH = 680

export function formatTurnTtfb(ttfbMs: number | null): string {
  return formatTtfb(
    ttfbMs,
    workedFor,
    (seconds) => t('chatTools.s', { value1: seconds }),
    t('ConversationChat.noMetricData')
  )
}

export function formatTurnTps(tps: number | null): string {
  return formatTps(tps, t('ConversationChat.noMetricData'))
}

export function TurnPerformance({ turn, agent }: { turn: TurnItem; agent: AgentKind }) {
  const [open, setOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const rootRef = useRef<HTMLSpanElement>(null)
  const close = useCallback(() => setOpen(false), [])
  const capability = agentDescriptor(agent).capabilities.turnMetrics
  const perf = turnPerformance(turn)
  const { visible, showTtfb, showTps } = turnPerformanceVisibility(turn, capability, perf)

  useEffect(() => {
    const root = rootRef.current
    if (!visible || !root || typeof ResizeObserver === 'undefined') return
    const actions = root.closest<HTMLElement>('.chat-message-actions')
    if (!actions) {
      setCollapsed(false)
      return
    }
    const target = root.closest<HTMLElement>('.chat-view') ?? actions
    const update = () => {
      const width = target.clientWidth
      setCollapsed(width > 0 && width <= NARROW_ACTION_BAR_WIDTH)
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(target)
    return () => observer.disconnect()
  }, [visible])

  if (!visible) return null
  const multiple = perf.requests.length > 1
  const showTrigger = multiple || collapsed
  const summaryParts = [
    ...(showTtfb ? [t('ConversationChat.ttfb', { value: formatTurnTtfb(perf.ttfbMs) })] : []),
    ...(showTps ? [t('ConversationChat.tps', { value: formatTurnTps(perf.tps) })] : [])
  ]

  return (
    <span ref={rootRef} className="chat-turn-performance">
      {!collapsed && showTtfb && (
        <span className="chat-turn-metric"> · {t('ConversationChat.ttfb', { value: formatTurnTtfb(perf.ttfbMs) })}</span>
      )}
      {!collapsed && showTps && (
        <span className="chat-turn-metric"> · {t('ConversationChat.tps', { value: formatTurnTps(perf.tps) })}</span>
      )}
      {showTrigger && (
        <>
          <span className="chat-turn-metric-dot" aria-hidden="true"> · </span>
          <span className="menu-anchor chat-turn-requests-anchor">
            <button
              type="button"
              className="chat-turn-requests-button"
              aria-haspopup="dialog"
              aria-expanded={open}
              onClick={() => setOpen((current) => !current)}
            >
              {t('ConversationChat.modelRequests', { count: perf.requests.length })}
              <ChevronDownIcon />
            </button>
            {open && (
              <Popover label={t('ConversationChat.modelRequestsLabel')} onClose={close} side="above">
                <div className="chat-turn-requests-popover">
                  <div className="chat-turn-requests-title">
                    <span>{t('ConversationChat.modelRequestsLabel')}</span>
                    {collapsed && multiple && summaryParts.length > 0 && (
                      <span className="chat-turn-requests-summary">{summaryParts.join(' · ')}</span>
                    )}
                  </div>
                  {perf.requests.map((request) => {
                    const requestParts = [
                      ...(showTtfb ? [t('ConversationChat.ttfb', { value: formatTurnTtfb(request.ttfbMs) })] : []),
                      ...(showTps ? [t('ConversationChat.tps', { value: formatTurnTps(request.tps) })] : [])
                    ]
                    return (
                      <div key={request.index} className="chat-turn-request-row">
                        <span className="chat-turn-request-name">{t('ConversationChat.modelRequestIndex', { index: request.index })}</span>
                        <span className="chat-turn-request-values">{requestParts.join(' · ')}</span>
                      </div>
                    )
                  })}
                </div>
              </Popover>
            )}
          </span>
        </>
      )}
    </span>
  )
}
