package com.mangoflo.crm;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.location.LocationRequest;
import android.os.Build;
import android.os.IBinder;
import android.os.Looper;
import androidx.annotation.NonNull;
import androidx.core.app.NotificationCompat;
import androidx.core.app.ServiceCompat;
import androidx.core.content.ContextCompat;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;

/**
 * Records the route of a running field day with the screen off or the app in the background.
 * Android requires a visible notification while it runs. Started from the app while it is open,
 * so it needs only the normal location permission ("While using the app").
 */
public class TrackingService extends Service implements LocationListener {

    static final String CHANNEL = "field_tracking";
    static final String EXTRA_INTERVAL = "intervalSec";
    private static final int NOTIFICATION_ID = 4107;

    private LocationManager lm;
    private long keepEveryMs = 20_000;

    static boolean hasLocationPermission(Context ctx) {
        return (
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED
        );
    }

    static void start(Context ctx, int intervalSec) {
        TrackStore.get(ctx).setRunning(true, intervalSec);
        Intent i = new Intent(ctx, TrackingService.class).putExtra(EXTRA_INTERVAL, intervalSec);
        ContextCompat.startForegroundService(ctx, i);
    }

    static void stop(Context ctx) {
        TrackStore store = TrackStore.get(ctx);
        store.setRunning(false, store.intervalSec());
        ctx.stopService(new Intent(ctx, TrackingService.class));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        TrackStore store = TrackStore.get(this);
        int intervalSec = intent != null ? intent.getIntExtra(EXTRA_INTERVAL, store.intervalSec()) : store.intervalSec();
        if (!store.running() || !hasLocationPermission(this)) {
            stopSelf();
            return START_NOT_STICKY;
        }
        try {
            int type = Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q ? ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION : 0;
            ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(), type);
        } catch (RuntimeException e) {
            // Android refuses a location service started from the background (for example after a restart).
            store.setRunning(false, intervalSec);
            stopSelf();
            return START_NOT_STICKY;
        }
        // Same pace as the website: at most one kept point every interval/3, never more often than 5 s or less than every 20 s.
        keepEveryMs = Math.max(5_000, Math.min(intervalSec * 1000L / 3, 20_000));
        listen();
        return START_STICKY;
    }

    private void listen() {
        if (lm == null) lm = getSystemService(LocationManager.class);
        if (lm == null) return;
        lm.removeUpdates(this);
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && lm.hasProvider(LocationManager.FUSED_PROVIDER)) {
                LocationRequest req = new LocationRequest.Builder(keepEveryMs).setQuality(LocationRequest.QUALITY_HIGH_ACCURACY).build();
                lm.requestLocationUpdates(LocationManager.FUSED_PROVIDER, req, ContextCompat.getMainExecutor(this), this);
                return;
            }
            List<String> providers = new ArrayList<>();
            for (String p : new String[] { LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER }) {
                if (lm.getAllProviders().contains(p)) providers.add(p);
            }
            for (String p : providers) lm.requestLocationUpdates(p, keepEveryMs, 0f, this, Looper.getMainLooper());
        } catch (SecurityException e) {
            stopSelf();
        }
    }

    @Override
    public void onLocationChanged(@NonNull Location loc) {
        long now = System.currentTimeMillis();
        TrackStore store = TrackStore.get(this);
        if (now - store.lastKeptAt() < keepEveryMs) return;
        String at = Instant.ofEpochMilli(loc.getTime() > 0 ? loc.getTime() : now).toString();
        store.add(loc.getLatitude(), loc.getLongitude(), Math.round(loc.hasAccuracy() ? loc.getAccuracy() : 0), at, now);
    }

    // Older Android versions call these; nothing to do.
    @Override
    public void onProviderEnabled(@NonNull String provider) {}

    @Override
    public void onProviderDisabled(@NonNull String provider) {}

    @Override
    public void onDestroy() {
        if (lm != null) lm.removeUpdates(this);
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private Notification notification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Field day route", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Shown while MangoFlo records the route of your field day");
            nm.createNotificationChannel(ch);
        }
        Intent open = getPackageManager().getLaunchIntentForPackage(getPackageName());
        PendingIntent pi = PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_mangoflo)
            .setColor(ContextCompat.getColor(this, R.color.mangoflo_accent))
            .setContentTitle("Field day running")
            .setContentText("MangoFlo is recording your route. End the day in the app to stop.")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setContentIntent(pi)
            .build();
    }
}
