package com.mangoflo.crm;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Field day route for the website (frontend/src/features/field/tracker.ts): the phone records GPS
 * points with the screen off; the page collects them with takePoints() and sends them as before.
 */
@CapacitorPlugin(name = "FieldTracker")
public class FieldTrackerPlugin extends Plugin {

    @PluginMethod
    public void start(PluginCall call) {
        if (!TrackingService.hasLocationPermission(getContext())) {
            call.reject("Location permission is off. Allow location for MangoFlo to record the route.", "NO_PERMISSION");
            return;
        }
        int intervalSec = Math.max(15, call.getInt("intervalSec", 60));
        try {
            TrackingService.start(getContext(), intervalSec);
            call.resolve(status());
        } catch (RuntimeException e) {
            call.reject("Could not start route recording: " + e.getMessage());
        }
    }

    @PluginMethod
    public void stop(PluginCall call) {
        TrackingService.stop(getContext());
        call.resolve(status());
    }

    /** Points recorded since the last call (oldest first); they are removed from the phone. */
    @PluginMethod
    public void takePoints(PluginCall call) {
        JSONArray points = TrackStore.get(getContext()).take();
        JSObject res = new JSObject();
        res.put("points", points);
        call.resolve(res);
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(status());
    }

    private JSObject status() {
        TrackStore store = TrackStore.get(getContext());
        JSObject res = new JSObject();
        res.put("running", store.running());
        res.put("intervalSec", store.intervalSec());
        res.put("queued", store.queued());
        JSONObject fix = store.lastFix();
        if (fix != null) {
            try {
                res.put("lastFix", JSObject.fromJSONObject(fix));
            } catch (JSONException e) {
                // No last fix to show.
            }
        }
        return res;
    }
}
