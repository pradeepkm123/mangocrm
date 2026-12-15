package com.mangoflo.crm;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * What call sync remembers on this phone: the device token (app-private storage, never backed up),
 * the call log position already sent, and the last result to show in the app.
 */
final class CallSyncStore {

    private static final String FILE = "call_sync";
    private final SharedPreferences p;

    private CallSyncStore(Context ctx) {
        p = ctx.getApplicationContext().getSharedPreferences(FILE, Context.MODE_PRIVATE);
    }

    static CallSyncStore get(Context ctx) {
        return new CallSyncStore(ctx);
    }

    boolean configured() {
        return token() != null && !p.getBoolean("revoked", false);
    }

    String token() {
        return p.getString("token", null);
    }

    /** A new device token from POST /calls/devices: start from calls of the last 24 hours. */
    void configure(String token, String deviceId, String deviceName, String userName) {
        p
            .edit()
            .clear()
            .putString("token", token)
            .putString("deviceId", deviceId)
            .putString("deviceName", deviceName)
            .putString("userName", userName)
            .putLong("sinceMs", System.currentTimeMillis() - 24L * 60 * 60 * 1000)
            .putLong("lastId", 0)
            .apply();
    }

    void clear() {
        p.edit().clear().apply();
    }

    long sinceMs() {
        return p.getLong("sinceMs", 0);
    }

    long lastId() {
        return p.getLong("lastId", 0);
    }

    void advance(long lastId) {
        p.edit().putLong("lastId", lastId).apply();
    }

    /** The server no longer accepts this phone (signed out in the CRM, account off, or plan change). */
    void markRevoked(String message) {
        p.edit().putBoolean("revoked", true).putString("lastError", message).putLong("lastErrorAt", System.currentTimeMillis()).apply();
    }

    void setError(String message) {
        p.edit().putString("lastError", message).putLong("lastErrorAt", System.currentTimeMillis()).apply();
    }

    void setServerStatus(JSONObject status) {
        p.edit().putString("server", status.toString()).apply();
    }

    /**
     * A finished run. The counts are kept from the last run that sent calls, so a later run with
     * nothing new (the app opening, the 15-minute check) does not hide them.
     */
    void setResult(int received, int created, int callLeads, int missed) {
        long now = System.currentTimeMillis();
        SharedPreferences.Editor e = p.edit().putLong("lastSyncAt", now).remove("lastError").remove("lastErrorAt");
        if (received > 0) {
            e.putLong("sentAt", now).putInt("received", received).putInt("created", created).putInt("callLeads", callLeads).putInt("missed", missed);
        }
        e.apply();
    }

    /** Everything the app page shows. */
    JSONObject toJson() throws JSONException {
        JSONObject o = new JSONObject();
        o.put("configured", configured());
        o.put("revoked", p.getBoolean("revoked", false));
        o.put("deviceId", p.getString("deviceId", null));
        o.put("deviceName", p.getString("deviceName", null));
        o.put("userName", p.getString("userName", null));
        long at = p.getLong("lastSyncAt", 0);
        if (at > 0) {
            JSONObject last = new JSONObject();
            last.put("at", at);
            long sentAt = p.getLong("sentAt", 0);
            if (sentAt > 0) {
                last.put("sentAt", sentAt);
                last.put("received", p.getInt("received", 0));
                last.put("created", p.getInt("created", 0));
                last.put("callLeads", p.getInt("callLeads", 0));
                last.put("missed", p.getInt("missed", 0));
            }
            o.put("lastSync", last);
        }
        String error = p.getString("lastError", null);
        if (error != null) {
            o.put("lastError", error);
            o.put("lastErrorAt", p.getLong("lastErrorAt", 0));
        }
        String server = p.getString("server", null);
        if (server != null) o.put("server", new JSONObject(server));
        return o;
    }
}
