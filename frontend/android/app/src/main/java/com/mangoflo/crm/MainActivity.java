package com.mangoflo.crm;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.os.Bundle;
import android.webkit.CookieManager;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {

    /** Push notifications (WhatsApp messages, chat, assignments) use this channel; see the manifest. */
    static final String ALERTS_CHANNEL = "mangoflo_alerts";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(AppToolsPlugin.class);
        registerPlugin(CallSyncPlugin.class);
        registerPlugin(FieldTrackerPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        // The website and the API are different sites (two onrender.com addresses), so the sign-in
        // cookie is a third-party cookie, which Android's WebView blocks unless allowed here.
        CookieManager.getInstance().setAcceptThirdPartyCookies(getBridge().getWebView(), true);
        createAlertsChannel();
        if (CallSyncStore.get(this).configured()) CallSync.schedule(this);
    }

    @Override
    public void onPause() {
        super.onPause();
        // Keep the sign-in cookie if Android stops the app while it is in the background.
        CookieManager.getInstance().flush();
    }

    private void createAlertsChannel() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm == null || nm.getNotificationChannel(ALERTS_CHANNEL) != null) return;
        NotificationChannel ch = new NotificationChannel(ALERTS_CHANNEL, "Alerts", NotificationManager.IMPORTANCE_HIGH);
        ch.setDescription("WhatsApp messages, chat, assignments and reminders from MangoFlo");
        nm.createNotificationChannel(ch);
    }
}
