package app.antumi.android

import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.pm.ResolveInfo
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28], manifest = Config.NONE)
class ComputerNoticesTest {
    private val context get() = RuntimeEnvironment.getApplication()
    private val manager get() = context.getSystemService(NotificationManager::class.java)
    private val records get() = context.getSharedPreferences("computer-notice-deliveries", Context.MODE_PRIVATE)
    private val pairing = "computer:1"
    private val replacement = "computer:2"

    @Before
    fun registerLauncher() {
        val launch = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(context.packageName)
        shadowOf(context.packageManager).addResolveInfoForIntentNoDefaults(launch, ResolveInfo().apply {
            activityInfo = ActivityInfo().apply {
                packageName = context.packageName
                name = "app.antumi.android.TestMainActivity"
            }
        })
    }

    @Test
    fun reconcilesOnlyTheMatchingPendingInstanceAndRemembersItAfterDismissal() {
        val notices = ComputerNotices(context)
        assertEquals("first", notices.show(pairing, "Computer alerts", "Outage", "Down", "first", true))
        // Recreate the observable state of a process death just after notify.
        records.edit().putString(pairing, "posting:other").commit()
        assertNull(ComputerNotices(context).restore(pairing))
        assertEquals("posting:other", records.getString(pairing, null))
        records.edit().putString(pairing, "posting:first").commit()
        assertEquals("first", ComputerNotices(context).restore(pairing))
        notices.cancel(pairing, "first")
        assertEquals(0, manager.activeNotifications.size)
        assertEquals("first", ComputerNotices(context).restore(pairing))
        assertEquals("first", notices.show(pairing, "Computer alerts", "Outage", "Down", "duplicate", true))
        assertEquals(0, manager.activeNotifications.size)
    }

    @Test
    fun clearsTheMarkerAtAuthenticationEvenIfTheOldCardIsStillPresent() {
        val notices = ComputerNotices(context)
        assertEquals("first", notices.show(pairing, "Computer alerts", "Outage", "Down", "first", true))
        notices.finish(pairing)
        assertFalse(records.contains(pairing))
        assertNull(ComputerNotices(context).restore(pairing))
        assertEquals(0, manager.activeNotifications.size)
        assertEquals("second", notices.show(pairing, "Computer alerts", "Outage", "Down", "second", true))
    }

    @Test
    fun leavesRefusedNoticesUnrecordedAndOnlyCancelsThePrecedingCard() {
        val notices = ComputerNotices(context)
        assertEquals("first", notices.show(pairing, "Computer alerts", "Outage", "Down", "first", true))
        notices.finish(pairing)
        shadowOf(manager).setNotificationsEnabled(false)
        assertNull(notices.show(pairing, "Computer alerts", "Recovered", "Up", "recovery", false))
        assertNull(notices.show(replacement, "Computer alerts", "Outage", "Down", "refused", true))
        assertFalse(records.contains(replacement))
        notices.cancel(pairing, "first")
        assertEquals(0, manager.activeNotifications.size)
        shadowOf(manager).setNotificationsEnabled(true)
        assertEquals("next", notices.show(pairing, "Computer alerts", "Outage", "Down", "next", true))
        notices.cancel(pairing, "first")
        assertEquals("next", notices.restore(pairing))
        assertEquals(1, manager.activeNotifications.size)
    }

    @Test
    fun discardsOnlyTheOldPairing() {
        val notices = ComputerNotices(context)
        notices.show(pairing, "Computer alerts", "Old", "Down", "first", true)
        notices.show(replacement, "Computer alerts", "New", "Down", "second", true)
        notices.discard(pairing)
        assertNull(notices.restore(pairing))
        assertEquals("second", notices.restore(replacement))
        assertEquals(replacement, manager.activeNotifications.single().tag)
    }
}
