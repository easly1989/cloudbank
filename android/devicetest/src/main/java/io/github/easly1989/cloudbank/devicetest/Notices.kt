package io.github.easly1989.cloudbank.devicetest

import android.app.Notification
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
        if (ours(notice)) posted += words(notice)
    }

    companion object {
        @Volatile private var only: Notices? = null

        /** The title and the text of each one that came, also of one that came twice. */
        val posted = CopyOnWriteArrayList<String>()

        val works get() = only != null

        /** The ones that are still there. */
        fun here() = only?.activeNotifications.orEmpty().filter(::ours)

        /** As when the person wipes them away. */
        fun wipe() = here().forEach { only?.cancelNotification(it.key) }

        /** Without the heading that Android itself puts above two of them. */
        private fun ours(notice: StatusBarNotification) =
            notice.packageName == APP && notice.notification.flags and Notification.FLAG_GROUP_SUMMARY == 0

        private fun words(notice: StatusBarNotification) =
            notice.notification.extras.run { "${getCharSequence("android.title")}: ${getCharSequence("android.text")}" }
    }
}
