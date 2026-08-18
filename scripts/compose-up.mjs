#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const serviceName = process.env.HOMELAB_PEPPER_SERVICE || "homelab-homebox-api-pepper";
const accountName = process.env.HOMELAB_KEYCHAIN_ACCOUNT || process.env.USER;
const projectDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

let pepper;
try {
  pepper = execFileSync("/usr/bin/security", [
    "find-generic-password",
    "-a",
    accountName,
    "-s",
    serviceName,
    "-w",
  ], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch {
  console.error(`Missing macOS Keychain item: ${serviceName}`);
  process.exit(1);
}

if (Buffer.byteLength(pepper) < 32) {
  console.error(`Keychain item ${serviceName} is shorter than 32 bytes.`);
  process.exit(1);
}

const composeArgs = process.argv.slice(2);
const result = spawnSync("docker", ["compose", ...(composeArgs.length ? composeArgs : ["up", "-d"])], {
  cwd: projectDir,
  env: { ...process.env, HBOX_AUTH_API_KEY_PEPPER: pepper },
  stdio: "inherit",
});

process.exit(result.status ?? 1);
