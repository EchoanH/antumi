import { requireOptionalNativeModule, type NativeModule } from 'expo'
import { PermissionsAndroid, Platform } from 'react-native'
import type { ConversationAlert, WorkFailureNotice } from '@antumi/protocol'
import type { ConversationNoticeTarget, NotificationTarget, TaskReviewTarget } from './conversation-notifications'
import { t } from './i18n'

type ServiceEvent = { owner: number; type: 'started' | 'failed' | 'stopped' | 'network' }
type Events = {
  timer: (event: { id: number }) => void
  connectionService: (event: ServiceEvent) => void
  conversationNoticeTapped: () => void
}

declare class AntumiAndroidModule extends NativeModule<Events> {
  scheduleTimer(id: number, delay: number): void
  cancelTimer(id: number): void
  startConnection(owner: number, channel: string, title: string, body: string): Promise<boolean>
  stopConnection(owner: number): Promise<void>
  canNotify(channel: string): Promise<boolean>
  showNotice(computer: string, pairedAt: number, conversation: string, channel: string, title: string, body: string): Promise<void>
  showFailureNotice(computer: string, pairedAt: number, conversation: string, channel: string, body: string, id: string): Promise<void>
  showTaskReview(computer: string, pairedAt: number, task: string, channel: string, id: string): Promise<void>
  clearNotices(computer: string, conversation: string): Promise<void>
  takeNotice(): Promise<NotificationTarget | null>
}

const native = Platform.OS === 'android' ? requireOptionalNativeModule<AntumiAndroidModule>('AntumiAndroid') : null
const timers = new Map<number, () => void>()
let nextTimer = 0
native?.addListener('timer', ({ id }) => {
  const callback = timers.get(id)
  timers.delete(id)
  callback?.()
})

// RN's JavaTimerManager pauses when the Activity leaves the foreground.
export function scheduleLink(callback: () => void, delay: number): () => void {
  if (!native) {
    const timeout = setTimeout(callback, delay)
    return () => clearTimeout(timeout)
  }
  const id = ++nextTimer
  timers.set(id, callback)
  native.scheduleTimer(id, delay)
  return () => { if (timers.delete(id)) native.cancelTimer(id) }
}

export const backgroundService = {
  available: native !== null,
  start: (owner: number) => native?.startConnection(owner, t('backgroundConnection'), t('appName'), t('backgroundServiceBody')) ?? Promise.resolve(false),
  stop: (owner: number) => { void native?.stopConnection(owner).catch(() => {}) },
  listen: (onEvent: (event: ServiceEvent) => void) => native?.addListener('connectionService', onEvent)
}

const noticeText = { waiting: 'noticeWaiting', crashed: 'noticeCrashed', finished: 'noticeFinished', finishedAsking: 'noticeFinishedAsking' } as const
export const androidNotices = {
  available: Boolean(native?.canNotify),
  async allowed(request = false): Promise<boolean> {
    if (!native?.canNotify) return false
    if (request && Number(Platform.Version) >= 33) {
      const permission = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
      if (!await PermissionsAndroid.check(permission)) await PermissionsAndroid.request(permission)
    }
    return native.canNotify(t('conversationAlerts'))
  },
  show(target: ConversationNoticeTarget, alert: ConversationAlert, title: string): void {
    void native?.showNotice?.(target.computer, target.pairedAt, target.conversation, t('conversationAlerts'), title.slice(0, 200) || t('appName'), t(noticeText[alert])).catch(() => {})
  },
  showFailure(target: ConversationNoticeTarget, notice: WorkFailureNotice): void {
    const failure = t(notice.kind === 'member' ? 'noticeMemberFailed' : 'noticeTurnFailed')
    const reason = notice.reason === 'model-unavailable' ? t('noticeModelUnavailable') : notice.reason === 'credentials-invalid' ? t('noticeCredentialsInvalid') : ''
    const body = reason ? `${failure} · ${reason}` : failure
    void native?.showFailureNotice?.(target.computer, target.pairedAt, target.conversation, t('conversationAlerts'), body, notice.id).catch(() => {})
  },
  showTaskReview(target: TaskReviewTarget, id: string): void {
    void native?.showTaskReview?.(target.computer, target.pairedAt, target.task, t('conversationAlerts'), id).catch(() => {})
  },
  clear(computer = '', conversation = ''): void {
    void native?.clearNotices?.(computer, conversation).catch(() => {})
  },
  take: () => native?.takeNotice?.() ?? Promise.resolve(null),
  listen: (onTap: () => void) => native?.addListener('conversationNoticeTapped', onTap)
}
