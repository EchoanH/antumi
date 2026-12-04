import { useEffect, useState } from 'react'
import { ActivityIndicator, Alert, AppState, Linking, StyleSheet, Switch, Text, View } from 'react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { BatteryCharging, Bell, Download, Fingerprint, Info, Laptop, LogOut, RefreshCw, Shield, Wifi, WifiOff } from 'lucide-react-native'
import { androidNotices, backgroundService, computerNotices } from '../android-connection'
import { apkUpdatesAvailable, openApkUpdate } from '../apk-update'
import { ListGroup, ListRow, Muted, Screen } from '../components/ui'
import { t } from '../i18n'
import { pop, reset, useNavigation } from '../navigation'
import { computerOf, connect, disconnect, forget, pushTurnedOff, pushTurnedOn, setBackgroundConnection, setConversationAlerts, setLock, setOfflineAlerts, setOfflineRecovery, startBackgroundConnection, useSession } from '../session'
import { quotaNotices, openAppSettings, pushAvailable, startPush, usePush, type PushState } from '../push'
import { radius, type, useTheme } from '../theme'
import { checkNow, currentVersion, useUpdate } from '../updates'
import { updateFailure } from '../update-failure'

function RowIcon({ icon: Icon, tone = 'plain' }: { icon: typeof Info; tone?: 'plain' | 'danger' | 'accent' }) {
  const theme = useTheme()
  const color = tone === 'danger' ? theme.danger : tone === 'accent' ? theme.accent : theme.text
  const background = tone === 'danger' ? theme.dangerSoft : tone === 'accent' ? theme.accentSoft : theme.raised
  return <View style={[styles.icon, { backgroundColor: background }]}><Icon size={18} color={color} strokeWidth={1.9} /></View>
}

function pushText(state: PushState, refused: string | null): string {
  if (refused) return refused
  switch (state.kind) {
    case 'off': return t('pushOff')
    case 'pending': return t('pushPending')
    case 'on': return t('pushOn')
    case 'unsupported': return t('pushUnsupported')
    case 'failed': return state.reason === 'ACTION_REQUIRED' ? t('pushActionRequired') : t('pushFailed', { reason: state.reason })
  }
}

// Push notifications through the phone's UnifiedPush app, for whichever computer is connected.
function PushGroup() {
  const theme = useTheme()
  const state = usePush((s) => s.state)
  const [refused, setRefused] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const turn = async (on: boolean) => {
    setBusy(true)
    setRefused(null)
    try {
      if (!on) return await pushTurnedOff()
      const why = await startPush()
      if (why === 'no-distributor') setRefused(t('pushNoDistributor'))
      else if (why === 'denied') setRefused(t('pushDenied'))
      else if (why === null) await pushTurnedOn()
    } finally {
      setBusy(false)
    }
  }
  const on = state.kind !== 'off'
  return (
    <ListGroup title={t('notifications')}>
      <ListRow leading={<RowIcon icon={Bell} />} title={t('pushTitle')} subtitle={pushText(state, refused)} subtitleLines={4} chevron={false}
        trailing={<Switch value={on} disabled={busy} onValueChange={(value) => void turn(value)} trackColor={{ true: theme.accent, false: theme.sunken }} thumbColor="#FFFFFF" />} />
      {on ? <ListRow leading={<RowIcon icon={BatteryCharging} />} title={t('pushBackground')} subtitle={t('pushBackgroundHint')} subtitleLines={4} onPress={openAppSettings} /> : null}
    </ListGroup>
  )
}

export function SettingsScreen({ app }: { app: boolean }) {
  const theme = useTheme()
  const [quota, setQuota] = useState(quotaNotices.enabled)
  const settings = useSession((s) => s.settings)
  const status = useSession((s) => s.status)
  const background = useSession((s) => s.backgroundState)
  const pushState = usePush((s) => s.state)
  const current = useSession(computerOf)
  const computer = app ? null : current
  const backgroundText = background === 'running' ? t('backgroundRunning') : background === 'starting' ? t('backgroundStarting')
    : background === 'failed' ? t('backgroundFailed') : t('backgroundStopped')
  const [lockable, setLockable] = useState<boolean | null>(null)
  const [noticesAllowed, setNoticesAllowed] = useState<boolean | null>(null)
  const [offlineAllowed, setOfflineAllowed] = useState<boolean | null>(null)
  const [quotaAllowed, setQuotaAllowed] = useState<boolean | null>(null)
  const [checked, setChecked] = useState<null | 'checking' | 'none' | { failure: string }>(null)
  // One the daily check found shows here before anything is checked by hand.
  const found = useUpdate((s) => s.found)
  useEffect(() => {
    void Promise.all([LocalAuthentication.hasHardwareAsync(), LocalAuthentication.getEnrolledLevelAsync()])
      .then(([hardware, level]) => setLockable(hardware && level !== LocalAuthentication.SecurityLevel.NONE))
  }, [])
  useEffect(() => {
    if (!androidNotices.available) return
    const checkPermission = () => {
      void androidNotices.allowed().then(setNoticesAllowed, () => setNoticesAllowed(false))
      if (quotaNotices.available) void quotaNotices.allowed().then(setQuotaAllowed, () => setQuotaAllowed(false))
    }
    checkPermission()
    const resumed = AppState.addEventListener('change', (state) => { if (state === 'active') checkPermission() })
    return () => resumed.remove()
  }, [])
  useEffect(() => {
    if (!computerNotices.available) return
    const checkPermission = () => void computerNotices.allowed().then(setOfflineAllowed, () => setOfflineAllowed(false))
    checkPermission()
    const resumed = AppState.addEventListener('change', (state) => { if (state === 'active') checkPermission() })
    return () => resumed.remove()
  }, [])
  const toggleNotices = (enabled: boolean) => {
    void setConversationAlerts(enabled)
    if (enabled) void androidNotices.allowed(true).then(setNoticesAllowed, () => setNoticesAllowed(false))
  }
  const toggleOffline = (enabled: boolean) => {
    void setOfflineAlerts(enabled)
    if (enabled) void computerNotices.allowed(true).then(setOfflineAllowed, () => setOfflineAllowed(false))
  }
  const check = async () => {
    setChecked('checking')
    try {
      setChecked(await checkNow() ? null : 'none')
    } catch (error) {
      setChecked({ failure: updateFailure(error, 'updateFailed') })
    }
  }
  const unpair = () => {
    if (!computer) return
    Alert.alert(t('forget'), t('forgetConfirm', { name: computer.name }), [
      { text: t('back'), style: 'cancel' },
      { text: t('forget'), style: 'destructive', onPress: () => {
        const route = useNavigation.getState().stack.at(-1)
        void forget(computer.key).then(() => {
          if (!useSession.getState().current && useNavigation.getState().stack.at(-1) === route) reset({ name: 'computers' })
        })
      } }
    ])
  }
  const updateText = checked === 'checking' ? null : checked && typeof checked === 'object' ? checked.failure
    : found ? t('updateAvailable', { version: found.version }) : checked === 'none' ? t('upToDate') : null
  return (
    <Screen large title={t('settings')} onBack={() => pop()} linkBanner={!app}>
      <ListGroup title={t('security')}>
        <ListRow leading={<RowIcon icon={Fingerprint} />} title={t('lockOnOpen')} subtitle={lockable === false ? t('lockUnavailable') : null} subtitleLines={3} chevron={false}
          trailing={<Switch value={settings.lock} disabled={!lockable} onValueChange={(lock) => void setLock(lock)} trackColor={{ true: theme.accent, false: theme.sunken }} thumbColor="#FFFFFF" />} />
      </ListGroup>
      {pushAvailable() ? <PushGroup /> : null}
      {backgroundService.available ? (
        <ListGroup>
          <ListRow leading={<RowIcon icon={Wifi} />} title={t('backgroundConnection')} subtitle={settings.backgroundConnection ? backgroundText : null} chevron={false}
            trailing={<Switch accessibilityLabel={t('backgroundConnection')} value={settings.backgroundConnection} onValueChange={(enabled) => void setBackgroundConnection(enabled)} trackColor={{ true: theme.accent, false: theme.sunken }} />} />
          {settings.backgroundConnection && current && !current.paused && (background === 'stopped' || background === 'failed') ? (
            <ListRow title={t('startBackground')} onPress={startBackgroundConnection} chevron={false} />
          ) : null}
        </ListGroup>
      ) : null}
      {androidNotices.available ? (
        <ListGroup>
          <ListRow leading={<RowIcon icon={Bell} />} title={t('conversationAlerts')}
            subtitle={!settings.conversationAlerts ? null : noticesAllowed === false ? t('noticesBlocked') : pushState.kind === 'on' && pushState.computerKey === current?.key ? t('alertsByPush') : null} chevron={false}
            trailing={<Switch accessibilityLabel={t('conversationAlerts')} value={settings.conversationAlerts} onValueChange={toggleNotices} trackColor={{ true: theme.accent, false: theme.sunken }} />} />
          {quotaNotices.available && <ListRow leading={<RowIcon icon={Bell} />} title={t('quotaAlerts')} subtitle={quota && quotaAllowed === false ? t('noticesBlocked') : null} chevron={false}
            trailing={<Switch accessibilityLabel={t('quotaAlerts')} value={quota} onValueChange={(enabled) => {
              quotaNotices.set(enabled)
              setQuota(enabled)
              if (enabled) void quotaNotices.allowed(true).then(setQuotaAllowed, () => setQuotaAllowed(false))
              void pushTurnedOn().catch(() => Alert.alert(t('pushTitle'), t('settingsSaveFailed')))
            }} />} />}
          {((settings.conversationAlerts && noticesAllowed === false) || (quota && quotaAllowed === false)) ? (
            <ListRow title={t('systemNotificationSettings')} onPress={() => void Linking.openSettings()} />
          ) : null}
        </ListGroup>
      ) : null}
      {computerNotices.available && computer ? (
        <ListGroup>
          <ListRow leading={<RowIcon icon={WifiOff} />} title={t('offlineAlerts')}
            subtitle={computer.offlineAlerts ? t('offlineAlertsLocal') : null} subtitleLines={3} chevron={false}
            trailing={<Switch accessibilityLabel={t('offlineAlerts')} value={Boolean(computer.offlineAlerts)} onValueChange={toggleOffline} trackColor={{ true: theme.accent, false: theme.sunken }} />} />
          {computer.offlineAlerts ? (
            <ListRow leading={<RowIcon icon={Bell} />} title={t('offlineRecoveryAlerts')} chevron={false}
              trailing={<Switch accessibilityLabel={t('offlineRecoveryAlerts')} value={Boolean(computer.offlineRecovery)} onValueChange={(enabled) => void setOfflineRecovery(enabled)} trackColor={{ true: theme.accent, false: theme.sunken }} />} />
          ) : null}
          {computer.offlineAlerts && offlineAllowed === false ? (
            <>
              <ListRow title={t('offlineNoticesBlocked')} subtitleLines={3} chevron={false} />
              <ListRow title={t('systemNotificationSettings')} onPress={() => void Linking.openSettings()} />
            </>
          ) : null}
        </ListGroup>
      ) : null}
      {computer ? (
        <ListGroup title={t('thisComputer')}>
          <ListRow leading={<RowIcon icon={Laptop} />} title={computer.name} subtitle={computer.hosts.join(' · ')} chevron={false} />
          <ListRow leading={<RowIcon icon={Shield} />} title={t('access')} chevron={false}
            trailing={<Text style={[type.secondary, { color: theme.textMuted }]}>{computer.access === 'operate' ? t('accessOperate') : t('accessView')}</Text>} />
          {status === 'revoked' ? null : status === 'disconnected' ? (
            <ListRow leading={<RowIcon icon={Wifi} />} title={t('reconnect')} onPress={() => void connect(computer.key)} chevron={false} />
          ) : (
            <ListRow leading={<RowIcon icon={WifiOff} />} title={t('disconnect')} onPress={() => void disconnect()} chevron={false} />
          )}
          <ListRow leading={<RowIcon icon={LogOut} tone="danger" />} title={t('forget')} chevron={false} onPress={unpair} />
        </ListGroup>
      ) : null}
      <ListGroup title={t('about')}>
        <ListRow leading={<RowIcon icon={Info} />} title={t('appName')} chevron={false} trailing={<Text style={[type.secondary, { color: theme.textMuted }]}>{currentVersion()}</Text>} />
        <ListRow leading={<RowIcon icon={RefreshCw} />} title={t('checkUpdate')} subtitle={updateText} subtitleLines={3} chevron={false}
          trailing={checked === 'checking' ? <ActivityIndicator color={theme.textMuted} /> : null} onPress={checked === 'checking' ? undefined : () => void check()} />
        {found ? (
          <ListRow leading={<RowIcon icon={Download} tone="accent" />} title={t(apkUpdatesAvailable ? 'updateNow' : 'download')} subtitle={found.version} onPress={() => openApkUpdate(found)} />
        ) : null}
      </ListGroup>
      <Muted center>{t('settingsFooter')}</Muted>
    </Screen>
  )
}

const styles = StyleSheet.create({
  icon: { width: 32, height: 32, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center' }
})
