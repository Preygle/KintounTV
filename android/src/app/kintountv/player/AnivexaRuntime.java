package app.kintountv.player;

import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.util.Log;

import com.sun.jna.Function;
import com.sun.jna.Memory;
import com.sun.jna.Native;
import com.sun.jna.NativeLibrary;
import com.sun.jna.Pointer;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicBoolean;

/** Starts Anivexa's Node 24 server in the APK process; no hosted playback server is required. */
final class AnivexaRuntime {
    private static final String TAG = "AnivexaRuntime";
    private static final AtomicBoolean STARTED = new AtomicBoolean(false);

    private AnivexaRuntime() {}

    static File socketFile(Context context) {
        return new File(context.getFilesDir(), "anivexa.sock");
    }

    static void start(Context context) {
        if (!STARTED.compareAndSet(false, true)) return;
        final Context app = context.getApplicationContext();
        Thread bootstrap = new Thread(new Runnable() {
            @Override
            public void run() {
                try {
                    File project = prepareProject(app);
                    File socket = socketFile(app);
                    System.setProperty("jna.library.path", app.getApplicationInfo().nativeLibraryDir);
                    System.loadLibrary("node");

                    Thread health = new Thread(new Runnable() {
                        @Override
                        public void run() {
                            try {
                                AnivexaBridge.Response response = AnivexaBridge.request(socket, "GET", "/_mobile/health");
                                if (response.status != 200) throw new IOException("health endpoint returned HTTP " + response.status);
                                Log.i(TAG, "Embedded API ready: " + new String(response.body, StandardCharsets.UTF_8));
                            } catch (Exception e) {
                                Log.e(TAG, "Embedded API did not become ready", e);
                            }
                        }
                    }, "anivexa-health");
                    health.start();
                    runNode(project, socket);
                    Log.e(TAG, "Embedded Node runtime exited");
                } catch (Throwable e) {
                    Log.e(TAG, "Could not start embedded Anivexa", e);
                }
            }
        }, "anivexa-runtime");
        bootstrap.start();
    }

    private static File prepareProject(Context context) throws Exception {
        File files = context.getFilesDir().getCanonicalFile();
        File project = new File(files, "anivexa").getCanonicalFile();
        if (!files.equals(project.getParentFile())) throw new IOException("unsafe embedded API directory");

        PackageInfo info = context.getPackageManager().getPackageInfo(context.getPackageName(), 0);
        int version = info.versionCode;
        SharedPreferences prefs = context.getSharedPreferences("anivexa-runtime", Context.MODE_PRIVATE);
        if (prefs.getInt("apk-version", -1) == version && hasRequiredApiFiles(project)) return project;

        deleteTree(project);
        if (!project.mkdirs() && !project.isDirectory()) throw new IOException("could not create embedded API directory");
        copyAsset(context, "anivexa", project, project);
        if (!hasRequiredApiFiles(project)) throw new IOException("embedded API entry files are missing or empty");
        prefs.edit().putInt("apk-version", version).apply();
        return project;
    }

    private static boolean hasRequiredApiFiles(File project) {
        for (String required : new String[]{"package.json", "mobile.js", "server.js"}) {
            File file = new File(project, required);
            if (!file.isFile() || file.length() == 0) return false;
        }
        return true;
    }

    private static void copyAsset(Context context, String assetPath, File destination, File root) throws IOException {
        String[] children = context.getAssets().list(assetPath);
        if (children != null && children.length > 0) {
            if (!destination.exists() && !destination.mkdirs()) throw new IOException("could not create " + destination);
            for (String child : children) copyAsset(context, assetPath + "/" + child, new File(destination, child), root);
            return;
        }

        File canonical = destination.getCanonicalFile();
        String prefix = root.getCanonicalPath() + File.separator;
        if (!canonical.getPath().startsWith(prefix)) throw new IOException("unsafe embedded API asset path");
        long copied = 0;
        try (InputStream in = context.getAssets().open(assetPath); FileOutputStream out = new FileOutputStream(canonical)) {
            byte[] buffer = new byte[32 * 1024];
            int read;
            while ((read = in.read(buffer)) != -1) {
                if (read == 0) {
                    int value = in.read();
                    if (value < 0) break;
                    out.write(value);
                    copied++;
                } else {
                    out.write(buffer, 0, read);
                    copied += read;
                }
            }
            out.getFD().sync();
        }
        if (assetPath.endsWith("/package.json") || assetPath.endsWith("/mobile.js") || assetPath.endsWith("/server.js")) {
            Log.i(TAG, "Copied embedded asset " + assetPath + " (" + copied + " bytes)");
        }
    }

    private static void deleteTree(File file) throws IOException {
        if (!file.exists()) return;
        File[] children = file.listFiles();
        if (children != null) for (File child : children) deleteTree(child);
        if (!file.delete()) throw new IOException("could not replace embedded API file: " + file.getName());
    }

    private static int runNode(File project, File socket) throws Exception {
        String[] argv = new String[]{"node", new File(project, "mobile.js").getAbsolutePath(), socket.getAbsolutePath()};
        int stringBytes = 0;
        byte[][] encoded = new byte[argv.length][];
        for (int i = 0; i < argv.length; i++) {
            encoded[i] = (argv[i] + "\0").getBytes(StandardCharsets.UTF_8);
            stringBytes += encoded[i].length;
        }

        // Node/libuv may rewrite argv[0], so keep every argument in one writable contiguous block.
        Memory strings = new Memory(stringBytes);
        Memory arguments = new Memory((long) (argv.length + 1) * Native.POINTER_SIZE);
        long offset = 0;
        for (int i = 0; i < encoded.length; i++) {
            strings.write(offset, encoded[i], 0, encoded[i].length);
            arguments.setPointer((long) i * Native.POINTER_SIZE, strings.share(offset));
            offset += encoded[i].length;
        }
        arguments.setPointer((long) argv.length * Native.POINTER_SIZE, Pointer.NULL);

        NativeLibrary node = NativeLibrary.getInstance("node");
        Function start = node.getFunction("_ZN4node5StartEiPPc");
        Log.i(TAG, "Starting bundled Node 24 in the app-private runtime thread");
        return start.invokeInt(new Object[]{argv.length, arguments});
    }
}
