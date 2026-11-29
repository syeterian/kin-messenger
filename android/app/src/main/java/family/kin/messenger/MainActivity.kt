package family.kin.messenger

import android.Manifest
import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.View
import android.webkit.CookieManager
import android.webkit.GeolocationPermissions
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File

/**
 * Klei's own app window. It hosts Klei in the system WebView (not Chrome), and adds the
 * native pieces a web page can't do on its own: permissions, file picking, saving to
 * Downloads, the back button, status-bar colours and native notifications (KinService).
 */
class MainActivity : ComponentActivity() {

    companion object {
        @Volatile var isForeground = false
        const val EXTRA_CHAT = "chatId"
        const val EXTRA_CALL = "incomingCall"
        fun prefs(ctx: Context) = ctx.getSharedPreferences("kin", Context.MODE_PRIVATE)
    }

    private lateinit var web: WebView
    private var pageReady = false
    private var pendingChat: String? = null

    private var fileCallback: ValueCallback<Array<Uri>>? = null
    private var pendingWebPermission: PermissionRequest? = null
    private var pendingGeo: Pair<String, GeolocationPermissions.Callback>? = null

    private val fileLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { r ->
        val uris = mutableListOf<Uri>()
        if (r.resultCode == RESULT_OK) {
            val clip = r.data?.clipData
            if (clip != null) for (i in 0 until clip.itemCount) clip.getItemAt(i).uri?.let { uris += it }
            else r.data?.data?.let { uris += it }
        }
        fileCallback?.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        fileCallback = null
    }

    private var cameraUri: Uri? = null
    private val cameraLauncher = registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        fileCallback?.onReceiveValue(if (ok && cameraUri != null) arrayOf(cameraUri!!) else null)
        fileCallback = null
    }
    private val cameraPermLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
        val uri = cameraUri
        if (granted && uri != null) cameraLauncher.launch(uri)
        else { fileCallback?.onReceiveValue(null); fileCallback = null }
    }

    private val mediaPermLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val req = pendingWebPermission ?: return@registerForActivityResult
        pendingWebPermission = null
        val allowed = req.resources.filter { res ->
            when (res) {
                PermissionRequest.RESOURCE_AUDIO_CAPTURE -> has(Manifest.permission.RECORD_AUDIO)
                PermissionRequest.RESOURCE_VIDEO_CAPTURE -> has(Manifest.permission.CAMERA)
                else -> false
            }
        }
        if (allowed.isEmpty()) req.deny() else req.grant(allowed.toTypedArray())
    }

    private val geoPermLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) {
        val (origin, cb) = pendingGeo ?: return@registerForActivityResult
        pendingGeo = null
        cb.invoke(origin, has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION), false)
    }

    private val notifPermLauncher = registerForActivityResult(ActivityResultContracts.RequestPermission()) {
        afterNotificationDecision()
    }

    private fun has(p: String) = ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED
    private val baseUrl get() = BuildConfig.KIN_URL
    private val host get() = Uri.parse(baseUrl).host

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleCallFlags(intent)

        CookieManager.getInstance().setAcceptCookie(true)
        // Test build only: allow chrome://inspect for debugging. The real app keeps this off.
        if (BuildConfig.FLAVOR == "local") WebView.setWebContentsDebuggingEnabled(true)
        web = WebView(this).apply {
            setBackgroundColor(ContextCompat.getColor(context, R.color.bg))
            overScrollMode = View.OVER_SCROLL_NEVER
            isHapticFeedbackEnabled = true
            // Long-press belongs to Klei's own message menu, never to text selection.
            setOnLongClickListener { true }
            isLongClickable = false
            with(settings) {
                javaScriptEnabled = true
                domStorageEnabled = true
                @Suppress("DEPRECATION")
                databaseEnabled = true
                mediaPlaybackRequiresUserGesture = false
                setSupportZoom(false)
                builtInZoomControls = false
                displayZoomControls = false
                textZoom = 100
                allowFileAccess = false
                allowContentAccess = false
                mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
                setGeolocationEnabled(true)
                userAgentString = "$userAgentString KinApp/${BuildConfig.VERSION_NAME}"
            }
            addJavascriptInterface(Bridge(), "KinNative")
            webViewClient = KinWebClient()
            webChromeClient = KinChromeClient()
        }
        setContentView(web)

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                web.evaluateJavascript("(window.kinBack && window.kinBack()) ? 'y' : 'n'") { r ->
                    if (r?.contains("y") != true) moveTaskToBack(true)
                }
            }
        })

        val chat = intent.getStringExtra(EXTRA_CHAT)
        if (savedInstanceState == null) {
            web.loadUrl(if (chat != null) "$baseUrl/?chat=${Uri.encode(chat)}" else "$baseUrl/")
        } else {
            web.restoreState(savedInstanceState)
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handleCallFlags(intent)
        intent.getStringExtra(EXTRA_CHAT)?.let { openChat(it) }
    }

    private fun handleCallFlags(i: Intent?) {
        // Only an incoming call may show over the lock screen; chats never do.
        val call = i?.getBooleanExtra(EXTRA_CALL, false) == true
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(call); setTurnScreenOn(call) }
    }

    private fun openChat(id: String) {
        if (pageReady) web.evaluateJavascript("window.kinOpenChat && window.kinOpenChat(${quote(id)})", null)
        else pendingChat = id
    }

    override fun onResume() {
        super.onResume()
        isForeground = true
        web.onResume() // page becomes "visible" again
        KinService.clearMessageNotifications(this)
        // Notifications may have been allowed from Android settings: make sure the background link runs.
        if (prefs(this).getBoolean("loggedIn", false) && notificationStatus() == "granted") KinService.start(this)
    }

    override fun onPause() {
        super.onPause()
        isForeground = false
        web.onPause() // page sees "hidden"; JavaScript keeps running so calls continue
        CookieManager.getInstance().flush()
        if (Build.VERSION.SDK_INT >= 27) { setShowWhenLocked(false); setTurnScreenOn(false) }
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        web.saveState(outState)
    }

    // ---------- notifications ----------
    private fun notificationStatus(): String {
        val enabled = NotificationManagerCompat.from(this).areNotificationsEnabled() &&
            (Build.VERSION.SDK_INT < 33 || has(Manifest.permission.POST_NOTIFICATIONS))
        return when {
            enabled -> "granted"
            prefs(this).getBoolean("notifAsked", false) -> "denied"
            else -> "default"
        }
    }

    private fun requestNotifications() {
        if (notificationStatus() == "granted") return afterNotificationDecision()
        val asked = prefs(this).getBoolean("notifAsked", false)
        prefs(this).edit().putBoolean("notifAsked", true).apply()
        if (Build.VERSION.SDK_INT >= 33 && (!asked || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))) {
            notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            // Already refused for good (or older Android): open Klei's notification settings.
            startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, packageName))
            afterNotificationDecision()
        }
    }

    private fun afterNotificationDecision() {
        val st = notificationStatus()
        if (st == "granted" && prefs(this).getBoolean("loggedIn", false)) KinService.start(this)
        web.evaluateJavascript("window.dispatchEvent(new CustomEvent('kin:notifications', {detail: ${quote(st)}}))", null)
    }

    // ---------- saving files ----------
    private fun saveToDownloads(bytes: ByteArray, name: String, mime: String): Boolean = try {
        val safe = name.replace(Regex("[\\\\/:*?\"<>|]"), "_").ifBlank { "kin-file" }
        if (Build.VERSION.SDK_INT >= 29) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, safe)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Klei")
            }
            val uri = contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: error("no uri")
            contentResolver.openOutputStream(uri)!!.use { it.write(bytes) }
        } else {
            @Suppress("DEPRECATION")
            val dir = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "Klei").apply { mkdirs() }
            File(dir, safe).writeBytes(bytes)
        }
        true
    } catch (e: Exception) {
        false
    }

    private fun applyTheme(dark: Boolean) {
        val color = if (dark) Color.parseColor("#151514") else Color.parseColor("#F7F6F3")
        @Suppress("DEPRECATION")
        window.statusBarColor = color
        @Suppress("DEPRECATION")
        window.navigationBarColor = color
        web.setBackgroundColor(color)
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private fun quote(s: String) = "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\""

    /** JavaScript bridge: window.KinNative. Only Klei's own pages are ever loaded in this WebView. */
    inner class Bridge {
        @JavascriptInterface fun isNative() = true
        @JavascriptInterface fun notificationStatus(): String = this@MainActivity.notificationStatus()
        @JavascriptInterface fun requestNotifications() { runOnUiThread { this@MainActivity.requestNotifications() } }
        @JavascriptInterface fun sessionChanged(loggedIn: Boolean) {
            prefs(this@MainActivity).edit().putBoolean("loggedIn", loggedIn).apply()
            runOnUiThread {
                CookieManager.getInstance().flush()
                if (loggedIn && notificationStatus() == "granted") KinService.start(this@MainActivity)
                if (!loggedIn) KinService.stop(this@MainActivity)
            }
        }
        @JavascriptInterface fun setTheme(dark: Boolean) { runOnUiThread { applyTheme(dark) } }
        @JavascriptInterface fun saveFile(base64: String, name: String, mime: String): Boolean =
            saveToDownloads(Base64.decode(base64, Base64.DEFAULT), name, mime)
        @JavascriptInterface fun retry() { runOnUiThread { web.loadUrl("$baseUrl/") } }
    }

    private inner class KinWebClient : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url
            if (url.host == host) return false
            // Links to other sites open in the phone's browser, never inside Klei.
            runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
            return true
        }

        override fun onPageFinished(view: WebView, url: String) {
            pageReady = true
            pendingChat?.let { pendingChat = null; openChat(it) }
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            if (!request.isForMainFrame) return
            pageReady = false
            val dark = (resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK) == android.content.res.Configuration.UI_MODE_NIGHT_YES
            val bg = if (dark) "#151514" else "#F7F6F3"
            val fg = if (dark) "#F2F1EE" else "#111111"
            val html = """
                <html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
                <body style="margin:0;height:100vh;display:grid;place-items:center;background:$bg;color:$fg;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;text-align:center">
                <div><div style="font-size:22px;font-weight:600;margin-bottom:8px">Can't reach Klei</div>
                <div style="opacity:.6;margin-bottom:24px">Check your internet connection.</div>
                <button onclick="KinNative.retry()" style="font:inherit;padding:12px 22px;border-radius:6px;border:0;background:$fg;color:$bg">Try again</button></div>
                </body></html>""".trimIndent()
            view.loadDataWithBaseURL(null, html, "text/html", "utf-8", null)
        }
    }

    private inner class KinChromeClient : WebChromeClient() {
        override fun onPermissionRequest(request: PermissionRequest) {
            runOnUiThread {
                if (Uri.parse(request.origin.toString()).host != host) { request.deny(); return@runOnUiThread }
                val needed = mutableListOf<String>()
                if (PermissionRequest.RESOURCE_AUDIO_CAPTURE in request.resources && !has(Manifest.permission.RECORD_AUDIO)) needed += Manifest.permission.RECORD_AUDIO
                if (PermissionRequest.RESOURCE_VIDEO_CAPTURE in request.resources && !has(Manifest.permission.CAMERA)) needed += Manifest.permission.CAMERA
                if (needed.isEmpty()) {
                    request.grant(request.resources.filter {
                        it == PermissionRequest.RESOURCE_AUDIO_CAPTURE || it == PermissionRequest.RESOURCE_VIDEO_CAPTURE
                    }.toTypedArray())
                } else {
                    pendingWebPermission = request
                    mediaPermLauncher.launch(needed.toTypedArray())
                }
            }
        }

        override fun onGeolocationPermissionsShowPrompt(origin: String, callback: GeolocationPermissions.Callback) {
            if (has(Manifest.permission.ACCESS_FINE_LOCATION) || has(Manifest.permission.ACCESS_COARSE_LOCATION)) {
                callback.invoke(origin, true, false); return
            }
            pendingGeo = origin to callback
            geoPermLauncher.launch(arrayOf(Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION))
        }

        override fun onShowFileChooser(view: WebView, callback: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
            fileCallback?.onReceiveValue(null)
            fileCallback = callback
            return try {
                // The page's accept="image/*,video/*" arrives as ONE comma-joined string; Android needs
                // separate MIME types, otherwise the picker gets an invalid type and returns nothing.
                val accept = params.acceptTypes.flatMap { it.split(",") }.map { it.trim() }.filter { it.contains("/") }
                val multiple = params.mode == FileChooserParams.MODE_OPEN_MULTIPLE
                val intent = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
                when {
                    accept.isEmpty() -> intent.type = "*/*"
                    accept.size == 1 -> intent.type = accept[0]
                    else -> { intent.type = "*/*"; intent.putExtra(Intent.EXTRA_MIME_TYPES, accept.toTypedArray()) }
                }
                if (multiple) intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                // Camera button ("capture"): take a full-size photo directly.
                if (params.isCaptureEnabled && accept.any { it.startsWith("image") }) {
                    val dir = File(cacheDir, "camera").apply { mkdirs() }
                    val file = File(dir, "kin-${System.currentTimeMillis()}.jpg")
                    val uri = androidx.core.content.FileProvider.getUriForFile(this@MainActivity, "$packageName.files", file)
                    cameraUri = uri
                    if (has(Manifest.permission.CAMERA)) cameraLauncher.launch(uri)
                    else cameraPermLauncher.launch(Manifest.permission.CAMERA)
                } else fileLauncher.launch(intent)
                true
            } catch (e: Exception) {
                fileCallback = null
                false
            }
        }
    }
}
