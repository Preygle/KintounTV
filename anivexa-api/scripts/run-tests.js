import { spawnSync } from "node:child_process";

// Persistent local provider caches are useful for the app but make fixture IDs
// leak between test runs. Keep test behavior hermetic even on a developer PC.
const result = spawnSync(process.execPath, ["--test", ...process.argv.slice(2)], {
  stdio: "inherit",
  env: { ...process.env, CACHE_ENABLED: "false" },
});

if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
