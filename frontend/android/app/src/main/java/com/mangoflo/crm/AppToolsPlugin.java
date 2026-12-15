package com.mangoflo.crm;

import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.PowerManager;
import android.print.PrintAttributes;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Base64;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;

/**
 * Things a website cannot do inside an Android WebView: save downloads, open PDFs, print, and open
 * the phone's settings for this app.
 */
@CapacitorPlugin(name = "AppTools")
public class AppToolsPlugin extends Plugin {

    static final String FOLDER = "MangoFlo";

    @PluginMethod
    public void info(PluginCall call) {
        Context ctx = getContext();
        JSObject res = new JSObject();
        res.put("version", BuildConfig.VERSION_NAME);
        res.put("build", BuildConfig.VERSION_CODE);
        res.put("apiUrl", BuildConfig.API_URL);
        res.put("model", CallSync.deviceModel());
        res.put("android", Build.VERSION.RELEASE);
        // Firebase is set up only when the app was built with google-services.json.
        res.put("push", ctx.getResources().getIdentifier("google_app_id", "string", ctx.getPackageName()) != 0);
        call.resolve(res);
    }

    /**
     * Saves a file from the page (base64) to Downloads/MangoFlo, or with open=true to a private
     * temporary copy that is opened in another app (PDF viewer, spreadsheet app).
     */
    @PluginMethod
    public void saveFile(PluginCall call) {
        String name = safeName(call.getString("name", "download"));
        String mime = call.getString("mime", "application/octet-stream");
        String data = call.getString("data");
        boolean open = Boolean.TRUE.equals(call.getBoolean("open", false));
        if (data == null) {
            call.reject("No file data");
            return;
        }
        try {
            byte[] bytes = Base64.decode(data, Base64.DEFAULT);
            Uri uri = open ? writeTemp(name, bytes) : writeDownload(name, mime, bytes);
            JSObject res = new JSObject();
            res.put("uri", uri.toString());
            res.put("folder", open ? null : Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
            res.put("opened", open && view(uri, mime));
            call.resolve(res);
        } catch (IOException | IllegalArgumentException e) {
            call.reject("Could not save the file: " + e.getMessage());
        }
    }

    @PluginMethod
    public void openFile(PluginCall call) {
        String uri = call.getString("uri");
        if (uri == null) {
            call.reject("No file");
            return;
        }
        JSObject res = new JSObject();
        res.put("opened", view(Uri.parse(uri), call.getString("mime", "*/*")));
        call.resolve(res);
    }

    /** Prints the page as shown (Android's print screen also offers "Save as PDF"). */
    @PluginMethod
    public void print(PluginCall call) {
        String name = call.getString("name", "MangoFlo");
        getActivity()
            .runOnUiThread(() -> {
                PrintManager pm = (PrintManager) getActivity().getSystemService(Context.PRINT_SERVICE);
                pm.print(name, getBridge().getWebView().createPrintDocumentAdapter(name), new PrintAttributes.Builder().build());
                call.resolve();
            });
    }

    /** Opens the website again (used by the offline page). */
    @PluginMethod
    public void reload(PluginCall call) {
        getBridge().reload();
        call.resolve();
    }

    @PluginMethod
    public void openAppSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    /** Whether Android may pause the app in the background (which delays call sync). */
    @PluginMethod
    public void batteryStatus(PluginCall call) {
        PowerManager pm = (PowerManager) getContext().getSystemService(Context.POWER_SERVICE);
        JSObject res = new JSObject();
        res.put("restricted", pm != null && !pm.isIgnoringBatteryOptimizations(getContext().getPackageName()));
        call.resolve(res);
    }

    /** Asks Android to let the app run in the background ("No restrictions"). */
    @PluginMethod
    public void openBatterySettings(PluginCall call) {
        Context ctx = getContext();
        Intent ask = new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + ctx.getPackageName()));
        ask.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            ctx.startActivity(ask);
        } catch (ActivityNotFoundException e) {
            Intent list = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(list);
        }
        call.resolve();
    }

    private boolean view(Uri uri, String mime) {
        Intent i = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, mime);
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            getContext().startActivity(i);
            return true;
        } catch (ActivityNotFoundException e) {
            return false;
        }
    }

    private Uri writeDownload(String name, String mime, byte[] bytes) throws IOException {
        Context ctx = getContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            ContentResolver cr = ctx.getContentResolver();
            ContentValues v = new ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + FOLDER);
            Uri uri = cr.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
            if (uri == null) throw new IOException("Downloads is not available");
            try (OutputStream out = cr.openOutputStream(uri)) {
                if (out == null) throw new IOException("Downloads is not available");
                out.write(bytes);
            }
            return uri;
        }
        // Android 8–9: the app's own Downloads folder (no storage permission needed).
        File dir = new File(ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), FOLDER);
        return provide(write(dir, name, bytes));
    }

    private Uri writeTemp(String name, byte[] bytes) throws IOException {
        File dir = new File(getContext().getCacheDir(), "open");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) f.delete();
        return provide(write(dir, name, bytes));
    }

    private File write(File dir, String name, byte[] bytes) throws IOException {
        if (!dir.exists() && !dir.mkdirs()) throw new IOException("Cannot create " + dir);
        File f = new File(dir, name);
        try (FileOutputStream out = new FileOutputStream(f)) {
            out.write(bytes);
        }
        return f;
    }

    private Uri provide(File f) {
        return FileProvider.getUriForFile(getContext(), getContext().getPackageName() + ".fileprovider", f);
    }

    /** A plain file name: no folders, no characters Android's file systems refuse. */
    static String safeName(String raw) {
        String n = raw.replaceAll("[\\\\/:*?\"<>|\\x00-\\x1f]", "_").trim();
        if (n.isEmpty() || n.equals(".") || n.equals("..")) n = "download";
        return n.length() <= 120 ? n : n.substring(n.length() - 120);
    }
}
