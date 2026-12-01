package app.antumi.android

import android.content.Intent
import android.os.Handler
import android.os.Looper
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import app.antumi.push.TaskReviewNotices
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class AntumiAndroidModule : Module() {
    companion object {
        const val OPEN_CONVERSATION_NOTICE = TaskReviewNotices.OPEN_NOTICE
    }

    private val handler = Handler(Looper.getMainLooper())
    private val timers = mutableMapOf<Int, Runnable>()
    private var serviceOwner: Int? = null
    private var tappedNotice: String? = null
    private val notices by lazy { ConversationNotices(requireNotNull(appContext.reactContext).applicationContext) }
    private val taskReviews by lazy { TaskReviewNotices(requireNotNull(appContext.reactContext).applicationContext) }

    private fun noticeToken(intent: Intent?) = notices.token(intent) ?: taskReviews.token(intent)

    override fun definition() = ModuleDefinition {
        Name("AntumiAndroid")
        Events("timer", "connectionService", "conversationNoticeTapped")

        Function("scheduleTimer") { id: Int, delay: Int ->
            handler.post {
                timers.remove(id)?.let(handler::removeCallbacks)
                val timer = Runnable {
                    timers.remove(id)
                    sendEvent("timer", mapOf("id" to id))
                }
                timers[id] = timer
                handler.postDelayed(timer, delay.toLong().coerceAtLeast(0))
            }
        }

        Function("cancelTimer") { id: Int ->
            handler.post { timers.remove(id)?.let(handler::removeCallbacks) }
        }

        AsyncFunction("startConnection") { owner: Int, channel: String, title: String, body: String ->
            val context = appContext.reactContext ?: return@AsyncFunction false
            val activity = appContext.currentActivity as? LifecycleOwner
            if (activity?.lifecycle?.currentState != Lifecycle.State.RESUMED) {
                return@AsyncFunction false
            }
            serviceOwner = owner
            ConnectionService.start(context, owner, channel, title, body) { type ->
                sendEvent("connectionService", mapOf("owner" to owner, "type" to type))
            }
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

        AsyncFunction("stopConnection") { owner: Int ->
            appContext.reactContext?.let { ConnectionService.stop(it, owner) }
            if (serviceOwner == owner) serviceOwner = null
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

        AsyncFunction("canNotify") { channel: String -> notices.allowed(channel) }
            .runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("showNotice") { computer: String, pairedAt: Double, conversation: String, channel: String, title: String, body: String ->
            notices.show(computer, pairedAt, conversation, channel, title, body)
            Unit
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("showFailureNotice") { computer: String, pairedAt: Double, conversation: String, channel: String, body: String, id: String ->
            notices.showFailure(computer, pairedAt, conversation, channel, body, id)
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("showTaskReview") { computer: String, pairedAt: Double, task: String, channel: String, id: String ->
            if (notices.allowed(channel)) taskReviews.show(computer, pairedAt, task, id, ConversationNotices.CHANNEL)
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("clearNotices") { computer: String, conversation: String ->
            notices.clear(computer, conversation)
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)
        AsyncFunction("takeNotice") {
            val token = tappedNotice ?: noticeToken(appContext.currentActivity?.intent)
            tappedNotice = null
            token?.let { notices.take(it) ?: taskReviews.take(it) }
        }.runOnQueue(expo.modules.kotlin.functions.Queues.MAIN)

        OnNewIntent { intent ->
            noticeToken(intent)?.let {
                tappedNotice = it
                sendEvent("conversationNoticeTapped")
            }
        }

        OnDestroy {
            handler.post {
                timers.values.forEach(handler::removeCallbacks)
                timers.clear()
                val owner = serviceOwner
                if (owner != null) appContext.reactContext?.let { ConnectionService.stop(it, owner) }
                serviceOwner = null
            }
        }
    }
}
