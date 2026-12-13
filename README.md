# PrintXpay (SQLite-backed)

This project is a web-based printing workflow with:
- Guest sessions (no login)
- File uploads (PDF/DOCX/JPG/PNG)
- Print configuration + pricing estimate
- Pay Now / Pay Later token system
- 24-hour expiry for sessions/tokens

## Setup

### 1) Install dependencies

```bash
cd "d:\AI System\New Site"
npm install
```

### 2) Run the server

```bash
npm start
```

Open the app at `http://localhost:3000`.

## Data + storage locations

- **SQLite DB**: `./data/printxpay.sqlite` (override with `DB_PATH`)
- **Uploads**: `./uploads/[session_id]/...` (override with `UPLOAD_ROOT`)
- **Backups**: `./backups/printxpay-backup-<timestamp>.sqlite` (override with `BACKUP_DIR`)

## API endpoints (implemented)

- `POST /api/upload/request` create/extend a session
- `POST /api/upload/complete` upload files (`multipart/form-data`, field name `files`, plus `sessionId`)
- `DELETE /api/file/:fileId` remove a file
- `GET /api/session/:sessionId` session + files + config + latest token
- `POST /api/config/save` save print configuration
- `POST /api/token/generate` generate token (body: `sessionId`, `amount`, `mode: "now"|"later"`)
- `GET /api/token/:tokenId` verify token
- `POST /api/token/pay` mark token paid
- `POST /api/print/start` mark printing started
- `POST /api/print/complete` mark printing completed

## Expiry cleanup + backups

On startup and daily at **03:00**, the server:
- Creates a database backup in `./backups/`
- Runs cleanup to delete expired sessions/tokens and removes upload folders for expired sessions

## Optional: migrate browser localStorage

If you previously used the mock `localStorage` database, you can export the stored sessions data (DevTools → Application → Local Storage → key `printxpay_sessions`) into a JSON file and run:

```bash
npm run migrate:localstorage -- path/to/export.json
```

Notes:
- This migration is **best-effort** and only restores session/config/file *metadata*.
- Actual file contents cannot be recovered from browser storage.

# printxpay
