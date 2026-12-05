import { useCallback, useState } from 'react'
import { formatTps, formatTtfb, shouldShowTurnPerformance, turnPerformance, type ChatItem } from '@antumi/protocol'
import { workedFor } from '../chat-tools'
import { t } from '../i18n'
import { ChevronDownIcon } from './icons'
import { Popover } from './Popover'

type TurnItem = Extract<ChatItem, { kind: 'turn' }>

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

export function TurnPerformance({ turn }: { turn: TurnItem }) {
  const [open, setOpen] = useState(false)
  const close = useCallback(() => setOpen(false), [])
  const perf = turnPerformance(turn)
  if (!shouldShowTurnPerformance(turn, perf)) return null
  const multiple = perf.requests.length > 1
  return (
    <span className="chat-turn-performance">
      <span className="chat-turn-metric"> · {t('ConversationChat.ttfb', { value: formatTurnTtfb(perf.ttfbMs) })}</span>
      <span className="chat-turn-metric"> · {t('ConversationChat.tps', { value: formatTurnTps(perf.tps) })}</span>
      {multiple && (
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
                  <div className="chat-turn-requests-title">{t('ConversationChat.modelRequestsLabel')}</div>
                  {perf.requests.map((request) => (
                    <div key={request.index} className="chat-turn-request-row">
                      <span className="chat-turn-request-name">{t('ConversationChat.modelRequestIndex', { index: request.index })}</span>
                      <span className="chat-turn-request-values">
                        {t('ConversationChat.ttfb', { value: formatTurnTtfb(request.ttfbMs) })}
                        {' · '}
                        {t('ConversationChat.tps', { value: formatTurnTps(request.tps) })}
                      </span>
                    </div>
                  ))}
                </div>
              </Popover>
            )}
          </span>
        </>
      )}
    </span>
  )
}
