package com.mangoflo.crm;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONException;
import org.json.JSONObject;

/** Small JSON client for the MangoFlo API used by background work (no WebView involved). */
final class Http {

    /** A reply from the API: status code and parsed body (empty object when the body is not JSON). */
    static final class Reply {

        final int status;
        final JSONObject body;

        Reply(int status, JSONObject body) {
            this.status = status;
            this.body = body;
        }

        boolean ok() {
            return status >= 200 && status < 300;
        }

        /** The API's error message ({ error: { message } }), or a plain one from the status code. */
        String message() {
            JSONObject err = body.optJSONObject("error");
            String m = err != null ? err.optString("message", "") : "";
            return m.isEmpty() ? "The server answered " + status : m;
        }
    }

    private Http() {}

    static Reply send(String method, String url, String authorization, JSONObject json) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        try {
            c.setRequestMethod(method);
            // Render's free plan can take close to a minute to wake the API.
            c.setConnectTimeout(30_000);
            c.setReadTimeout(75_000);
            c.setRequestProperty("Accept", "application/json");
            c.setRequestProperty("User-Agent", "MangoFlo-Android/" + BuildConfig.VERSION_NAME);
            if (authorization != null) c.setRequestProperty("Authorization", authorization);
            if (json != null) {
                byte[] bytes = json.toString().getBytes(StandardCharsets.UTF_8);
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                c.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = c.getOutputStream()) {
                    out.write(bytes);
                }
            }
            int status = c.getResponseCode();
            InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
            String text = in == null ? "" : read(in);
            JSONObject body;
            try {
                body = text.isEmpty() ? new JSONObject() : new JSONObject(text);
            } catch (JSONException e) {
                body = new JSONObject();
            }
            return new Reply(status, body);
        } finally {
            c.disconnect();
        }
    }

    private static String read(InputStream in) throws IOException {
        try (InputStream s = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = s.read(buf)) != -1) out.write(buf, 0, n);
            return out.toString(StandardCharsets.UTF_8.name());
        }
    }
}
