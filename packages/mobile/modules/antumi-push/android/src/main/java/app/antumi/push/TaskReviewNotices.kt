package app.antumi.push

import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONObject
import java.util.Locale
import java.util.UUID

class TaskReviewNotices(private val context: Context) {
  private val targets = context.getSharedPreferences("task-review-notices", Context.MODE_PRIVATE)

  fun show(computer: String, pairedAt: Double, task: String, eventId: String, localChannel: String? = null) {
    if (!pairedAt.isFinite() || pairedAt < 0 || !TASK_ID.matches(task)) return
    NoticeDelivery.post(context, computer, eventId) {
      if (localChannel == null && PushStore.read(context, computer)?.containsKey("endpoint") != true) false
      else post(computer, pairedAt, task, localChannel)
    }
  }

  // Serialize with posting so disabling push also revokes a card being delivered.
  fun clearPushed() = synchronized(NoticeDelivery) {
    val manager = NotificationManagerCompat.from(context)
    val edit = targets.edit()
    for ((token, saved) in targets.all) {
      if (entry(saved as? String)?.optBoolean("pushed") != true) continue
      edit.remove(token)
      manager.cancel(token, ID)
    }
    edit.commit()
  }

  private fun post(computer: String, pairedAt: Double, task: String, localChannel: String?): Boolean {
    val chinese = Locale.getDefault().language == "zh"
    if (localChannel == null) PushNotifications.ensureChannel(context, chinese)
    val channel = localChannel ?: PushNotifications.CHANNEL
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled() ||
        (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(channel)?.importance == NotificationManager.IMPORTANCE_NONE)) return false
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return false
    val token = UUID.randomUUID().toString()
    launch.action = OPEN_NOTICE
    launch.data = Uri.Builder().scheme("antumi-notification").authority("task").appendPath(token).build()
    val tap = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
    val now = System.currentTimeMillis()
    val target = JSONObject().put("computer", computer).put("pairedAt", pairedAt).put("task", task)
      .put("pushed", localChannel == null).put("postedAt", now)
    val edit = targets.edit().putString(token, target.toString())
    for ((old, saved) in targets.all) {
      if ((entry(saved as? String)?.optLong("postedAt") ?: 0L) <= now - RETAIN_MS) {
        manager.cancel(old, ID)
        edit.remove(old)
      }
    }
    if (!edit.commit()) return false
    val body = if (chinese) "任务已交付，等你验收" else "Task delivered and ready for your review"
    manager.notify(token, ID, NotificationCompat.Builder(context, channel)
      .setSmallIcon(R.drawable.antumi_push_mark)
      .setContentTitle("Antumi")
      .setContentText(body)
      .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setCategory(NotificationCompat.CATEGORY_REMINDER)
      .setContentIntent(tap)
      .setAutoCancel(true)
      .build())
    return true
  }

  fun token(intent: Intent?): String? = intent?.takeIf {
    it.action == OPEN_NOTICE && it.data?.scheme == "antumi-notification" && it.data?.authority == "task"
  }?.data?.lastPathSegment?.takeIf { targets.contains(it) }

  fun take(token: String): Map<String, Any>? {
    val target = entry(targets.getString(token, null)) ?: return null
    if (!targets.edit().remove(token).commit() || target.optLong("postedAt") <= System.currentTimeMillis() - RETAIN_MS) return null
    return mapOf("computer" to target.getString("computer"), "pairedAt" to target.getDouble("pairedAt"),
      "task" to target.getString("task"), "pushed" to target.getBoolean("pushed"))
  }

  private fun entry(raw: String?): JSONObject? = raw?.let { runCatching { JSONObject(it) }.getOrNull() }

  companion object {
    const val OPEN_NOTICE = "app.antumi.android.OPEN_CONVERSATION_NOTICE"
    private const val ID = 102
    private const val RETAIN_MS = 48 * 60 * 60 * 1000L
    private val TASK_ID = Regex("[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")
  }
}
