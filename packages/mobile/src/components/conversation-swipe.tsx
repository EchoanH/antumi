import type { ReactNode } from 'react'
import { PanResponder, View } from 'react-native'

// Claim only horizontal movement so the list and its approval buttons keep their gestures.
export function ConversationSwipe({ onActions, children }: { onActions?: () => void; children: ReactNode }) {
  const responder = PanResponder.create({
    onMoveShouldSetPanResponder: (_, { dx, dy }) => Boolean(onActions) && dx < -12 && Math.abs(dx) > Math.abs(dy) * 2,
    onPanResponderRelease: (_, { dx, dy }) => {
      if (dx < -48 && Math.abs(dx) > Math.abs(dy) * 2) onActions?.()
    }
  })
  return <View {...responder.panHandlers}>{children}</View>
}
