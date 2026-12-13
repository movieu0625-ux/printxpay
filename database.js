const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'printxpay.sqlite');

let db;

function ensureDir(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
}

function nowIso() {
  return new Date().toISOString();
}

function addHoursIso(hours) {
  return new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();
}

function initDatabase() {
  ensureDir(DB_PATH);
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      file_type TEXT NOT NULL,
      pages INTEGER NOT NULL,
      storage_path TEXT NOT NULL DEFAULT '',
      uploaded_at TEXT NOT NULL,
      drive_file_id TEXT,
      FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS configs (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL UNIQUE,
      paper_size TEXT NOT NULL,
      print_type TEXT NOT NULL,
      sides TEXT NOT NULL,
      orientation TEXT NOT NULL,
      copies INTEGER NOT NULL,
      page_range TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL,
      FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS tokens (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL,
      amount REAL NOT NULL,
      status TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      paid_at TEXT,
      FOREIGN KEY(session_id) REFERENCES sessions(id) ON DELETE CASCADE
    );
  `);

  const fileColumns = db.prepare('PRAGMA table_info(files)').all().map(column => column.name);
  if (!fileColumns.includes('drive_file_id')) {
    db.exec('ALTER TABLE files ADD COLUMN drive_file_id TEXT');
  }

  console.log(`SQLite database ready at ${DB_PATH}`);
}

function createSession(sessionId) {
  const createdAt = nowIso();
  const expiresAt = addHoursIso(24);
  db.prepare('INSERT INTO sessions (id, created_at, expires_at, status) VALUES (?, ?, ?, ?)')
    .run(sessionId, createdAt, expiresAt, 'active');
  return getSession(sessionId);
}

function getSession(sessionId) {
  const row = db.prepare('SELECT * FROM sessions WHERE id = ?').get(sessionId);
  if (!row) return null;
  if (row.status === 'active' && new Date(row.expires_at).getTime() <= Date.now()) {
    db.prepare("UPDATE sessions SET status = 'expired' WHERE id = ?").run(sessionId);
    row.status = 'expired';
  }
  return { ...row };
}

function updateSessionExpiry(sessionId, hours) {
  db.prepare('UPDATE sessions SET expires_at = ?, status = ? WHERE id = ?')
    .run(addHoursIso(hours), 'active', sessionId);
  return getSession(sessionId);
}

function updateSessionStatus(sessionId, status) {
  db.prepare('UPDATE sessions SET status = ? WHERE id = ?').run(status, sessionId);
  return getSession(sessionId);
}

function addFile(sessionId, fileData) {
  const uploadedAt = fileData.uploaded_at || nowIso();
  db.prepare(`INSERT INTO files
    (id, session_id, file_name, file_size, file_type, pages, storage_path, uploaded_at, drive_file_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      fileData.id,
      sessionId,
      fileData.file_name,
      fileData.file_size,
      fileData.file_type,
      fileData.pages,
      fileData.storage_path || '',
      uploadedAt,
      fileData.drive_file_id || null
    );
  return db.prepare('SELECT * FROM files WHERE id = ?').get(fileData.id);
}

function getFiles(sessionId) {
  return db.prepare('SELECT * FROM files WHERE session_id = ? ORDER BY uploaded_at ASC').all(sessionId);
}

function removeFile(fileId) {
  const row = db.prepare('SELECT * FROM files WHERE id = ?').get(fileId);
  if (!row) return null;
  db.prepare('DELETE FROM files WHERE id = ?').run(fileId);
  return row;
}

function saveConfig(sessionId, config) {
  const updatedAt = nowIso();
  db.prepare(`INSERT INTO configs
    (id, session_id, paper_size, print_type, sides, orientation, copies, page_range, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(session_id) DO UPDATE SET
      id = excluded.id,
      paper_size = excluded.paper_size,
      print_type = excluded.print_type,
      sides = excluded.sides,
      orientation = excluded.orientation,
      copies = excluded.copies,
      page_range = excluded.page_range,
      updated_at = excluded.updated_at`).run(
        config.id,
        sessionId,
        config.paper_size,
        config.print_type,
        config.sides,
        config.orientation,
        config.copies,
        config.page_range || '',
        updatedAt
      );
  return getConfig(sessionId);
}

function getConfig(sessionId) {
  return db.prepare('SELECT * FROM configs WHERE session_id = ?').get(sessionId) || null;
}

function createToken(sessionId, amount, status, expiryHours) {
  const tokenId = `TKN_${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const expiresAt = addHoursIso(expiryHours ?? 24);
  const createdAt = nowIso();
  db.prepare(`INSERT INTO tokens
    (id, session_id, amount, status, expires_at, created_at, paid_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
      tokenId,
      sessionId,
      amount,
      status,
      expiresAt,
      createdAt,
      status === 'paid' ? createdAt : null
    );
  return getToken(tokenId);
}

function getToken(tokenId) {
  const row = db.prepare('SELECT * FROM tokens WHERE id = ?').get(tokenId);
  if (!row) return null;
  return { ...row, expired: new Date(row.expires_at).getTime() <= Date.now() };
}

function updateTokenStatus(tokenId, status) {
  if (status === 'paid') {
    db.prepare('UPDATE tokens SET status = ?, paid_at = ? WHERE id = ?').run(status, nowIso(), tokenId);
  } else {
    db.prepare('UPDATE tokens SET status = ? WHERE id = ?').run(status, tokenId);
  }
  return getToken(tokenId);
}

function getSessionByToken(tokenId) {
  const token = db.prepare('SELECT * FROM tokens WHERE id = ?').get(tokenId);
  if (!token) return null;
  const session = db.prepare('SELECT * FROM sessions WHERE id = ?').get(token.session_id);
  if (!session) return null;
  return {
    session_id: session.id,
    created_at: session.created_at,
    expires_at: session.expires_at,
    status: session.status,
    token_id: token.id
  };
}

function getLatestTokenForSession(sessionId) {
  const token = db.prepare('SELECT * FROM tokens WHERE session_id = ? ORDER BY created_at DESC LIMIT 1').get(sessionId);
  return token ? getToken(token.id) : null;
}

function deleteExpiredData({ uploadRoot } = {}) {
  const now = nowIso();
  const expiredTokens = db.prepare('SELECT id FROM tokens WHERE expires_at <= ?').all(now);
  const expiredSessions = db.prepare('SELECT id FROM sessions WHERE expires_at <= ?').all(now);

  const deleteFilesBySession = db.prepare('DELETE FROM files WHERE session_id = ?');
  const deleteConfigsBySession = db.prepare('DELETE FROM configs WHERE session_id = ?');
  const deleteTokensBySession = db.prepare('DELETE FROM tokens WHERE session_id = ?');
  const deleteSession = db.prepare('DELETE FROM sessions WHERE id = ?');

  const cleanup = db.transaction(() => {
    for (const session of expiredSessions) {
      deleteFilesBySession.run(session.id);
      deleteConfigsBySession.run(session.id);
      deleteTokensBySession.run(session.id);
      deleteSession.run(session.id);
      if (uploadRoot) {
        const sessionDir = path.join(uploadRoot, session.id);
        if (fs.existsSync(sessionDir) && fs.realpathSync(sessionDir).startsWith(path.resolve(uploadRoot) + path.sep)) {
          fs.rmSync(sessionDir, { recursive: true, force: true });
        }
      }
    }
  });
  cleanup();

  if (expiredTokens.length > 0) {
    db.prepare('DELETE FROM tokens WHERE expires_at <= ?').run(now);
  }

  return {
    expiredSessionsDeleted: expiredSessions.length,
    expiredTokensDeleted: expiredTokens.length
  };
}

async function backupDatabase(backupDir) {
  fs.mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `printxpay-backup-${stamp}.sqlite`);
  await db.backup(backupPath);
  return backupPath;
}

function closeDatabase() {
  if (db) db.close();
}

module.exports = {
  initDatabase,
  createSession,
  getSession,
  updateSessionExpiry,
  updateSessionStatus,
  addFile,
  getFiles,
  removeFile,
  saveConfig,
  getConfig,
  createToken,
  getToken,
  updateTokenStatus,
  getSessionByToken,
  getLatestTokenForSession,
  deleteExpiredData,
  backupDatabase,
  closeDatabase
};
