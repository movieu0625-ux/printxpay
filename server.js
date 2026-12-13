require('dotenv').config();
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const morgan = require('morgan');
const cron = require('node-cron');
const sanitizeFilename = require('sanitize-filename');
const Razorpay = require('razorpay');

const {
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
  backupDatabase
} = require('./database');
const { uploadFileToDrive, deleteFileFromDrive } = require('./googleService');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const UPLOAD_ROOT = process.env.UPLOAD_ROOT || path.join(__dirname, 'uploads');
const BACKUP_DIR = process.env.BACKUP_DIR || path.join(__dirname, 'backups');

function ensureDirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function generateSessionId() {
  return `SESS_${crypto.randomBytes(4).toString('hex').toUpperCase()}`;
}

function estimatePagesFromSize(bytes) {
  const pages = Math.ceil(bytes / 1024 / 50);
  return Math.max(1, Number.isFinite(pages) ? pages : 1);
}

function safeJoin(root, ...parts) {
  const p = path.join(root, ...parts);
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(p);
  if (!resolved.startsWith(resolvedRoot + path.sep) && resolved !== resolvedRoot) {
    throw new Error('Invalid path');
  }
  return resolved;
}

app.use(morgan('dev'));
app.use(express.json({ limit: '2mb' }));

// Serve frontend
app.use(express.static(__dirname));
app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/api/health', (_req, res) => res.json({ ok: true }));

// ---------- Upload handling ----------
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024, files: 10 },
  fileFilter: (_req, file, cb) => {
    const allowed = new Set([
      'application/pdf',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'image/jpeg',
      'image/png'
    ]);
    if (!allowed.has(file.mimetype)) {
      const err = new Error('Unsupported file type');
      err.code = 'UNSUPPORTED_FILE_TYPE';
      return cb(err);
    }
    cb(null, true);
  }
});

// Create session if needed
app.post('/api/upload/request', (req, res) => {
  try {
    const requestedSessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
    let session = requestedSessionId ? getSession(requestedSessionId) : null;

    if (!session || session.status === 'expired' || session.status === 'completed') {
      const newId = generateSessionId();
      session = createSession(newId);
    } else if (session.status === 'active') {
      // keep session alive by extending from now
      session = updateSessionExpiry(session.id, 24);
    }

    res.json({ sessionId: session.id, expiresAt: session.expires_at, status: session.status });
  } catch (err) {
    res.status(500).json({ error: 'Failed to create session', details: String(err.message || err) });
  }
});

app.post('/api/upload/complete', upload.array('files', 10), async (req, res) => {
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });

    const session = getSession(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.status !== 'active') return res.status(400).json({ error: `Session is ${session.status}` });

    if (!Array.isArray(req.files) || req.files.length === 0) {
      return res.status(400).json({ error: 'No files uploaded' });
    }

    const inserted = [];
    const GOOGLE_DRIVE_FOLDER_ID = process.env.GOOGLE_DRIVE_FOLDER_ID || '';
    
    // Get existing files for this session to count the suffix
    const existingFiles = getFiles(sessionId);
    let counter = existingFiles.length;

    for (const f of req.files) {
      counter++;
      const fileId = `FILE_${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
      const extension = path.extname(f.originalname || '');
      const finalName = `${sessionId}_${counter}${extension}`;
      
      const sessionDir = safeJoin(UPLOAD_ROOT, sessionId);
      ensureDirSync(sessionDir);
      const storagePath = safeJoin(sessionDir, finalName);
      fs.writeFileSync(storagePath, f.buffer);

      let driveFileId = null;
      if (GOOGLE_DRIVE_FOLDER_ID) {
          try {
            driveFileId = await uploadFileToDrive(f.buffer, finalName, f.mimetype, GOOGLE_DRIVE_FOLDER_ID);
          } catch (driveErr) {
            console.warn(`Google Drive upload skipped for ${finalName}: ${driveErr.message}`);
          }
      }

      const row = addFile(sessionId, {
        id: fileId,
        file_name: finalName,
        file_size: f.size,
        file_type: f.mimetype,
        pages: estimatePagesFromSize(f.size),
        storage_path: storagePath,
        drive_file_id: driveFileId
      });
      inserted.push(row);
    }

    res.json({ sessionId, files: inserted });
  } catch (err) {
    res.status(500).json({ error: 'Upload failed', details: String(err.message || err) });
  }
});

app.delete('/api/file/:fileId', async (req, res) => {
  try {
    const fileId = req.params.fileId;
    const row = removeFile(fileId);
    if (!row) return res.status(404).json({ error: 'File not found' });

    try {
      if (row.drive_file_id) await deleteFileFromDrive(row.drive_file_id);
    } catch (_) {
      // best-effort
    }
    if (row.storage_path) {
      try {
        const resolved = path.resolve(row.storage_path);
        if (resolved.startsWith(path.resolve(UPLOAD_ROOT) + path.sep) && fs.existsSync(resolved)) {
          fs.unlinkSync(resolved);
        }
      } catch (_) {
        // best-effort
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: 'Failed to remove file', details: String(err.message || err) });
  }
});

// ---------- Session / Config ----------
app.get('/api/session/:sessionId', (req, res) => {
  try {
    const sessionId = req.params.sessionId;
    const session = getSession(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });

    const files = getFiles(sessionId);
    const config = getConfig(sessionId);
    const token = getLatestTokenForSession(sessionId);

    res.json({ session, files, config, token });
  } catch (err) {
    res.status(500).json({ error: 'Failed to get session', details: String(err.message || err) });
  }
});

app.post('/api/config/save', (req, res) => {
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
    const c = req.body?.config;
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
    if (!c || typeof c !== 'object') return res.status(400).json({ error: 'config is required' });

    const session = getSession(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.status !== 'active') return res.status(400).json({ error: `Session is ${session.status}` });

    const config = {
      id: `CFG_${crypto.randomBytes(6).toString('hex').toUpperCase()}`,
      paper_size: String(c.paper_size || c.paperSize || 'A4'),
      print_type: String(c.print_type || c.printType || 'bw'),
      sides: String(c.sides || 'single'),
      orientation: String(c.orientation || 'portrait'),
      copies: Math.max(1, Math.min(99, Number.parseInt(c.copies, 10) || 1)),
      page_range: String(c.page_range || c.pageRange || '')
    };

    const saved = saveConfig(sessionId, config);
    res.json({ ok: true, config: saved });
  } catch (err) {
    res.status(500).json({ error: 'Failed to save config', details: String(err.message || err) });
  }
});

// ---------- Token / Payment / Printing ----------
app.get('/api/payment/config', (_req, res) => {
  const keyId = process.env.RAZORPAY_KEY_ID || '';
  if (!keyId) return res.status(503).json({ error: 'Razorpay is not configured' });
  res.json({ keyId });
});

app.post('/api/payment/create-order', async (req, res) => {
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
    const amount = Number(req.body?.amount);
    const keyId = process.env.RAZORPAY_KEY_ID || '';
    const keySecret = process.env.RAZORPAY_KEY_SECRET || '';

    if (!keyId || !keySecret) return res.status(503).json({ error: 'Razorpay is not configured' });
    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
    if (!Number.isFinite(amount) || amount < 1) return res.status(400).json({ error: 'Valid amount is required' });

    const session = getSession(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.status !== 'active') return res.status(400).json({ error: `Session is ${session.status}` });

    const razorpay = new Razorpay({ key_id: keyId, key_secret: keySecret });
    const order = await razorpay.orders.create({
      amount: Math.round(amount * 100),
      currency: 'INR',
      receipt: sessionId,
      notes: { sessionId }
    });

    res.json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId });
  } catch (err) {
    res.status(502).json({ error: 'Unable to create payment order', details: String(err.message || err) });
  }
});

app.post('/api/payment/verify', async (req, res) => {
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
    const amount = Number(req.body?.amount);
    const paymentId = typeof req.body?.razorpay_payment_id === 'string' ? req.body.razorpay_payment_id : '';
    const orderId = typeof req.body?.razorpay_order_id === 'string' ? req.body.razorpay_order_id : '';
    const signature = typeof req.body?.razorpay_signature === 'string' ? req.body.razorpay_signature : '';
    const keySecret = process.env.RAZORPAY_KEY_SECRET || '';

    if (!keySecret) return res.status(503).json({ error: 'Razorpay is not configured' });
    if (!sessionId || !paymentId || !orderId || !signature) return res.status(400).json({ error: 'Payment verification data is incomplete' });

    const expected = crypto.createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex');
    const signatureBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');
    const validSignature = signatureBuffer.length === expectedBuffer.length
      && crypto.timingSafeEqual(signatureBuffer, expectedBuffer);

    if (!validSignature) return res.status(402).json({ error: 'Payment failed', details: 'Invalid Razorpay signature' });

    const razorpay = new Razorpay({
      key_id: process.env.RAZORPAY_KEY_ID,
      key_secret: keySecret
    });
    const payment = await razorpay.payments.fetch(paymentId);
    if (payment.status !== 'captured') {
      return res.status(402).json({ error: 'Payment failed', details: 'Razorpay payment was not captured' });
    }
    if (payment.order_id !== orderId) {
      return res.status(402).json({ error: 'Payment failed', details: 'Razorpay order mismatch' });
    }
    if (Number(payment.amount) !== Math.round(amount * 100)) {
      return res.status(402).json({ error: 'Payment failed', details: 'Razorpay amount mismatch' });
    }

    const session = getSession(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.status !== 'active') return res.status(400).json({ error: `Session is ${session.status}` });

    const token = createToken(sessionId, amount, 'paid', 24);
    res.json({ ok: true, token, paymentId });
  } catch (err) {
    res.status(500).json({ error: 'Payment verification failed', details: String(err.message || err) });
  }
});

app.post('/api/token/generate', (req, res) => {
  try {
    const sessionId = typeof req.body?.sessionId === 'string' ? req.body.sessionId : null;
    const amount = Number(req.body?.amount);
    const mode = typeof req.body?.mode === 'string' ? req.body.mode : null; // 'now' | 'later'

    if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
    if (!Number.isFinite(amount) || amount < 0) return res.status(400).json({ error: 'Valid amount is required' });
    if (mode !== 'later') return res.status(400).json({ error: "Only Pay Later tokens can be generated here; Pay Now requires payment verification" });

    const session = getSession(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    if (session.status !== 'active') return res.status(400).json({ error: `Session is ${session.status}` });

    const token = createToken(sessionId, amount, 'pay_later_pending', 24);
    res.json({ ok: true, token });
  } catch (err) {
    res.status(500).json({ error: 'Failed to generate token', details: String(err.message || err) });
  }
});

app.get('/api/token/:tokenId', (req, res) => {
  try {
    const tokenId = req.params.tokenId;
    const token = getToken(tokenId);
    if (!token) return res.status(404).json({ error: 'Token not found' });
    const session = getSessionByToken(tokenId);
    res.json({ token, session });
  } catch (err) {
    res.status(500).json({ error: 'Failed to get token', details: String(err.message || err) });
  }
});

app.post('/api/token/pay', (req, res) => {
  try {
    const tokenId = typeof req.body?.tokenId === 'string' ? req.body.tokenId : null;
    if (!tokenId) return res.status(400).json({ error: 'tokenId is required' });
    const token = getToken(tokenId);
    if (!token) return res.status(404).json({ error: 'Token not found' });
    if (token.expired) return res.status(400).json({ error: 'Token expired' });
    const updated = updateTokenStatus(tokenId, 'paid');
    res.json({ ok: true, token: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to update token', details: String(err.message || err) });
  }
});

app.post('/api/print/start', (req, res) => {
  try {
    const tokenId = typeof req.body?.tokenId === 'string' ? req.body.tokenId : null;
    if (!tokenId) return res.status(400).json({ error: 'tokenId is required' });
    const token = getToken(tokenId);
    if (!token) return res.status(404).json({ error: 'Token not found' });
    if (token.expired) return res.status(400).json({ error: 'Token expired' });

    const updated = updateTokenStatus(tokenId, 'printing');
    res.json({ ok: true, token: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to start print', details: String(err.message || err) });
  }
});

app.post('/api/print/complete', (req, res) => {
  try {
    const tokenId = typeof req.body?.tokenId === 'string' ? req.body.tokenId : null;
    if (!tokenId) return res.status(400).json({ error: 'tokenId is required' });
    const token = getToken(tokenId);
    if (!token) return res.status(404).json({ error: 'Token not found' });
    if (token.expired) return res.status(400).json({ error: 'Token expired' });

    const updated = updateTokenStatus(tokenId, 'completed');
    if (updated?.session_id) {
      updateSessionStatus(updated.session_id, 'completed');
    }
    res.json({ ok: true, token: updated });
  } catch (err) {
    res.status(500).json({ error: 'Failed to complete print', details: String(err.message || err) });
  }
});

// ---------- Error handling ----------
app.use((err, _req, res, _next) => {
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Invalid JSON body' });
  }
  if (err && err instanceof multer.MulterError) {
    return res.status(400).json({ error: 'Upload error', details: err.message });
  }
  if (err && err.code === 'UNSUPPORTED_FILE_TYPE') {
    return res.status(400).json({ error: 'Unsupported file type', details: 'Only PDF, DOCX, JPG, and PNG files are accepted' });
  }
  if (err) {
    return res.status(500).json({ error: 'Server error', details: String(err.message || err) });
  }
  return res.status(500).json({ error: 'Server error' });
});

// ---------- Scheduled maintenance ----------
async function runMaintenance() {
  try {
    await backupDatabase(BACKUP_DIR);
  } catch (_) {
    // backup best-effort
  }
  try {
    deleteExpiredData({ uploadRoot: UPLOAD_ROOT });
  } catch (_) {
    // cleanup best-effort
  }
}

async function start() {
  ensureDirSync(UPLOAD_ROOT);
  ensureDirSync(BACKUP_DIR);
  await initDatabase();

  // Run once on startup
  void runMaintenance();

  // Daily at 03:00
  cron.schedule('0 3 * * *', () => {
    void runMaintenance();
  });

  app.listen(PORT, () => {
    // eslint-disable-next-line no-console
    console.log(`PrintXpay server running on http://localhost:${PORT}`);
  });
}

start().catch(console.error);

