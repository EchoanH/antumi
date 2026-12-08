import { MAX_DISCUSSION_ROUNDS, type DiscussionFormat } from '@antumi/protocol'
import { t, tr } from '../i18n'
import { ChatPicker } from './ChatPicker'

// A review counts revisions rather than rounds; research runs in fixed steps and a free chat in
// none, with none to pick.
export function DiscussionRoundsPicker({ format, value, placement, disabled, onChange }: {
  format: DiscussionFormat
  value: number
  placement: 'above' | 'below'
  disabled: boolean
  onChange: (rounds: number) => void
}) {
  if (format === 'research' || format === 'free') return null
  const reviewing = format === 'review'
  return (
    <span className="discussion-draft-rounds">{tr(reviewing ? 'DiscussionDraft.upToRevisions' : 'DiscussionDraft.upToSummarizeEarlyWhenPositionsRemainUnchanged', { value1: <ChatPicker
      label={t('DiscussionDraft.maximumRounds')}
      value={String(value)}
      placeholder={t('DiscussionDraft.rounds', { rounds: value })}
      placement={placement}
      disabled={disabled}
      options={Array.from({ length: MAX_DISCUSSION_ROUNDS }, (_, index) => ({ value: String(index + 1), label: reviewing ? t('DiscussionDraft.revisions', { value1: index + 1 }) : t('DiscussionDraft.rounds_823', { value1: index + 1 }) }))}
      onChange={(next) => onChange(Number(next))}
    /> })}</span>
  )
}
