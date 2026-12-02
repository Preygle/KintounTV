// Build the KintounTV Android APK with the plain SDK tools (no Gradle):
// web bundle -> assets/web, aapt2 (resources + manifest), javac + d8 (code), zipalign, apksigner.
// Usage: node android/build.mjs [--debug]   (--debug: debuggable build, enables WebView DevTools over USB)
// Needs: Android SDK (platforms;android-35, build-tools;35.0.0) at %LOCALAPPDATA%\Android\Sdk or
// ANDROID_HOME, and a JDK (JAVA_HOME).
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const androidDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.dirname(androidDir);
const out = path.join(androidDir, "build");
const sdk = process.env.ANDROID_HOME || path.join(process.env.LOCALAPPDATA, "Android", "Sdk");
const bt = path.join(sdk, "build-tools", "35.0.0");
const androidJar = path.join(sdk, "platforms", "android-35", "android.jar");
const javaHome = process.env.JAVA_HOME || "C:\\Program Files\\Java\\jdk-21";
const env = { ...process.env, JAVA_HOME: javaHome, PATH: `${path.join(javaHome, "bin")}${path.delimiter}${process.env.PATH}` };
const tool = (name) => path.join(bt, process.platform === "win32" ? (name === "d8" || name === "apksigner" ? `${name}.bat` : `${name}.exe`) : name);
const run = (cmd, args, opts = {}) =>
  execFileSync(cmd, args, { stdio: "inherit", env, shell: process.platform === "win32" && /\.(bat|cmd)$|^npm$/.test(cmd), ...opts });

const pkg = JSON.parse(fs.readFileSync(path.join(rootDir, "package.json"), "utf8"));
const versionCode = Math.floor(Date.now() / 60000) - 29_000_000; // increases with every build
const versionName = pkg.version;
const appData = process.env.LOCALAPPDATA || process.env.HOME || rootDir;
const vendorCache = path.join(appData, "KintounTV", "android", "vendor");
const NODE_MOBILE_VERSION = "24.20.0-0";
const NODE_MOBILE_URL = `https://github.com/digidem/nodejs-mobile/releases/download/v${NODE_MOBILE_VERSION}/nodejs-mobile-android-${NODE_MOBILE_VERSION}.zip`;
const NODE_MOBILE_SHA256 = "f5ffbaf4f2679fa9180b0758c637c2f8fc8828300f95129badf213a028fb37bb";
const JNA_VERSION = "5.17.0";
const JNA_URL = `https://repo.maven.apache.org/maven2/net/java/dev/jna/jna/${JNA_VERSION}/jna-${JNA_VERSION}.aar`;
const JNA_SHA256 = "4dbeffffa665d97ad5aa7eee297531d3c841a86716ab7f774fd6956422b3cf38";
const LIBCXX_VERSION = "29.0.14206865";
const LIBCXX_URL = `https://repo.maven.apache.org/maven2/dev/atsushieno/libcxx-provider/${LIBCXX_VERSION}/libcxx-provider-${LIBCXX_VERSION}.aar`;
const LIBCXX_SHA256 = "2db9eece0483d6e1afecfb12d7281792b815700a7942d75ba0372dd32a921e91";
const ANDROID_ABIS = ["arm64-v8a", "armeabi-v7a", "x86_64"];

function sha256(file) {
  return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
}

async function downloadVerified(fileName, url, expectedHash) {
  fs.mkdirSync(vendorCache, { recursive: true });
  const destination = path.join(vendorCache, fileName);
  if (fs.existsSync(destination) && sha256(destination) === expectedHash) return destination;
  const temporary = `${destination}.part`;
  fs.rmSync(temporary, { force: true });
  console.log(`> Downloading ${fileName}`);
  const response = await fetch(url, { redirect: "follow" });
  if (!response.ok || !response.body) throw new Error(`Could not download ${url} (HTTP ${response.status})`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temporary));
  if (sha256(temporary) !== expectedHash) {
    fs.rmSync(temporary, { force: true });
    throw new Error(`SHA-256 mismatch for ${fileName}`);
  }
  fs.renameSync(temporary, destination);
  return destination;
}

function extractZip(zip, destination, entries) {
  fs.mkdirSync(destination, { recursive: true });
  run("tar", ["-xf", zip, "-C", destination, ...entries]);
}

function listFiles(dir, ext) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(p, ext) : p.endsWith(ext) ? [p] : [];
  });
}

console.log("> Building web bundle");
run("npm", ["run", "build"], { cwd: rootDir });

fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(path.join(out, "assets"), { recursive: true });
fs.cpSync(path.join(rootDir, "dist"), path.join(out, "assets", "web"), { recursive: true });

console.log("> Preparing embedded Anivexa and Android runtime");
const [nodeMobileZip, jnaAar, libcxxAar] = await Promise.all([
  downloadVerified(`nodejs-mobile-android-${NODE_MOBILE_VERSION}.zip`, NODE_MOBILE_URL, NODE_MOBILE_SHA256),
  downloadVerified(`jna-${JNA_VERSION}.aar`, JNA_URL, JNA_SHA256),
  downloadVerified(`libcxx-provider-${LIBCXX_VERSION}.aar`, LIBCXX_URL, LIBCXX_SHA256),
]);
const apiSource = path.join(rootDir, "anivexa-api");
const apiAssets = path.join(out, "assets", "anivexa");
fs.cpSync(apiSource, apiAssets, {
  recursive: true,
  filter(source) {
    const relative = path.relative(apiSource, source);
    if (!relative) return true;
    const parts = relative.split(path.sep);
    return !parts.some((part) => ["node_modules", "scripts", "test", ".cache"].includes(part))
      && ![".env", ".env.example", ".gitignore"].includes(path.basename(source));
  },
});
run("npm", ["ci", "--prefix", apiAssets, "--omit=dev", "--os=android", "--cpu=arm64", "--ignore-scripts"]);

const vendorStage = path.join(out, "vendor-stage");
extractZip(nodeMobileZip, vendorStage, ANDROID_ABIS.map((abi) => `bin/${abi}/libnode.so`));
extractZip(jnaAar, vendorStage, ["classes.jar", ...ANDROID_ABIS.map((abi) => `jni/${abi}/libjnidispatch.so`)]);
extractZip(libcxxAar, vendorStage, ANDROID_ABIS.map((abi) => `jni/${abi}/libc++_shared.so`));
const jnaClasses = path.join(vendorStage, "classes.jar");
for (const abi of ANDROID_ABIS) {
  const nativeDir = path.join(out, "lib", abi);
  fs.mkdirSync(nativeDir, { recursive: true });
  fs.copyFileSync(path.join(vendorStage, "bin", abi, "libnode.so"), path.join(nativeDir, "libnode.so"));
  fs.copyFileSync(path.join(vendorStage, "jni", abi, "libjnidispatch.so"), path.join(nativeDir, "libjnidispatch.so"));
  fs.copyFileSync(path.join(vendorStage, "jni", abi, "libc++_shared.so"), path.join(nativeDir, "libc++_shared.so"));
}

console.log("> Resources + manifest (aapt2)");
run(tool("aapt2"), ["compile", "--dir", path.join(androidDir, "res"), "-o", path.join(out, "res.zip")]);
run(tool("aapt2"), [
  "link", "-o", path.join(out, "base.apk"), "-I", androidJar,
  "--manifest", path.join(androidDir, "AndroidManifest.xml"),
  "--min-sdk-version", "24", "--target-sdk-version", "34",
  "--version-code", String(versionCode), "--version-name", versionName,
  ...(process.argv.includes("--debug") ? ["--debug-mode"] : []),
  path.join(out, "res.zip"),
]);

console.log("> Compiling Java (javac + d8)");
const classes = path.join(out, "classes");
run(path.join(javaHome, "bin", "javac"), [
  "-source", "8", "-target", "8", "-bootclasspath", androidJar, "-Xlint:-options", "-encoding", "UTF-8",
  "-classpath", jnaClasses,
  "-d", classes, ...listFiles(path.join(androidDir, "src"), ".java"),
]);
fs.mkdirSync(path.join(out, "dex"));
run(tool("d8"), ["--release", "--min-api", "24", "--lib", androidJar, "--classpath", jnaClasses, "--output", path.join(out, "dex"), ...listFiles(classes, ".class"), jnaClasses]);
// aapt adds the dex with the same zip layout aapt2 produced (run from the dex dir so the entry is "classes.dex").
run(tool("aapt"), ["add", path.join(out, "base.apk"), "classes.dex"], { cwd: path.join(out, "dex"), stdio: "ignore" });
// Web assets are added the same way with explicit forward-slash names: aapt2 -A on Windows writes
// backslash entry names ("assets/web\assets\x.js"), which Android's AssetManager can't find.
const webFiles = listFiles(path.join(out, "assets"), "").map((f) => path.relative(out, f).split(path.sep).join("/"));
run(tool("aapt"), ["add", path.join(out, "base.apk"), ...webFiles], { cwd: out, stdio: "ignore" });
const nativeFiles = listFiles(path.join(out, "lib"), ".so").map((f) => path.relative(out, f).split(path.sep).join("/"));
run(tool("aapt"), ["add", path.join(out, "base.apk"), ...nativeFiles], { cwd: out, stdio: "ignore" });

console.log("> Align + sign");
run(tool("zipalign"), ["-p", "-f", "16", path.join(out, "base.apk"), path.join(out, "aligned.apk")]);
// One release key, created once and kept outside the repo: updates must be signed with the same key,
// so back this folder up — losing it means users have to uninstall before installing an update.
const keyDir = path.join(process.env.LOCALAPPDATA, "KintounTV", "android");
const keystore = path.join(keyDir, "kintountv-release.jks");
const passFile = path.join(keyDir, "kintountv-release.pass");
if (!fs.existsSync(keystore)) {
  fs.mkdirSync(keyDir, { recursive: true });
  fs.writeFileSync(passFile, crypto.randomBytes(18).toString("base64url"));
  const pass = fs.readFileSync(passFile, "utf8");
  run(path.join(javaHome, "bin", "keytool"), [
    "-genkeypair", "-keystore", keystore, "-storepass", pass, "-keypass", pass, "-alias", "kintountv",
    "-keyalg", "RSA", "-keysize", "2048", "-validity", "10000", "-dname", "CN=KintounTV",
  ], { stdio: "ignore" });
}
const apk = path.join(out, "KintounTV.apk");
// Key password = keystore password (passing the same file twice would make apksigner read line 2).
run(tool("apksigner"), ["sign", "--ks", keystore, "--ks-pass", `file:${passFile}`, "--out", apk, path.join(out, "aligned.apk")]);
run(tool("apksigner"), ["verify", apk]);
console.log(`  ${apk} (${(fs.statSync(apk).size / 1048576).toFixed(1)} MB, versionCode ${versionCode})`);
