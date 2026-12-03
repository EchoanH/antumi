import { RpcError } from '@antumi/protocol'
import { ZodError } from 'zod'
import { t } from './i18n'

export function requestFailure(error: unknown): string {
  if (error instanceof ZodError) return t('incompatibleResponse')
  if (error instanceof RpcError) {
    switch (error.reason) {
      case 'mobile-folder-not-shared': return t('folderNotShared')
      case 'mobile-folder-unavailable': return t('folderUnavailable')
      case 'chat-request-gone': return t('requestGone')
      case 'task-conversation':
      case 'task-chat-needs-resume':
      case 'no-chat': return t('taskChatOpenFromTask')
    }
  }
  return t('error', { message: error instanceof Error ? error.message : String(error) })
}
