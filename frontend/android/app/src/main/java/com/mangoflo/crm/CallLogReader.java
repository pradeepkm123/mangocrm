package com.mangoflo.crm;

import android.Manifest;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.provider.CallLog;
import android.telephony.SubscriptionInfo;
import android.telephony.SubscriptionManager;
import androidx.core.content.ContextCompat;
import java.time.Instant;
import java.time.OffsetDateTime;
import java.time.ZoneId;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Reads the phone's call log in the upload format of POST /api/v1/calls/ingest.
 * Rows are read in call log order (_ID), so a call written late (for example a long call that
 * ended after a missed one) is never skipped.
 */
final class CallLogReader {

    /** One batch: the calls to send and the highest call log row read (sent or skipped). */
    static final class Batch {

        final List<JSONObject> calls = new ArrayList<>();
        long lastId;
        boolean more;
    }

    private static final class Sim {

        final int slot;
        final String label;

        Sim(int slot, String label) {
            this.slot = slot;
            this.label = label;
        }
    }

    private CallLogReader() {}

    static boolean allowed(Context ctx) {
        return ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_CALL_LOG) == PackageManager.PERMISSION_GRANTED;
    }

    /** Up to `limit` calls after row `afterId` that started at or after `sinceMs`. */
    static Batch read(Context ctx, long afterId, long sinceMs, int limit) throws JSONException {
        Batch batch = new Batch();
        batch.lastId = afterId;
        Map<String, Sim> sims = sims(ctx);
        String[] cols = {
            CallLog.Calls._ID,
            CallLog.Calls.NUMBER,
            CallLog.Calls.TYPE,
            CallLog.Calls.DATE,
            CallLog.Calls.DURATION,
            CallLog.Calls.CACHED_NAME,
            CallLog.Calls.PHONE_ACCOUNT_ID,
            CallLog.Calls.NUMBER_PRESENTATION,
        };
        String where = CallLog.Calls._ID + " > ? AND " + CallLog.Calls.DATE + " >= ?";
        String[] args = { String.valueOf(afterId), String.valueOf(sinceMs) };
        try (Cursor c = ctx.getContentResolver().query(CallLog.Calls.CONTENT_URI, cols, where, args, CallLog.Calls._ID + " ASC")) {
            if (c == null) return batch;
            while (c.moveToNext()) {
                if (batch.calls.size() >= limit) {
                    batch.more = true;
                    break;
                }
                batch.lastId = c.getLong(0);
                String direction = direction(c.getInt(2));
                String number = c.getString(1);
                // Private and unknown numbers, voicemail and calls answered on another device are not sent.
                if (direction == null || c.getInt(7) != CallLog.Calls.PRESENTATION_ALLOWED || !hasDigits(number)) continue;
                JSONObject call = new JSONObject();
                call.put("number", clip(number.trim(), 32));
                call.put("direction", direction);
                call.put("startedAt", OffsetDateTime.ofInstant(Instant.ofEpochMilli(c.getLong(3)), ZoneId.systemDefault()).toString());
                call.put("durationSec", Math.max(0, Math.min(86_400, c.getLong(4))));
                String name = c.getString(5);
                if (name != null && !name.trim().isEmpty()) call.put("name", clip(name.trim(), 120));
                Sim sim = c.getString(6) == null ? null : sims.get(c.getString(6));
                if (sim != null) {
                    call.put("simSlot", sim.slot);
                    if (sim.label != null && !sim.label.isEmpty()) call.put("simLabel", clip(sim.label, 40));
                }
                batch.calls.add(call);
            }
        }
        return batch;
    }

    private static String direction(int type) {
        switch (type) {
            case CallLog.Calls.INCOMING_TYPE:
                return "incoming";
            case CallLog.Calls.OUTGOING_TYPE:
                return "outgoing";
            case CallLog.Calls.MISSED_TYPE:
                return "missed";
            case CallLog.Calls.REJECTED_TYPE:
                return "rejected";
            default:
                // Voicemail, blocked and answered-elsewhere calls are not sent.
                return null;
        }
    }

    /**
     * SIM slot and name for each phone account id. Needs "Phone" permission; without it calls are
     * sent without SIM details (the CRM then treats them as on the tracked SIM).
     */
    private static Map<String, Sim> sims(Context ctx) {
        Map<String, Sim> out = new HashMap<>();
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) return out;
        try {
            SubscriptionManager sm = ctx.getSystemService(SubscriptionManager.class);
            List<SubscriptionInfo> list = sm == null ? null : sm.getActiveSubscriptionInfoList();
            if (list == null) return out;
            for (SubscriptionInfo s : list) {
                CharSequence name = s.getDisplayName() != null ? s.getDisplayName() : s.getCarrierName();
                Sim sim = new Sim(s.getSimSlotIndex() + 1, name == null ? null : name.toString().trim());
                // Phones store either the subscription id or the SIM's ICCID as the account id.
                out.put(String.valueOf(s.getSubscriptionId()), sim);
                String icc = s.getIccId();
                if (icc != null && !icc.isEmpty()) out.put(icc, sim);
            }
        } catch (SecurityException e) {
            // Permission removed while reading: send without SIM details.
        }
        return out;
    }

    private static boolean hasDigits(String s) {
        if (s == null) return false;
        for (int i = 0; i < s.length(); i++) if (Character.isDigit(s.charAt(i))) return true;
        return false;
    }

    private static String clip(String s, int max) {
        return s.length() <= max ? s : s.substring(0, max);
    }
}
