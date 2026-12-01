import { useState } from 'react'
import { askConfirm } from '../confirm-dialog'
import { perform, useCore } from '../core-store'
import { t } from '../i18n'
import { reasonText } from '../labels'

export function DelegationDelivery({ id, callId }: { id: string; callId: string }) {
  const delivery = useCore((state) => state.conversations[id]?.delegationDelivery)
  const [busy, setBusy] = useState(false)
  if (!delivery?.callIds.includes(callId)) return null

  const uncertain = delivery.state === 'uncertain'
  const label = t(uncertain ? 'DelegationDelivery.markHandled' : 'DelegationDelivery.retry')
  const resolve = async () => {
    setBusy(true)
    try {
      if (uncertain && !await askConfirm({ message: t('DelegationDelivery.markHandledConfirm'), confirm: label })) return
      await perform((rpc) => rpc.call('conversations.resolveDelegationDelivery', {
        id, batchId: delivery.batchId, action: uncertain ? 'markHandled' : 'retry'
      }))
    } finally {
      setBusy(false)
    }
  }
  const reason = delivery.reason ? reasonText(delivery.reason, '') : ''
  return <div className="chat-delegation-actions">
    <span className="chat-delegation-error" role="status">{uncertain
      ? t('DelegationDelivery.uncertain')
      : `${t('DelegationDelivery.paused')} · ${reason || t('DelegationDelivery.failed')}`}</span>
    <button className="link-button" type="button" disabled={busy} onClick={() => void resolve()}>{label}</button>
  </div>
}
