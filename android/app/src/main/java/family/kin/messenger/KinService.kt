package family.kin.messenger

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.net.ConnectivityManager
import android.net.Network
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.webkit.CookieManager
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Keeps one quiet connection to YOUR Klei server so messages and calls can notify you
 * while Klei is closed. No Google/Firebase involved. The server never sends message
 * text (it can't read it), so notifications say who wrote, not what.
 */
class KinService : Service() {

    companion object {
        private const val CH_SERVICE = "kin.service"
        private const val CH_MESSAGES = "kin.messages"
        // v2: the Klei ringtone. Android never changes a channel's sound after creation, so it's a new channel.
        private const val CH_CALLS = "kin.calls.v2"
        private const val CH_SOS = "kin.sos"
        private const val ID_SOS = 3
        private const val ID_SERVICE = 1
        private const val ID_CALL = 2
        private val unread = HashMap<String, Int>()

        fun start(ctx: Context) {
            try { ContextCompat.startForegroundService(ctx, Intent(ctx, KinService::class.java)) } catch (_: Exception) {}
        }
        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, KinService::class.java))
            NotificationManagerCompat.from(ctx).cancelAll()
            synchronized(unread) { unread.clear() }
        }
        fun clearMessageNotifications(ctx: Context) {
            val nm = NotificationManagerCompat.from(ctx)
            synchronized(unread) { unread.keys.forEach { nm.cancel(it.hashCode()) }; unread.clear() }
        }
    }

    private val main = Handler(Looper.getMainLooper())
    private val io = Executors.newSingleThreadExecutor()
    private val http = OkHttpClient.Builder().pingInterval(25, TimeUnit.SECONDS).connectTimeout(15, TimeUnit.SECONDS).build()
    @Volatile private var ws: WebSocket? = null
    private var backoff = 2_000L
    private var stopped = false
    private var meId: String? = null
    private val names = HashMap<String, String>()
    private val chats = HashMap<String, JSONObject>()
    private var netCallback: ConnectivityManager.NetworkCallback? = null

    private val base get() = BuildConfig.KIN_URL
    private fun cookie() = CookieManager.getInstance().getCookie(base)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannels()
        val n = NotificationCompat.Builder(this, CH_SERVICE)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("Klei")
            .setContentText("Ready for new messages")
            .setOngoing(true)
            .setPriority(NotificationCompat.PRIORITY_MIN)
            .setContentIntent(openApp(null, 0))
            .build()
        if (Build.VERSION.SDK_INT >= 34) startForeground(ID_SERVICE, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_REMOTE_MESSAGING)
        else startForeground(ID_SERVICE, n)
        watchNetwork()
        connect()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int = START_STICKY

    override fun onDestroy() {
        stopped = true
        ws?.close(1000, null)
        netCallback?.let { runCatching { getSystemService(ConnectivityManager::class.java).unregisterNetworkCallback(it) } }
        io.shutdownNow()
        super.onDestroy()
    }

    // ---------- connection ----------
    private fun connect() {
        if (stopped) return
        val c = cookie()
        if (c.isNullOrBlank()) { stopSelf(); return }
        val wsUrl = base.replaceFirst("http", "ws") + "/ws?bg=1"
        ws?.cancel()
        ws = http.newWebSocket(Request.Builder().url(wsUrl).header("Cookie", c).build(), object : WebSocketListener() {
            // Callbacks from a replaced (stale) connection are ignored, so there is only ever one.
            override fun onOpen(webSocket: WebSocket, response: Response) {
                if (webSocket !== ws) return
                backoff = 2_000L
                io.execute { refreshDirectory() }
            }
            override fun onMessage(webSocket: WebSocket, text: String) {
                if (webSocket !== ws) return
                io.execute { runCatching { handle(JSONObject(text)) } }
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                if (webSocket !== ws) return
                if (response?.code == 401) { main.post { stopSelf() }; return }
                retry()
            }
            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) { if (webSocket === ws) retry() }
        })
    }

    private fun retry() {
        if (stopped) return
        main.removeCallbacksAndMessages(null)
        main.postDelayed({ connect() }, backoff)
        backoff = (backoff * 2).coerceAtMost(60_000L)
    }

    private fun watchNetwork() {
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        netCallback = object : ConnectivityManager.NetworkCallback() {
            private var first = true
            override fun onAvailable(network: Network) {
                // Android reports the current network right away on registration; ignore that one.
                if (first) { first = false; return }
                backoff = 2_000L
                main.post { main.removeCallbacksAndMessages(null); connect() }
            }
        }.also { runCatching { cm.registerDefaultNetworkCallback(it) } }
    }

    private fun get(path: String): String? = runCatching {
        http.newCall(Request.Builder().url("$base/api$path").header("Cookie", cookie() ?: "").build()).execute().use {
            if (it.code == 401) { main.post { stopSelf() }; null } else it.body?.string()
        }
    }.getOrNull()

    private fun refreshDirectory() {
        get("/me")?.let { meId = JSONObject(it).optString("id") }
        get("/users")?.let { val a = JSONArray(it); for (i in 0 until a.length()) a.getJSONObject(i).let { u -> names[u.getString("id")] = u.optString("displayName") } }
        get("/chats")?.let { val a = JSONArray(it); for (i in 0 until a.length()) a.getJSONObject(i).let { c -> chats[c.getString("id")] = c } }
    }

    // ---------- events ----------
    private fun handle(e: JSONObject) {
        when (e.optString("type")) {
            "msg" -> onMessage(e.getJSONObject("message"))
            "call" -> onCall(e)
            "chat" -> e.optJSONObject("chat")?.let { c -> chats[c.optString("id")] = c }
            "user" -> e.optJSONObject("user")?.let { u -> names[u.optString("id")] = u.optString("displayName") }
            "revoked" -> main.post { stopSelf() }
        }
    }

    private val seen = LinkedHashSet<String>()

    private fun onMessage(m: JSONObject) {
        if (m.optString("kind") != "e2e" || !m.optBoolean("counts")) return
        if (!seen.add(m.optString("id"))) return
        if (seen.size > 500) seen.remove(seen.first())
        val sender = m.optString("senderId")
        if (meId == null) refreshDirectory()
        if (sender == meId) return
        if (MainActivity.isForeground) return
        val chatId = m.optString("chatId")
        if (!chats.containsKey(chatId) || !names.containsKey(sender)) refreshDirectory()
        if (m.optBoolean("alert")) { onSos(chatId, names[sender] ?: "Someone"); return }
        val chat = chats[chatId] ?: return
        val muted = chat.optJSONObject("state")?.optLong("mutedUntil", 0) ?: 0
        if (muted > System.currentTimeMillis()) return

        val who = names[sender] ?: "Someone"
        val isGroup = chat.optString("type") == "group"
        val count = synchronized(unread) { (unread[chatId] ?: 0).plus(1).also { unread[chatId] = it } }
        val title = if (isGroup) chat.optString("name", "Group") else who
        val text = when {
            isGroup && count > 1 -> "$count new messages"
            isGroup -> "$who sent a message"
            count > 1 -> "$count new messages"
            else -> "New message"
        }
        val n = NotificationCompat.Builder(this, CH_MESSAGES)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle(title)
            .setContentText(text)
            .setNumber(count)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setOnlyAlertOnce(false)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(NotificationCompat.Builder(this, CH_MESSAGES).setSmallIcon(R.drawable.ic_notification).setContentTitle("Klei").setContentText("New message").build())
            .setContentIntent(openApp(chatId, chatId.hashCode()))
            .build()
        notify(chatId.hashCode(), n)
    }

    /** Family SOS: rings like an alarm even when the chat is muted, and opens Klei over the lock screen. */
    private fun onSos(chatId: String, who: String) {
        val open = openApp(chatId, ID_SOS, call = true)
        val n = NotificationCompat.Builder(this, CH_SOS)
            .setSmallIcon(R.drawable.ic_notification)
            .setContentTitle("SOS from $who")
            .setContentText("$who needs help. Tap to see their live location.")
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setColor(0xFFD93036.toInt())
            .setAutoCancel(true)
            .setTimeoutAfter(10 * 60_000L)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setContentIntent(open)
            .setFullScreenIntent(open, true)
            .addAction(0, "Open", open)
            .build()
        n.flags = n.flags or Notification.FLAG_INSISTENT
        notify(ID_SOS, n)
    }

    private fun onCall(e: JSONObject) {
        val d = e.optJSONObject("data") ?: return
        when (d.optString("kind")) {
            "offer" -> {
                if (MainActivity.isForeground) return
                if (names.isEmpty()) refreshDirectory()
                val who = names[e.optString("from")] ?: "Someone"
                val video = d.optBoolean("video")
                val open = openApp(null, ID_CALL, call = true)
                val n = NotificationCompat.Builder(this, CH_CALLS)
                    .setSmallIcon(R.drawable.ic_notification)
                    .setContentTitle(who)
                    .setContentText("Incoming ${if (video) "video" else "voice"} call")
                    .setCategory(NotificationCompat.CATEGORY_CALL)
                    .setPriority(NotificationCompat.PRIORITY_MAX)
                    .setOngoing(true)
                    .setAutoCancel(true)
                    .setTimeoutAfter(45_000)
                    .setContentIntent(open)
                    .setFullScreenIntent(open, true)
                    .addAction(0, "Open", open)
                    .build()
                n.flags = n.flags or Notification.FLAG_INSISTENT
                notify(ID_CALL, n)
            }
            "end", "decline", "taken", "answer", "busy" -> NotificationManagerCompat.from(this).cancel(ID_CALL)
        }
    }

    private fun notify(id: Int, n: Notification) {
        if (!NotificationManagerCompat.from(this).areNotificationsEnabled()) return
        try { NotificationManagerCompat.from(this).notify(id, n) } catch (_: SecurityException) {}
    }

    private fun openApp(chatId: String?, requestCode: Int, call: Boolean = false): PendingIntent {
        val i = Intent(this, MainActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        if (chatId != null) i.putExtra(MainActivity.EXTRA_CHAT, chatId)
        if (call) i.putExtra(MainActivity.EXTRA_CALL, true)
        return PendingIntent.getActivity(this, requestCode, i, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun createChannels() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CH_SERVICE, "Background connection", NotificationManager.IMPORTANCE_MIN).apply {
            description = "Keeps Klei ready for new messages. You can hide this one."
            setShowBadge(false)
        })
        nm.createNotificationChannel(NotificationChannel(CH_MESSAGES, "Messages", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "New messages from family and friends"
            enableVibration(true)
        })
        nm.createNotificationChannel(NotificationChannel(CH_SOS, "SOS alerts", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Emergency alerts from family. Rings even if a chat is muted."
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 700, 300, 700, 300, 700, 300, 700)
            setBypassDnd(true)
            lockscreenVisibility = Notification.VISIBILITY_PUBLIC
            setSound(RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM) ?: RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_ALARM).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
        })
        nm.deleteNotificationChannel("kin.calls")
        nm.createNotificationChannel(NotificationChannel(CH_CALLS, "Calls", NotificationManager.IMPORTANCE_HIGH).apply {
            description = "Incoming voice and video calls (Klei ringtone)"
            enableVibration(true)
            vibrationPattern = longArrayOf(0, 400, 200, 400, 1400)
            setSound(android.net.Uri.parse("android.resource://$packageName/${R.raw.kin_ring}"),
                AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE).setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build())
        })
    }
}
