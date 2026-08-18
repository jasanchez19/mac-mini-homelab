# Mac mini Homelab

A small, recovery-first Docker stack for a continuously running Mac mini. It combines service monitoring, household inventory, secret injection from macOS Keychain, encrypted backups, integrity verification, and tiered retention.

## Services

- **Uptime Kuma** for health checks and availability history
- **Homebox** for household inventory and asset records

Images are pinned by digest, registration and analytics are disabled, logs rotate, and application data lives in named Docker volumes.

## Architecture

```mermaid
flowchart TD
  LAN[Local network] --> Kuma[Uptime Kuma]
  LAN --> Homebox[Homebox]
  Keychain[macOS Keychain] --> Launcher[Compose launcher]
  Launcher --> Homebox
  Kuma --> Volumes[Docker volumes]
  Homebox --> Volumes
  Volumes --> Backup[Consistent snapshot]
  Backup --> Verify[SQLite + hash verification]
  Verify --> Archive[AES-256 encrypted archive]
```

## Setup

1. Create the named volumes:

   ```bash
   docker volume create homelab-uptime-kuma-data
   docker volume create homelab-homebox-data
   ```

2. Store a random Homebox API pepper in macOS Keychain:

   ```bash
   security add-generic-password -U -a "$USER" -s homelab-homebox-api-pepper -w "$(openssl rand -base64 48)"
   ```

3. Start the stack:

   ```bash
   node scripts/compose-up.mjs
   ```

Configuration can be overridden with `HOMELAB_KEYCHAIN_ACCOUNT`, `HOMELAB_PEPPER_SERVICE`, `TZ`, and the port variables shown in `.env.example`.

## Backups

`scripts/backup-stack.mjs` stops only the configured application containers, copies their data, runs SQLite integrity checks, restarts services, creates a file manifest, encrypts the snapshot with AES-256-CBC and PBKDF2, restores it to a temporary directory, and verifies every hash before accepting it.

The script retains seven daily, four weekly, and three monthly archives. See `RECOVERY.md` for the restoration procedure.

```bash
node scripts/backup-stack.mjs --self-test
node scripts/backup-stack.mjs
```

## What this repo demonstrates

- Pinned and hardened Docker Compose services
- macOS Keychain secret retrieval without plaintext `.env` credentials
- Consistent container data snapshots
- SQLite and SHA-256 integrity gates
- Encrypt-then-restore verification
- A practical daily/weekly/monthly retention algorithm

## License

MIT
