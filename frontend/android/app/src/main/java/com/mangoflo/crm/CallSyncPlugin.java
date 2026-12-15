package com.mangoflo.crm;

import android.Manifest;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONException;

/**
 * Call log sync for the website's "Call leads → Phones → This phone" panel. The page registers the
 * phone with the signed-in user's session (POST /calls/devices) and hands the device token here;
 * from then on the phone sends calls by itself, even when the app is closed.
 */
@CapacitorPlugin(
    name = "CallSync",
    permissions = {
        @Permission(alias = "callLog", strings = { Manifest.permission.READ_CALL_LOG }),
        // Only used to tell SIM 1 from SIM 2.
        @Permission(alias = "phone", strings = { Manifest.permission.READ_PHONE_STATE }),
    }
)
public class CallSyncPlugin extends Plugin {

    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @Override
    protected void handleOnResume() {
        if (CallSyncStore.get(getContext()).configured()) CallSync.soon(getContext());
    }

    @PluginMethod
    public void status(PluginCall call) {
        call.resolve(status());
    }

    @PluginMethod
    public void configure(PluginCall call) {
        String token = call.getString("token");
        if (token == null || !token.startsWith("cdv_")) {
            call.reject("A device token from Call leads → Phones is needed");
            return;
        }
        CallSyncStore.get(getContext()).configure(token, call.getString("deviceId"), call.getString("deviceName"), call.getString("userName"));
        CallSync.schedule(getContext());
        // The first upload can take a while on a sleeping server: answer now, the page polls status().
        CallSync.soon(getContext());
        call.resolve(status());
    }

    /** Sends new calls now and answers with the result. */
    @PluginMethod
    public void syncNow(PluginCall call) {
        worker.execute(() -> {
            CallSync.Outcome out = CallSync.run(getContext());
            JSObject res = status();
            res.put("ok", out.error == null);
            if (out.error != null) res.put("error", out.error);
            res.put("sent", out.received);
            res.put("created", out.created);
            call.resolve(res);
        });
    }

    /** Forget the token on this phone (the page also signs the phone out in the CRM). */
    @PluginMethod
    public void clear(PluginCall call) {
        CallSync.cancel(getContext());
        CallSyncStore.get(getContext()).clear();
        call.resolve(status());
    }

    private JSObject status() {
        JSObject res = new JSObject();
        try {
            res = JSObject.fromJSONObject(CallSyncStore.get(getContext()).toJson());
        } catch (JSONException e) {
            res.put("configured", false);
        }
        res.put("uploadUrl", CallSync.ingestUrl());
        res.put("deviceModel", CallSync.deviceModel());
        return res;
    }
}
