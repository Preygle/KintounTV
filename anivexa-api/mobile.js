import { rmSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const projectDir = dirname(fileURLToPath(import.meta.url));
const appFilesDir = resolve(projectDir, "..");
// The APK extracts this project into <filesDir>/anivexa, so the private
// socket has a stable location independent of Node Mobile's argv handling.
const socketPath = resolve(appFilesDir, "anivexa.sock");

if (!process.argv[2] || !socketPath.startsWith(appFilesDir + sep)) {
  throw new Error("Anivexa requires an app-private Unix socket path");
}

process.chdir(projectDir);
process.env.ANIVEXA_SOCKET = socketPath;
process.env.CACHE_ENABLED = "true";
process.env.KINTOUN_ANDROID = "1";
process.env.PORT = "4000";
process.env.BASE_PATH = "";

// A previous app process may have been killed without removing its socket file.
rmSync(socketPath, { force: true });
await import("./server.js");
