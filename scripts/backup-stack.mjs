#!/usr/bin/env node

import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const destinationRoot = path.resolve(process.env.HOMELAB_BACKUP_DIR || path.join(os.homedir(), "Homelab Backups"));
const keychainAccount = process.env.HOMELAB_KEYCHAIN_ACCOUNT || process.env.USER;
const keychainService = process.env.HOMELAB_BACKUP_KEY_SERVICE || "homelab-backup-key";
const containers = [
  { name: "uptime-kuma", source: "/app/data", database: "kuma.db" },
  { name: "homebox", source: "/data", database: "homebox.db" },
];
const log = (message) => process.stdout.write(`${new Date().toISOString()} ${message}\n`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024, ...options });
  if (result.status !== 0) {
    const detail = String(result.stderr || result.stdout || "command failed").trim();
    throw new Error(`${command} ${args.join(" ")} failed: ${detail}`);
  }
  return String(result.stdout || "").trim();
}

function backupKey() {
  try {
    const existing = execFileSync("/usr/bin/security", ["find-generic-password", "-a", keychainAccount, "-s", keychainService, "-w"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (existing.length >= 40) return existing;
  } catch {
    // Create the secret on first use.
  }
  const key = randomBytes(48).toString("base64url");
  execFileSync("/usr/bin/security", ["add-generic-password", "-U", "-a", keychainAccount, "-s", keychainService, "-l", "Homelab encrypted backup key", "-w", key], { stdio: ["ignore", "ignore", "pipe"] });
  return key;
}

async function sha256(file) {
  const handle = await open(file, "r");
  const hash = createHash("sha256");
  try {
    for await (const chunk of handle.readableWebStream()) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

async function walk(root, relative = "") {
  const entries = await readdir(path.join(root, relative), { withFileTypes: true });
  const files = [];
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const next = path.join(relative, entry.name);
    if (entry.isDirectory()) files.push(...await walk(root, next));
    else if (entry.isFile()) files.push(next);
  }
  return files;
}

function retentionSet(items) {
  const keep = new Set();
  const daily = new Set();
  const weekly = new Set();
  const monthly = new Set();
  for (const item of [...items].sort((a, b) => b.mtimeMs - a.mtimeMs)) {
    const date = new Date(item.mtimeMs);
    const day = date.toISOString().slice(0, 10);
    const weekStart = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() - ((date.getUTCDay() + 6) % 7))).toISOString().slice(0, 10);
    const month = day.slice(0, 7);
    if (daily.size < 7 && !daily.has(day)) { daily.add(day); keep.add(item.name); }
    if (weekly.size < 4 && !weekly.has(weekStart)) { weekly.add(weekStart); keep.add(item.name); }
    if (monthly.size < 3 && !monthly.has(month)) { monthly.add(month); keep.add(item.name); }
  }
  return keep;
}

if (process.argv.includes("--self-test")) {
  const sample = Array.from({ length: 45 }, (_, index) => ({ name: `backup-${index}.enc`, mtimeMs: Date.now() - index * 86_400_000 }));
  const keep = retentionSet(sample);
  if (!keep.has("backup-0.enc") || keep.size < 7) throw new Error("retention self-test failed");
  log(`Retention self-test passed with ${keep.size} retained archives.`);
  process.exit(0);
}

const workRoot = await mkdtemp(path.join(os.tmpdir(), "homelab-backup-"));
const snapshotRoot = path.join(workRoot, "snapshot");
const running = [];

try {
  await mkdir(snapshotRoot, { recursive: true, mode: 0o700 });
  for (const container of containers) {
    if (spawnSync("docker", ["inspect", "-f", "{{.State.Running}}", container.name], { encoding: "utf8" }).stdout?.trim() === "true") running.push(container.name);
  }
  if (running.length) run("docker", ["stop", "--time", "20", ...running]);

  for (const container of containers) {
    const destination = path.join(snapshotRoot, container.name);
    await mkdir(destination, { recursive: true, mode: 0o700 });
    run("docker", ["cp", `${container.name}:${container.source}/.`, destination]);
    const database = path.join(destination, container.database);
    if (run("sqlite3", [database, "pragma integrity_check;"]) !== "ok") throw new Error(`${container.name} database failed integrity_check`);
  }

  if (running.length) {
    run("docker", ["start", ...running]);
    running.length = 0;
  }

  const records = [];
  for (const relative of await walk(snapshotRoot)) {
    const file = path.join(snapshotRoot, relative);
    records.push({ path: relative, bytes: (await stat(file)).size, sha256: await sha256(file) });
  }
  await writeFile(path.join(snapshotRoot, "snapshot-manifest.json"), `${JSON.stringify({ schema: 1, createdAt: new Date().toISOString(), files: records }, null, 2)}\n`, { mode: 0o600 });

  const timestamp = new Date().toISOString().replaceAll(":", ".").replace(/\.\d{3}Z$/, "Z");
  const fileName = `Home_Lab_Backup_${timestamp}.tar.gz.enc`;
  const archive = path.join(workRoot, "snapshot.tar.gz");
  run("tar", ["-C", snapshotRoot, "-czf", archive, "."]);
  await mkdir(destinationRoot, { recursive: true, mode: 0o700 });
  const partial = path.join(destinationRoot, `${fileName}.partial`);
  const key = backupKey();
  run("openssl", ["enc", "-aes-256-cbc", "-salt", "-pbkdf2", "-iter", "250000", "-md", "sha256", "-in", archive, "-out", partial, "-pass", "stdin"], { input: `${key}\n` });

  const restoredArchive = path.join(workRoot, "verify.tar.gz");
  run("openssl", ["enc", "-d", "-aes-256-cbc", "-pbkdf2", "-iter", "250000", "-md", "sha256", "-in", partial, "-out", restoredArchive, "-pass", "stdin"], { input: `${key}\n` });
  const verifyRoot = path.join(workRoot, "verify");
  await mkdir(verifyRoot);
  run("tar", ["-C", verifyRoot, "-xzf", restoredArchive]);
  const manifest = JSON.parse(await readFile(path.join(verifyRoot, "snapshot-manifest.json"), "utf8"));
  for (const record of manifest.files) {
    const restored = path.resolve(verifyRoot, record.path);
    if (!restored.startsWith(`${path.resolve(verifyRoot)}${path.sep}`) || await sha256(restored) !== record.sha256) throw new Error(`restore verification failed for ${record.path}`);
  }

  const finalPath = path.join(destinationRoot, fileName);
  await rename(partial, finalPath);
  await chmod(finalPath, 0o600);
  await writeFile(`${finalPath}.sha256`, `${await sha256(finalPath)}  ${fileName}\n`, { mode: 0o600 });

  const items = [];
  for (const name of (await readdir(destinationRoot)).filter((value) => value.endsWith(".tar.gz.enc"))) items.push({ name, mtimeMs: (await stat(path.join(destinationRoot, name))).mtimeMs });
  const keep = retentionSet(items);
  for (const item of items.filter((value) => !keep.has(value.name))) {
    await rm(path.join(destinationRoot, item.name), { force: true });
    await rm(path.join(destinationRoot, `${item.name}.sha256`), { force: true });
  }
  log(`Verified and stored ${fileName}.`);
} finally {
  if (running.length) spawnSync("docker", ["start", ...running], { stdio: "ignore" });
  await rm(workRoot, { recursive: true, force: true });
}
