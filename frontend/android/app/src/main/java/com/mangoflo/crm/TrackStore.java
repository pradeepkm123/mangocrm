package com.mangoflo.crm;

import android.content.Context;
import android.content.SharedPreferences;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * GPS points recorded during a field day, kept until the app's page sends them
 * (POST /api/v1/field/track). Saved to app storage so a closed page or a restart loses nothing.
 */
final class TrackStore {

    static final int MAX_POINTS = 2000;
    private static final Object LOCK = new Object();
    private final SharedPreferences p;

    private TrackStore(Context ctx) {
        p = ctx.getApplicationContext().getSharedPreferences("field_track", Context.MODE_PRIVATE);
    }

    static TrackStore get(Context ctx) {
        return new TrackStore(ctx);
    }

    void setRunning(boolean running, int intervalSec) {
        p.edit().putBoolean("running", running).putInt("intervalSec", intervalSec).apply();
    }

    boolean running() {
        return p.getBoolean("running", false);
    }

    int intervalSec() {
        return p.getInt("intervalSec", 60);
    }

    long lastKeptAt() {
        return p.getLong("lastKeptAt", 0);
    }

    void add(double lat, double lng, int accuracy, String at, long now) {
        synchronized (LOCK) {
            JSONArray all = points();
            try {
                JSONObject o = new JSONObject();
                o.put("lat", Math.round(lat * 1e6) / 1e6);
                o.put("lng", Math.round(lng * 1e6) / 1e6);
                o.put("accuracy", accuracy);
                o.put("at", at);
                all.put(o);
                // Keep the newest points if the page has not collected them for a long time.
                while (all.length() > MAX_POINTS) all.remove(0);
                p.edit().putString("points", all.toString()).putLong("lastKeptAt", now).putString("lastFix", o.toString()).apply();
            } catch (JSONException e) {
                // A point that cannot be stored is skipped; the next fix follows within seconds.
            }
        }
    }

    /** Returns the waiting points and removes them. */
    JSONArray take() {
        synchronized (LOCK) {
            JSONArray all = points();
            p.edit().remove("points").apply();
            return all;
        }
    }

    int queued() {
        synchronized (LOCK) {
            return points().length();
        }
    }

    JSONObject lastFix() {
        String s = p.getString("lastFix", null);
        try {
            return s == null ? null : new JSONObject(s);
        } catch (JSONException e) {
            return null;
        }
    }

    private JSONArray points() {
        try {
            return new JSONArray(p.getString("points", "[]"));
        } catch (JSONException e) {
            return new JSONArray();
        }
    }
}
