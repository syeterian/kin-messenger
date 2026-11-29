package family.kin.messenger

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationManagerCompat

/** Restarts Klei's notification connection after the phone reboots or Klei updates. */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val signedIn = MainActivity.prefs(context).getBoolean("loggedIn", false)
        if (signedIn && NotificationManagerCompat.from(context).areNotificationsEnabled()) KinService.start(context)
    }
}
