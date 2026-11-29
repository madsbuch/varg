package com.varg.system

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat

/**
 * Keeps Varg's process in the foreground while Mímir writes an answer
 * (Spec: counsel.AGT-5). Without it, Android puts the app among the cached
 * processes as soon as another app comes on screen and freezes it: the
 * request to OpenRouter (made from Rust by the HTTP plugin) dies with it,
 * and the answer breaks. As a foreground service, with its notification, the
 * process keeps running and keeps the network; the answer carries on, and
 * whatever the WebView could not run off screen continues when it returns.
 *
 * The frontend starts it when an answer starts and stops it when the answer
 * ends, is stopped or fails. It also ends when Varg is swiped away, and on
 * its own after MAX_MS, so a lost stop never leaves it running.
 */
class AnswerService : Service() {
    companion object {
        const val ACTION_START = "com.varg.system.ANSWER_START"
        const val ACTION_STOP = "com.varg.system.ANSWER_STOP"
        private const val CHANNEL = "varg_mimir"
        private const val NOTIFICATION_ID = 4721

        /** No answer takes this long; the service lets go by itself after it. */
        const val MAX_MS = 15 * 60 * 1000L

        @Volatile var running = false; private set
        /** Why the last start failed, for the plugin to report. */
        @Volatile var startError: String? = null
    }

    private val main = android.os.Handler(android.os.Looper.getMainLooper())

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopEverything()
            return START_NOT_STICKY
        }
        ensureChannel()
        val type = if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
        try {
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type)
        } catch (e: Exception) {
            // A service that cannot start must not take the app down with it.
            startError = "Can't keep Mímir answering in the background: ${e.message}"
            stopSelf()
            return START_NOT_STICKY
        }
        startError = null
        running = true
        main.removeCallbacksAndMessages(null)
        main.postDelayed({ stopEverything() }, MAX_MS)
        // Not sticky: if Android kills the process, the answer is gone with
        // it, and the chat shows it as cut off when Varg opens again.
        return START_NOT_STICKY
    }

    override fun onTaskRemoved(rootIntent: Intent?) {
        stopEverything()
        super.onTaskRemoved(rootIntent)
    }

    override fun onDestroy() {
        stopEverything()
        super.onDestroy()
    }

    private fun stopEverything() {
        running = false
        main.removeCallbacksAndMessages(null)
        ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
        stopSelf()
    }

    private fun ensureChannel() {
        if (Build.VERSION.SDK_INT < 26) return
        val nm = getSystemService(NotificationManager::class.java) ?: return
        if (nm.getNotificationChannel(CHANNEL) == null) {
            nm.createNotificationChannel(
                NotificationChannel(CHANNEL, "Mímir", NotificationManager.IMPORTANCE_LOW).apply {
                    description = "Shown while Mímir finishes an answer with Varg in the background"
                },
            )
        }
    }

    private fun notification(): Notification {
        val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
            PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
        }
        return NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("Varg — Mímir")
            .setContentText("Answering")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setContentIntent(open)
            .build()
    }
}
