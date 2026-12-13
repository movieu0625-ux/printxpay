const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const sanitizeFilename = require('sanitize-filename');

const { initDatabase, createSession, saveConfig, addFile } = require('../database');

function estimatePagesFromSize(bytes) {
  const pages = Math.ceil(bytes / 1024 / 50);
  return Math.max(1, Number.isFinite(pages) ? pages : 1);
}

function usageAndExit() {
  // eslint-disable-next-line no-console
  console.log('Usage: node scripts/migrate-localstorage.js <export.json>');
  process.exit(1);
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function ensureDirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function main() {
  const fileArg = process.argv[2];
  if (!fileArg) usageAndExit();

  const exportPath = path.resolve(process.cwd(), fileArg);
  if (!fs.existsSync(exportPath)) {
    // eslint-disable-next-line no-console
    console.error(`File not found: ${exportPath}`);
    process.exit(1);
  }

  initDatabase();

  const raw = readJson(exportPath);
  const sessionsObj = raw?.sessions && typeof raw.sessions === 'object' ? raw.sessions : raw;

  if (!sessionsObj || typeof sessionsObj !== 'object') {
    // eslint-disable-next-line no-console
    console.error('Invalid export format. Provide either the sessions object or { sessions: {...} }.');
    process.exit(1);
  }

  const uploadRoot = process.env.UPLOAD_ROOT || path.join(__dirname, '..', 'uploads');
  ensureDirSync(uploadRoot);

  let migrated = 0;
  for (const [sessionId, s] of Object.entries(sessionsObj)) {
    if (!sessionId.startsWith('SESS_')) continue;
    if (!s || typeof s !== 'object') continue;

    try {
      createSession(sessionId);
    } catch (_) {
      // session may already exist
    }

    if (s.config && typeof s.config === 'object') {
      saveConfig(sessionId, {
        id: `CFG_MIG_${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
        paper_size: String(s.config.paperSize || 'A4'),
        print_type: String(s.config.printType || 'bw'),
        sides: String(s.config.sides || 'single'),
        orientation: String(s.config.orientation || 'portrait'),
        copies: Number.parseInt(s.config.copies, 10) || 1,
        page_range: String(s.config.pageRange || '')
      });
    }

    const files = Array.isArray(s.files) ? s.files : [];
    if (files.length) {
      const sessionDir = path.join(uploadRoot, sessionId);
      ensureDirSync(sessionDir);
      for (const f of files) {
        const fileId = `FILE_MIG_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
        const cleaned = sanitizeFilename(String(f.name || 'document'));
        const storagePath = path.join(sessionDir, `${fileId}_${cleaned || 'document'}`);
        try {
          if (!fs.existsSync(storagePath)) fs.writeFileSync(storagePath, '');
        } catch (_) {
          // best-effort placeholder
        }
        addFile(sessionId, {
          id: fileId,
          file_name: cleaned || 'document',
          file_size: Number(f.size) || 0,
          file_type: String(f.type || 'application/octet-stream'),
          pages: Number(f.pages) || estimatePagesFromSize(Number(f.size) || 0),
          storage_path: storagePath
        });
      }
    }

    migrated += 1;
  }

  // eslint-disable-next-line no-console
  console.log(`Migration complete. Sessions processed: ${migrated}`);
}

main();

