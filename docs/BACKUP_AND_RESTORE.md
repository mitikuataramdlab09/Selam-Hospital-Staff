# Selam Hospital Cafeteria — Database Backup, Restore & Cross-Device Deployment Guide

## 1. Preserving Super Admin Accounts & Active Sessions Across Restarts

1. **Permanent Account & Setup Lock Storage**:
   - The Super Admin user (`users`), roles/permissions, MFA settings (`user_mfa_settings`), recovery requests, audit logs, and one-time bootstrap lock (`system_bootstrap_state`) are stored permanently in the central database (PostgreSQL in Python FastAPI deployment or SQLite `./data/selam_cafeteria.db` in Node.js standalone deployment).
2. **JWT Signing Secret Persistence (`JWT_SECRET_KEY`)**:
   - Set a strong persistent `JWT_SECRET_KEY` in the central backend `.env` file before starting the server so existing web and mobile access/refresh tokens survive server restarts:
     ```env
     JWT_SECRET_KEY=replace-with-64-char-cryptographically-random-hex-string
     ```
   - Without a persistent `JWT_SECRET_KEY`, the Super Admin account and setup lock still remain safely stored in the database, while active sessions require signing in again after a server restart.

---

## 2. Central Server URL Configuration (Web & Mobile)

- **Central Backend (Node.js / Express + Vite)** runs on `0.0.0.0:3000` (`npm start` / `npm run dev`).
- **Desktop & Laptop Web**: Open `http://<CENTRAL_SERVER_IP>:3000` (e.g., `http://192.168.1.50:3000`) or `https://cafeteria.selamhospital.et`.
- **Android / iOS Mobile App (`/mobile`)**:
  - Android Emulator: `EXPO_PUBLIC_API_BASE_URL=http://10.0.2.2:3000/api/v1`
  - Physical Phone on Hospital Wi-Fi/LAN: `EXPO_PUBLIC_API_BASE_URL=http://192.168.1.50:3000/api/v1` (or edit directly in the Mobile Login screen via **Server URL**).
  - Production HTTPS: `EXPO_PUBLIC_API_BASE_URL=https://cafeteria.selamhospital.et/api/v1`

---

## 3. PostgreSQL Backup & Restore (Production FastAPI Deployment)

```bash
# Create compressed logical backup
pg_dump "$DATABASE_URL" --format=custom --no-owner --no-privileges -f backups/selam_cafeteria_$(date +%Y%m%d_%H%M%S).dump

# Restore to a clean PostgreSQL database
createdb selam_cafeteria_restore
pg_restore -d selam_cafeteria_restore --no-owner --no-privileges backups/selam_cafeteria_20261204_090000.dump
```

## 4. SQLite Hot Backup & Restore (Standalone Node.js Deployment)

Always use SQLite's online backup API (`sqlite3 .backup` or `vacumm into`) rather than copying a live WAL file mid-write:

```bash
# Consistent hot backup while server is running
sqlite3 data/selam_cafeteria.db ".backup 'backups/selam_cafeteria_$(date +%Y%m%d_%H%M%S).db'"

# Verify integrity of backup
sqlite3 backups/selam_cafeteria_20261204_090000.db "PRAGMA integrity_check;"

# Restore safely (stop central server first)
cp backups/selam_cafeteria_20261204_090000.db data/selam_cafeteria.db
rm -f data/selam_cafeteria.db-wal data/selam_cafeteria.db-shm
```
