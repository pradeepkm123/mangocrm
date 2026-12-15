package com.mangoflo.crm;

import android.content.Context;
import android.os.Build;
import android.provider.CallLog;
import androidx.annotation.NonNull;
import androidx.work.Constraints;
import androidx.work.Data;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.ExistingWorkPolicy;
import androidx.work.NetworkType;
import androidx.work.OneTimeWorkRequest;
import androidx.work.OutOfQuotaPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.io.IOException;
import java.time.Duration;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Sends the phone's call log to the CRM (POST /api/v1/calls/ingest with "Authorization: Device <token>").
 * Runs when the call log changes, every 15 minutes as a fallback, when the app opens, and on "Sync now".
 * The server classifies the calls (call leads, missed, report), so every call is sent.
 */
final class CallSync {

    /** Outcome of one run, for the app page. */
    static final class Outcome {

        boolean retry;
        String error;
        int received;
        int created;
        int callLeads;
        int missed;
    }

    static final int BATCH = 500; // the API's limit per request
    private static final String PERIODIC = "call-sync-periodic";
    private static final String TRIGGER = "call-sync-on-new-call";
    private static final String NOW = "call-sync-now";
    private static final Object LOCK = new Object();

    private CallSync() {}

    static String ingestUrl() {
        return BuildConfig.API_URL + "/api/v1/calls/ingest";
    }

    /** One full sync. Never runs twice at the same time in this app. */
    static Outcome run(Context ctx) {
        synchronized (LOCK) {
            Outcome out = new Outcome();
            CallSyncStore store = CallSyncStore.get(ctx);
            if (!store.configured()) return out;
            if (!CallLogReader.allowed(ctx)) {
                out.error = "Call logs permission is off. Allow it for MangoFlo to send calls.";
                store.setError(out.error);
                return out;
            }
            String auth = "Device " + store.token();
            try {
                Http.Reply status = Http.send("GET", ingestUrl(), auth, null);
                if (!refused(store, status, out)) return out;
                JSONObject data = status.body.optJSONObject("data");
                if (data != null) store.setServerStatus(data);

                boolean more = true;
                while (more) {
                    CallLogReader.Batch batch = CallLogReader.read(ctx, store.lastId(), store.sinceMs(), BATCH);
                    more = batch.more;
                    if (batch.calls.isEmpty()) {
                        store.advance(batch.lastId);
                        continue;
                    }
                    JSONObject body = new JSONObject();
                    body.put("deviceModel", deviceModel());
                    body.put("calls", new JSONArray(batch.calls));
                    Http.Reply r = Http.send("POST", ingestUrl(), auth, body);
                    if (r.status == 422) {
                        // A batch the server cannot read would block every later call: note it and move on.
                        out.error = "Some calls were not accepted: " + r.message();
                        store.advance(batch.lastId);
                        continue;
                    }
                    if (!refused(store, r, out)) return out;
                    JSONObject res = r.body.optJSONObject("data");
                    if (res != null) {
                        out.received += res.optInt("received");
                        out.created += res.optInt("created");
                        out.callLeads += res.optInt("callLeads");
                        out.missed += res.optInt("missed");
                    }
                    store.advance(batch.lastId);
                }
                store.setResult(out.received, out.created, out.callLeads, out.missed);
                if (out.error != null) store.setError(out.error);
            } catch (IOException e) {
                out.retry = true;
                out.error = "Could not reach the CRM. It will try again when the phone is online.";
                store.setError(out.error);
            } catch (JSONException | SecurityException e) {
                out.error = "Could not read the call log: " + e.getMessage();
                store.setError(out.error);
            }
            return out;
        }
    }

    /** True when the reply is a success; otherwise records why and returns false. */
    private static boolean refused(CallSyncStore store, Http.Reply r, Outcome out) {
        if (r.ok()) return true;
        out.error = r.message();
        if (r.status == 401) {
            // Signed out in the CRM, or the staff account is off: stop until the phone is set up again.
            store.markRevoked(out.error);
        } else {
            // 402/403 (plan, permission, suspended) can change back; 429/5xx are temporary.
            out.retry = r.status == 429 || r.status >= 500;
            store.setError(out.error);
        }
        return false;
    }

    static String deviceModel() {
        String maker = Build.MANUFACTURER == null ? "" : Build.MANUFACTURER.trim();
        String model = Build.MODEL == null ? "" : Build.MODEL.trim();
        String name = model.toLowerCase(Locale.ROOT).startsWith(maker.toLowerCase(Locale.ROOT)) ? model : (maker + " " + model).trim();
        if (!name.isEmpty()) name = name.substring(0, 1).toUpperCase(Locale.ROOT) + name.substring(1);
        return name.length() <= 80 ? name : name.substring(0, 80);
    }

    // ---------------- Scheduling ----------------

    private static Constraints online() {
        return new Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build();
    }

    /** Fallback every 15 minutes (Android's shortest period) plus a run whenever the call log changes. */
    static void schedule(Context ctx) {
        WorkManager wm = WorkManager.getInstance(ctx);
        wm.enqueueUniquePeriodicWork(
            PERIODIC,
            ExistingPeriodicWorkPolicy.KEEP,
            new PeriodicWorkRequest.Builder(Job.class, 15, TimeUnit.MINUTES).setConstraints(online()).build()
        );
        watchCallLog(ctx, ExistingWorkPolicy.KEEP);
    }

    /** Runs once after the call log changes (a call ended); re-armed after every run. */
    static void watchCallLog(Context ctx, ExistingWorkPolicy policy) {
        Constraints c = new Constraints.Builder()
            .setRequiredNetworkType(NetworkType.CONNECTED)
            .addContentUriTrigger(CallLog.Calls.CONTENT_URI, true)
            .setTriggerContentUpdateDelay(Duration.ofSeconds(5))
            .setTriggerContentMaxDelay(Duration.ofMinutes(1))
            .build();
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(Job.class)
            .setConstraints(c)
            .setInputData(new Data.Builder().putBoolean("watch", true).build())
            .build();
        WorkManager.getInstance(ctx).enqueueUniqueWork(TRIGGER, policy, req);
    }

    /** A run as soon as the phone is online (app opened). */
    static void soon(Context ctx) {
        OneTimeWorkRequest req = new OneTimeWorkRequest.Builder(Job.class)
            .setConstraints(online())
            .setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
            .build();
        WorkManager.getInstance(ctx).enqueueUniqueWork(NOW, ExistingWorkPolicy.KEEP, req);
    }

    static void cancel(Context ctx) {
        WorkManager wm = WorkManager.getInstance(ctx);
        wm.cancelUniqueWork(PERIODIC);
        wm.cancelUniqueWork(TRIGGER);
        wm.cancelUniqueWork(NOW);
    }

    /** The WorkManager job. */
    public static final class Job extends Worker {

        public Job(@NonNull Context context, @NonNull WorkerParameters params) {
            super(context, params);
        }

        @NonNull
        @Override
        public Result doWork() {
            Context ctx = getApplicationContext();
            Outcome out = run(ctx);
            if (getInputData().getBoolean("watch", false) && CallSyncStore.get(ctx).configured()) {
                // Arm the call log watch again; it starts after this run finishes.
                watchCallLog(ctx, ExistingWorkPolicy.APPEND_OR_REPLACE);
            }
            return out.retry ? Result.retry() : Result.success();
        }
    }
}
