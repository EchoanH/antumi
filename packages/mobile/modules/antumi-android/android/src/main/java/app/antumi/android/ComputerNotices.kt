package app.antumi.android

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log

// All operations run on the module's serial notice queue. The tag names one pairing and each
// card carries its own instance, so a delayed cancellation cannot remove a replacement.
internal class ComputerNotices(private val context: Context) {
    private val manager = context.getSystemService(NotificationManager::class.java)
    private val deliveries = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    fun allowed(channelName: String): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val channel = NotificationChannel(CHANNEL, channelName, NotificationManager.IMPORTANCE_DEFAULT)
            channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
            manager.createNotificationChannel(channel)
            if (manager.getNotificationChannel(CHANNEL)?.importance == NotificationManager.IMPORTANCE_NONE) return false
        }
        return manager.areNotificationsEnabled()
    }

    fun restore(pairing: String): String? {
        val record = deliveries.getString(pairing, null)
        if (record?.startsWith(DELIVERED) == true) return record.removePrefix(DELIVERED)
        if (record?.startsWith(POSTING) == true) {
            val token = record.removePrefix(POSTING)
            if (!awaitCard(pairing, token)) return null
            save(pairing, DELIVERED + token)
            return token
        }
        // Authentication may have committed its clear just before the app stopped, leaving
        // the old card on screen. A recovery card can stay across restarts and short drops.
        if (activeCard(pairing)?.extras?.getBoolean(OFFLINE) == true) cancel(pairing, null)
        return null
    }

    fun show(pairing: String, channelName: String, title: String, body: String, token: String, offline: Boolean): String? {
        if (offline) restore(pairing)?.let { return it }
        if (!allowed(channelName)) return null
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return null
        val tap = PendingIntent.getActivity(context, 0, launch, PendingIntent.FLAG_IMMUTABLE)
        val builder = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Notification.Builder(context, CHANNEL)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(context)
        }
        val card = builder.setSmallIcon(R.drawable.ic_antumi_notification)
            .setContentTitle(title).setContentText(body).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setContentIntent(tap).setAutoCancel(true)
            .addExtras(Bundle().apply {
                putString(INSTANCE, token)
                putBoolean(OFFLINE, offline)
            }).build()

        // The journaled attempt is only evidence of intent. If the process stops after notify,
        // the matching system card can still prove acceptance on the next read.
        if (offline && !save(pairing, POSTING + token)) return null
        try {
            manager.notify(pairing, ID, card)
        } catch (error: SecurityException) {
            if (offline) save(pairing, null)
            return null
        }
        if (!awaitCard(pairing, token)) return null
        if (offline) save(pairing, DELIVERED + token)
        return token
    }

    // Authentication consumes this outage independently of whether JS wants a recovery card.
    fun finish(pairing: String) {
        if (deliveries.contains(pairing)) save(pairing, null)
    }

    fun discard(pairing: String) {
        finish(pairing)
        cancel(pairing, null)
    }

    fun cancel(pairing: String, token: String?) {
        if (token != null && activeCard(pairing)?.extras?.getString(INSTANCE) != token) return
        manager.cancel(pairing, ID)
    }

    private fun save(pairing: String, value: String?): Boolean {
        val saved = deliveries.edit().putString(pairing, value).commit()
        if (!saved) Log.w("AntumiComputerNotices", "Could not persist notification state")
        return saved
    }

    private fun activeCard(pairing: String): Notification? =
        manager.activeNotifications.firstOrNull { it.id == ID && it.tag == pairing }?.notification

    private fun awaitCard(pairing: String, token: String): Boolean {
        // NotificationManager queues posts. Give the matching instance a short time to appear
        // without blocking the UI thread. A void notify() result alone cannot prove acceptance.
        val deadline = SystemClock.elapsedRealtime() + 400
        do {
            if (activeCard(pairing)?.extras?.getString(INSTANCE) == token) return true
            if (SystemClock.elapsedRealtime() >= deadline) return false
            SystemClock.sleep(20)
        } while (true)
    }

    companion object {
        const val CHANNEL = "computer-offline-alerts"
        private const val PREFS = "computer-notice-deliveries"
        private const val POSTING = "posting:"
        private const val DELIVERED = "delivered:"
        private const val INSTANCE = "app.antumi.android.COMPUTER_NOTICE_INSTANCE"
        private const val OFFLINE = "app.antumi.android.COMPUTER_NOTICE_OFFLINE"
        private const val ID = 102
    }
}
