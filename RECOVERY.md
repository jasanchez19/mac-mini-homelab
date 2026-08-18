# Recovery runbook

1. Install Docker Desktop, Node.js 22+, `sqlite3`, and OpenSSL.
2. Retrieve the backup encryption secret from your password manager or macOS Keychain.
3. Verify the encrypted archive against its adjacent `.sha256` file.
4. Decrypt and extract into a new temporary directory. Never restore directly over a running volume.
5. Verify `snapshot-manifest.json` and the listed file hashes.
6. Stop the affected service and copy the verified data into a newly created Docker volume.
7. Start one service at a time and confirm its health before restoring the next.

Example decryption:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 250000 -md sha256 \
  -in Home_Lab_Backup_TIMESTAMP.tar.gz.enc \
  -out snapshot.tar.gz \
  -pass stdin
```

Treat an untested backup as a hope, not a recovery plan. Schedule a periodic restoration drill on disposable volumes.
