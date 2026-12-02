package app.kintountv.player;

import android.net.LocalSocket;
import android.net.LocalSocketAddress;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.io.File;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** HTTP over the app-private Unix socket owned by the embedded Anivexa Node runtime. */
final class AnivexaBridge {
    private static final int MAX_HEADERS = 64 << 10;
    private static final int MAX_BODY = 32 << 20;

    static final class Response {
        final int status;
        final String contentType;
        final byte[] body;

        Response(int status, String contentType, byte[] body) {
            this.status = status;
            this.contentType = contentType;
            this.body = body;
        }
    }

    private AnivexaBridge() {}

    static Response request(File socketFile, String method, String path) throws IOException {
        if (!"GET".equals(method) || path == null || !path.startsWith("/") || path.indexOf('\r') >= 0 || path.indexOf('\n') >= 0) {
            throw new IOException("invalid embedded Anivexa request");
        }
        long deadline = System.currentTimeMillis() + 15_000;
        IOException last = null;
        while (System.currentTimeMillis() < deadline) {
            LocalSocket socket = new LocalSocket();
            try {
                socket.connect(new LocalSocketAddress(socketFile.getAbsolutePath(), LocalSocketAddress.Namespace.FILESYSTEM));
                socket.setSoTimeout(20_000);
                OutputStream out = socket.getOutputStream();
                out.write((method + " " + path + " HTTP/1.1\r\nHost: localhost\r\nAccept: application/json\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return readResponse(new BufferedInputStream(socket.getInputStream()));
            } catch (IOException e) {
                last = e;
                try {
                    Thread.sleep(200);
                } catch (InterruptedException interrupted) {
                    Thread.currentThread().interrupt();
                    throw new IOException("interrupted waiting for embedded Anivexa", interrupted);
                }
            } finally {
                try { socket.close(); } catch (IOException ignored) {}
            }
        }
        throw new IOException("embedded Anivexa is not ready", last);
    }

    private static Response readResponse(InputStream in) throws IOException {
        ByteArrayOutputStream headerBytes = new ByteArrayOutputStream();
        int state = 0;
        while (headerBytes.size() < MAX_HEADERS) {
            int b = in.read();
            if (b < 0) throw new IOException("embedded Anivexa closed before its response headers");
            headerBytes.write(b);
            state = state == 0 && b == '\r' ? 1 : state == 1 && b == '\n' ? 2 : state == 2 && b == '\r' ? 3 : state == 3 && b == '\n' ? 4 : b == '\r' ? 1 : 0;
            if (state == 4) break;
        }
        if (state != 4) throw new IOException("embedded Anivexa response headers are too large");

        String[] lines = new String(headerBytes.toByteArray(), StandardCharsets.ISO_8859_1).split("\r\n");
        String[] statusLine = lines[0].split(" ", 3);
        if (statusLine.length < 2) throw new IOException("invalid embedded Anivexa status line");
        final int status;
        try { status = Integer.parseInt(statusLine[1]); }
        catch (NumberFormatException e) { throw new IOException("invalid embedded Anivexa status code", e); }

        Map<String, String> headers = new HashMap<>();
        for (int i = 1; i < lines.length; i++) {
            int colon = lines[i].indexOf(':');
            if (colon > 0) headers.put(lines[i].substring(0, colon).trim().toLowerCase(Locale.ROOT), lines[i].substring(colon + 1).trim());
        }
        byte[] body;
        if ("chunked".equalsIgnoreCase(headers.get("transfer-encoding"))) {
            body = readChunked(in);
        } else if (headers.containsKey("content-length")) {
            int length;
            try { length = Integer.parseInt(headers.get("content-length")); }
            catch (NumberFormatException e) { throw new IOException("invalid embedded Anivexa content length", e); }
            if (length < 0 || length > MAX_BODY) throw new IOException("embedded Anivexa response is too large");
            body = readExactly(in, length);
        } else {
            body = readToEnd(in);
        }
        return new Response(status, headers.getOrDefault("content-type", "application/json"), body);
    }

    private static byte[] readChunked(InputStream in) throws IOException {
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        while (true) {
            String line = readLine(in);
            int semicolon = line.indexOf(';');
            String rawSize = (semicolon < 0 ? line : line.substring(0, semicolon)).trim();
            final int size;
            try { size = Integer.parseInt(rawSize, 16); }
            catch (NumberFormatException e) { throw new IOException("invalid embedded Anivexa chunk size", e); }
            if (size < 0 || body.size() + size > MAX_BODY) throw new IOException("embedded Anivexa response is too large");
            if (size == 0) {
                while (!readLine(in).isEmpty()) { /* discard HTTP trailers */ }
                return body.toByteArray();
            }
            body.write(readExactly(in, size));
            if (in.read() != '\r' || in.read() != '\n') throw new IOException("invalid embedded Anivexa chunk terminator");
        }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        int previous = -1;
        while (line.size() < MAX_HEADERS) {
            int current = in.read();
            if (current < 0) throw new IOException("embedded Anivexa ended inside a chunked response");
            if (previous == '\r' && current == '\n') {
                byte[] bytes = line.toByteArray();
                return new String(bytes, 0, Math.max(0, bytes.length - 1), StandardCharsets.US_ASCII);
            }
            line.write(current);
            previous = current;
        }
        throw new IOException("embedded Anivexa response line is too large");
    }

    private static byte[] readExactly(InputStream in, int length) throws IOException {
        byte[] body = new byte[length];
        int at = 0;
        while (at < length) {
            int read = in.read(body, at, length - at);
            if (read < 0) throw new IOException("embedded Anivexa response ended early");
            at += read;
        }
        return body;
    }

    private static byte[] readToEnd(InputStream in) throws IOException {
        ByteArrayOutputStream body = new ByteArrayOutputStream();
        byte[] buffer = new byte[16 * 1024];
        int read;
        while ((read = in.read(buffer)) >= 0) {
            body.write(buffer, 0, read);
            if (body.size() > MAX_BODY) throw new IOException("embedded Anivexa response is too large");
        }
        return body.toByteArray();
    }
}
