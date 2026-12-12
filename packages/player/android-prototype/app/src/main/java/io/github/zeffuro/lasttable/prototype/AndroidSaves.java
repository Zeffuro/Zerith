package io.github.zeffuro.lasttable.prototype;

import android.os.Handler;
import android.os.Looper;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;
import android.system.StructStat;
import android.util.JsonReader;
import android.util.JsonToken;
import android.webkit.WebView;

import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.StringReader;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

final class AndroidSaves {
    private static final String BRIDGE_NAME = "zerithAndroidSaves";
    private static final int SLOT_COUNT = 24;
    private static final int MAX_SLOT_BYTES = 16 * 1024 * 1024;
    private static final int MAX_MESSAGE_CHARS = MAX_SLOT_BYTES * 6 + 128;
    private static final long MAX_REQUEST_ID = 9_007_199_254_740_991L;
    private static final Executor DISK = Executors.newSingleThreadExecutor();

    private final File directory;
    private final String origin;
    private final String page;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private boolean closed;

    AndroidSaves(File directory, String origin, String page) {
        this.directory = directory;
        this.origin = origin;
        this.page = page;
    }

    boolean attach(WebView webView) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            return false;
        }
        WebViewCompat.addWebMessageListener(webView, BRIDGE_NAME, Collections.singleton(origin),
            (view, message, sourceOrigin, isMainFrame, reply) -> {
                if (closed || !isMainFrame || !origin.equals(sourceOrigin.toString())
                    || !page.equals(view.getUrl()) || message.getType() != WebMessageCompat.TYPE_STRING
                    || (message.getPorts() != null && message.getPorts().length != 0)) {
                    return;
                }
                String data = message.getData();
                if (data != null && data.length() <= MAX_MESSAGE_CHARS) {
                    DISK.execute(() -> handleRequest(data, view, reply));
                }
            });
        return true;
    }

    void detach(WebView webView) {
        closed = true;
        if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            WebViewCompat.removeWebMessageListener(webView, BRIDGE_NAME);
        }
    }

    private void handleRequest(String data, WebView view, JavaScriptReplyProxy reply) {
        Map<String, Object> fields = new HashMap<>();
        boolean parsed = readFields(data, fields);
        if (!(fields.get("id") instanceof Long id) || id < 1 || id > MAX_REQUEST_ID) {
            return;
        }

        String op = fields.get("op") instanceof String name ? name : "";
        long slot = fields.get("slot") instanceof Long number ? number : 0;
        String value = fields.get("value") instanceof String text ? text : null;
        Object result = null;
        String error = "Invalid save request.";
        if (parsed) {
            try {
                if ("list".equals(op) && fields.size() == 2) {
                    result = listSlots();
                    error = null;
                } else if (slot >= 1 && slot <= SLOT_COUNT) {
                    if ("read".equals(op) && fields.size() == 3) {
                        result = readSlot((int) slot);
                        error = null;
                    } else if ("write".equals(op) && fields.size() == 4 && value != null && !value.isEmpty()) {
                        writeSlot((int) slot, value);
                        error = null;
                    }
                }
            } catch (IOException | ErrnoException failure) {
                error = "write".equals(op) ? "Could not save this slot. Try again."
                    : "Could not read saved games. Try again.";
            }
        }
        String message = response(id, result, error);
        ui.post(() -> {
            if (closed || !page.equals(view.getUrl())) {
                return;
            }
            if (WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
                reply.postMessage(message);
            }
        });
    }

    private static boolean readFields(String data, Map<String, Object> fields) {
        try (JsonReader json = new JsonReader(new StringReader(data))) {
            json.beginObject();
            while (json.hasNext()) {
                String name = json.nextName();
                if (fields.containsKey(name) || !isRequestField(name)) {
                    return false;
                }
                Object value = switch (json.peek()) {
                    case STRING -> json.nextString();
                    case NUMBER -> parseInteger(json.nextString());
                    default -> {
                        json.skipValue();
                        yield null;
                    }
                };
                fields.put(name, value);
            }
            json.endObject();
            return json.peek() == JsonToken.END_DOCUMENT;
        } catch (IOException | IllegalStateException invalid) {
            return false;
        }
    }

    private static boolean isRequestField(String name) {
        return "id".equals(name) || "op".equals(name) || "slot".equals(name) || "value".equals(name);
    }

    private static Long parseInteger(String text) {
        try {
            return Long.valueOf(text);
        } catch (NumberFormatException invalid) {
            return null;
        }
    }

    private static String response(long id, Object value, String error) {
        JSONObject response = new JSONObject();
        try {
            response.put("id", id);
            response.put("ok", error == null);
            if (error == null) {
                response.put("value", value == null ? JSONObject.NULL : value);
            } else {
                response.put("error", error);
            }
        } catch (JSONException impossible) {
            throw new IllegalStateException(impossible);
        }
        return response.toString();
    }

    private File slotFile(int slot) {
        return new File(directory, "slot-" + slot + ".json");
    }

    private static StructStat slotStat(File file) throws IOException, ErrnoException {
        try {
            StructStat stat = Os.lstat(file.getPath());
            if (!OsConstants.S_ISREG(stat.st_mode)) {
                throw new IOException("Save slot is not a file");
            }
            return stat;
        } catch (ErrnoException failure) {
            if (failure.errno == OsConstants.ENOENT) {
                return null;
            }
            throw failure;
        }
    }

    private JSONArray listSlots() throws IOException, ErrnoException {
        JSONArray slots = new JSONArray();
        for (int slot = 1; slot <= SLOT_COUNT; slot++) {
            if (slotStat(slotFile(slot)) != null) {
                slots.put(slot);
            }
        }
        return slots;
    }

    private String readSlot(int slot) throws IOException, ErrnoException {
        File file = slotFile(slot);
        StructStat stat = slotStat(file);
        if (stat == null) {
            return null;
        }
        if (stat.st_size > MAX_SLOT_BYTES) {
            throw new IOException("Save slot exceeds maximum size");
        }
        byte[] bytes = new byte[(int) stat.st_size];
        try (DataInputStream input = new DataInputStream(new FileInputStream(file))) {
            input.readFully(bytes);
        }
        return StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
    }

    private void writeSlot(int slot, String value) throws IOException, ErrnoException {
        if (value.length() > MAX_SLOT_BYTES) {
            throw new IOException("Save slot exceeds maximum size");
        }
        ByteBuffer bytes = StandardCharsets.UTF_8.newEncoder().encode(CharBuffer.wrap(value));
        if (bytes.remaining() > MAX_SLOT_BYTES) {
            throw new IOException("Save slot exceeds maximum size");
        }
        if (!directory.isDirectory() && !directory.mkdir() && !directory.isDirectory()) {
            throw new IOException("Could not create save directory");
        }

        File temporary = new File(directory, "pending.json");
        boolean replaced = false;
        try {
            try (FileOutputStream output = new FileOutputStream(temporary)) {
                var channel = output.getChannel();
                while (bytes.hasRemaining()) {
                    channel.write(bytes);
                }
                output.getFD().sync();
            }
            Os.rename(temporary.getPath(), slotFile(slot).getPath());
            replaced = true;
        } finally {
            if (!replaced) {
                temporary.delete();
            }
        }
    }
}
