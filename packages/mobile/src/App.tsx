import { useEffect, useState } from 'react'
import { AppState, BackHandler, Linking, StyleSheet, Text, View } from 'react-native'
import { StatusBar } from 'expo-status-bar'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { Fingerprint } from 'lucide-react-native'
import * as LocalAuthentication from 'expo-local-authentication'
import { ApkUpdateSheet } from './components/apk-update-sheet'
import { QuotaScreen } from './components/quota'
import { Button } from './components/ui'
import { t } from './i18n'
import { decodeChatLink, decodePairingCode } from '@antumi/protocol'
import { pop, push, reset, useNavigation } from './navigation'
import { boot, openComputer, startNotificationRouting, unlock, useSession } from './session'
import { restoreStatusBar } from './status-bar'
import { checkDaily } from './updates'
import { useTheme } from './theme'
import { DelegationsScreen } from './screens/DelegationsScreen'
import { ChatScreen } from './screens/ChatScreen'
import { ComputersScreen } from './screens/ComputersScreen'
import { ConversationsScreen } from './screens/ConversationsScreen'
import { HandoffScreen } from './screens/HandoffScreen'
import { NewConversationScreen } from './screens/NewConversationScreen'
import { PairScreen } from './screens/PairScreen'
import { RoutineScreen } from './screens/RoutineScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { NewTaskScreen } from './screens/NewTaskScreen'
import { TaskScreen } from './screens/TaskScreen'
import { TasksScreen } from './screens/TasksScreen'

function CurrentScreen() {
  const route = useNavigation((state) => state.stack.at(-1)!)
  switch (route.name) {
    case 'computers': return <ComputersScreen />
    case 'pair': return <PairScreen key={route.link ?? ''} route={route} />
    case 'conversations': return <ConversationsScreen />
    case 'routine': return <RoutineScreen key={route.id} id={route.id} />
    case 'delegations': return <DelegationsScreen id={route.id} />
    case 'chat': return <ChatScreen id={route.id} />
    case 'handoff': return <HandoffScreen id={route.id} />
    case 'new': return <NewConversationScreen />
    case 'quota': return <QuotaScreen target={route.target} />
    case 'tasks': return <TasksScreen />
    case 'task': return <TaskScreen id={route.id} />
    case 'newTask': return <NewTaskScreen />
    case 'settings': return <SettingsScreen app={route.app ?? false} />
  }
}

function LockScreen() {
  const theme = useTheme()
  const [failed, setFailed] = useState(false)
  const ask = async () => {
    const result = await LocalAuthentication.authenticateAsync({ promptMessage: t('unlockReason') })
    restoreStatusBar()
    if (result.success) unlock()
    else setFailed(true)
  }
  useEffect(() => { void ask() }, [])
  return (
    <View style={[styles.lock, { backgroundColor: theme.bg }]}>
      <View style={[styles.lockIcon, { backgroundColor: theme.accentSoft }]}><Fingerprint size={34} color={theme.accent} strokeWidth={1.6} /></View>
      <Text style={[styles.lockTitle, { color: theme.text }]}>{t('appName')}</Text>
      {failed ? <Button label={t('unlock')} kind="primary" onPress={() => void ask()} /> : null}
    </View>
  )
}

export function App() {
  const ready = useSession((s) => s.ready)
  const locked = useSession((s) => s.locked)
  const theme = useTheme()
  useEffect(() => {
    let mounted = true
    let stopRouting: (() => void) | undefined
    // A pairing link tapped on the phone (antumi://pair?…) opens the app on it; a push tapped
    // (antumi://chat?…), on its conversation, when the computer it names is paired here.
    const opened = (url: string | null | undefined) => {
      if (!url) return
      if (decodePairingCode(url)) return push({ name: 'pair', link: url })
      const chat = decodeChatLink(url)
      if (chat && openComputer(chat.computer)) reset({ name: 'chat', id: chat.conversation })
    }
    void boot().then(async () => {
      if (!mounted) return
      if (useSession.getState().current) reset({ name: 'conversations' })
      opened(await Linking.getInitialURL())
      if (mounted) stopRouting = startNotificationRouting()
    })
    void checkDaily()
    const back = BackHandler.addEventListener('hardwareBackPress', pop)
    const links = Linking.addEventListener('url', ({ url }) => opened(url))
    const returned = AppState.addEventListener('change', (state) => { if (state === 'active') restoreStatusBar() })
    return () => {
      mounted = false
      stopRouting?.()
      back.remove()
      links.remove()
      returned.remove()
    }
  }, [])
  return (
    <SafeAreaProvider>
      <KeyboardProvider>
        <StatusBar style="auto" />
        <View style={[styles.app, { backgroundColor: theme.bg }]}>
          {!ready ? null : locked ? <LockScreen /> : <CurrentScreen />}
          {ready && !locked ? <ApkUpdateSheet /> : null}
        </View>
      </KeyboardProvider>
    </SafeAreaProvider>
  )
}

const styles = StyleSheet.create({
  app: { flex: 1 },
  lock: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20 },
  lockIcon: { width: 72, height: 72, borderRadius: 36, alignItems: 'center', justifyContent: 'center' },
  lockTitle: { fontSize: 22, fontWeight: '600' }
})
