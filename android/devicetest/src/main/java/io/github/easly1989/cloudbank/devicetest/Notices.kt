package io.github.easly1989.cloudbank.devicetest

import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import java.util.concurrent.CopyOnWriteArrayList

/** Sees each notification of the app, as a watch on the wrist does. */
class Notices : NotificationListenerService() {
    override fun onListenerConnected() {
        only = this
    }

    override fun onListenerDisconnected() {
        only = null
    }

    override fun onNotificationPosted(notice: StatusBarNotification) {
        if (notice.packageName == APP) posted += words(notice)
    }

    companion object {
        @Volatile private var only: Notices? = null

        /** The title and the text of each one that came, also of one that came twice. */
        val posted = CopyOnWriteArrayList<String>()

        val works get() = only != null

        /** The ones that are still there. */
        fun here() = only?.activeNotifications.orEmpty().filter { it.packageName == APP }

        /** As when the person wipes them away. */
        fun wipe() = here().forEach { only?.cancelNotification(it.key) }

        private fun words(notice: StatusBarNotification) =
            notice.notification.extras.run { "${getCharSequence("android.title")}: ${getCharSequence("android.text")}" }
    }
}
