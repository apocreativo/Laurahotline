import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

const DATA_DIR = path.resolve(__dirname, 'data');
const AUDIO_DIR = path.resolve(DATA_DIR, 'audio');
const MESSAGES_FILE = path.resolve(DATA_DIR, 'messages.json');
const ADMIN_FILE = path.resolve(DATA_DIR, 'admin.json');
const SETTINGS_FILE = path.resolve(DATA_DIR, 'settings.json');
const DIST_DIR = path.resolve(__dirname, 'dist');

const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
const MAX_DURATION_SEC = 180;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ALLOWED_TOPICS = new Set([
  'Bochornos',
  'Sueño',
  'Humor',
  'Trabajo',
  'Desahogo',
  'Otro',
]);

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const MIME_TO_EXT = new Map<string, string>([
  ['audio/webm', '.webm'],
  ['audio/x-webm', '.webm'],
  ['video/webm', '.webm'],
  ['audio/ogg', '.ogg'],
  ['audio/opus', '.ogg'],
  ['audio/mp4', '.m4a'],
  ['audio/x-m4a', '.m4a'],
  ['audio/m4a', '.m4a'],
  ['audio/mp4a-latm', '.m4a'],
  ['video/mp4', '.m4a'],
  ['audio/aac', '.aac'],
  ['audio/x-aac', '.aac'],
  ['audio/mpeg', '.mp3'],
  ['audio/mp3', '.mp3'],
  ['audio/x-mp3', '.mp3'],
  ['audio/wav', '.wav'],
  ['audio/x-wav', '.wav'],
  ['audio/wave', '.wav'],
  ['audio/vnd.wave', '.wav'],
  ['audio/flac', '.flac'],
  ['audio/x-flac', '.flac'],
  ['audio/3gpp', '.3gp'],
  ['audio/3gpp2', '.3gp'],
  ['audio/x-caf', '.caf'],
]);

const DEFAULT_WHATSAPP_MESSAGE =
  'Hola, vengo de Menopause Hotline y quiero hablar sobre un tema hormonal.';

interface StoredMessage {
  id: string;
  callerName: string;
  callerEmail?: string;
  topic: string;
  note: string;
  contact: string;
  durationSec: number;
  mimeType: string;
  fileName: string;
  fileSize: number;
  createdAt: string;
  listened: boolean;
  starred: boolean;
}

interface StoredAdmin {
  salt: string;
  hash: string;
  createdAt: string;
}

interface StoredSettings {
  whatsappNumber: string;
  whatsappMessage: string;
}

interface SessionRecord {
  expiresAt: number;
}

const activeSessions = new Map<string, SessionRecord>();
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function ensureDataDirs(): void {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
}

function readJsonFile<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(filePath: string, data: unknown): void {
  ensureDataDirs();
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function getMessages(): StoredMessage[] {
  const list = readJsonFile<StoredMessage[]>(MESSAGES_FILE, []);
  return Array.isArray(list) ? list : [];
}

function saveMessages(messages: StoredMessage[]): void {
  writeJsonAtomic(MESSAGES_FILE, messages);
}

function getStoredAdmin(): StoredAdmin | null {
  const admin = readJsonFile<StoredAdmin | null>(ADMIN_FILE, null);
  if (
    admin &&
    typeof admin.salt === 'string' &&
    typeof admin.hash === 'string' &&
    admin.salt.length > 0 &&
    admin.hash.length > 0
  ) {
    return admin;
  }
  return null;
}

function getEnvPasscode(): string {
  return (process.env.ADMIN_PASSCODE ?? '').trim();
}

function getAdminSource(): 'env' | 'stored' | 'none' {
  if (getEnvPasscode().length > 0) return 'env';
  if (getStoredAdmin()) return 'stored';
  return 'none';
}

function sanitizeDigits(value: string): string {
  return value.replace(/\D/g, '').slice(0, 15);
}

function getSettings(): StoredSettings {
  const saved = readJsonFile<Partial<StoredSettings>>(SETTINGS_FILE, {});
  const envPhone = sanitizeDigits(process.env.WHATSAPP_BUSINESS_NUMBER ?? '');
  const savedPhone =
    typeof saved.whatsappNumber === 'string' ? sanitizeDigits(saved.whatsappNumber) : '';
  const whatsappMessage =
    typeof saved.whatsappMessage === 'string' && saved.whatsappMessage.trim().length > 0
      ? saved.whatsappMessage.trim().slice(0, 300)
      : DEFAULT_WHATSAPP_MESSAGE;

  return {
    whatsappNumber: savedPhone || envPhone,
    whatsappMessage,
  };
}

function hashPasscode(passcode: string, salt?: string): { salt: string; hash: string } {
  const useSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, useSalt, 64).toString('hex');
  return { salt: useSalt, hash: derived };
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyPasscode(candidate: string): boolean {
  const envPass = getEnvPasscode();
  if (envPass.length > 0) {
    const candidateHash = crypto.createHash('sha256').update(candidate).digest('hex');
    const envHash = crypto.createHash('sha256').update(envPass).digest('hex');
    return safeEqualStrings(candidateHash, envHash);
  }
  const stored = getStoredAdmin();
  if (!stored) return false;
  const computed = hashPasscode(candidate, stored.salt).hash;
  return safeEqualStrings(computed, stored.hash);
}

function issueSessionToken(): string {
  const now = Date.now();
  for (const [key, session] of activeSessions.entries()) {
    if (session.expiresAt <= now) {
      activeSessions.delete(key);
    }
  }
  const token = crypto.randomBytes(32).toString('base64url');
  activeSessions.set(token, { expiresAt: now + SESSION_TTL_MS });
  return token;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string') return null;
  if (!header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

function isTokenValid(token: string | null): boolean {
  if (!token) return false;
  const session = activeSessions.get(token);
  if (!session) return false;
  if (session.expiresAt <= Date.now()) {
    activeSessions.delete(token);
    return false;
  }
  return true;
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!isTokenValid(token)) {
    res.status(401).json({ error: 'Sesión no válida o expirada. Inicia sesión nuevamente.' });
    return;
  }
  next();
}

function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) {
    return false;
  }
  bucket.count += 1;
  return true;
}

function normalizeMimeType(raw: string): string {
  return raw.split(';')[0].trim().toLowerCase();
}

function toPublicMessage(m: StoredMessage) {
  return {
    id: m.id,
    callerName: m.callerName,
    callerEmail: m.callerEmail ?? '',
    topic: m.topic,
    note: m.note,
    contact: m.contact,
    durationSec: m.durationSec,
    mimeType: m.mimeType,
    fileSize: m.fileSize,
    createdAt: m.createdAt,
    listened: m.listened,
    starred: m.starred,
  };
}

function resolveAudioPath(fileName: string): string | null {
  const safeBase = path.basename(fileName);
  if (safeBase !== fileName) return null;
  const resolved = path.resolve(AUDIO_DIR, safeBase);
  if (!resolved.startsWith(AUDIO_DIR + path.sep)) return null;
  return resolved;
}

ensureDataDirs();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_AUDIO_BYTES, files: 1 },
});

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const smallJsonParser = express.json({ limit: '100kb' });
const messageJsonParser = express.json({ limit: '18mb' });
app.use((req: Request, res: Response, next: NextFunction) => {
  if (req.path.replace(/\/+$/, '') === '/api/messages' && req.method === 'POST') {
    next();
    return;
  }
  smallJsonParser(req, res, next);
});

// Public health check
app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

// Public hotline settings (non-sensitive)
app.get('/api/settings', (_req: Request, res: Response) => {
  const settings = getSettings();
  res.json({
    whatsappNumber: settings.whatsappNumber,
    whatsappMessage: settings.whatsappMessage,
    maxDurationSec: MAX_DURATION_SEC,
  });
});

function resolveAudioExtension(rawMime: string, originalName = ''): { mimeType: string; ext: string } | null {
  const normalized = normalizeMimeType(rawMime);
  const directExt = MIME_TO_EXT.get(normalized);
  if (directExt) {
    const cleanMime = normalized.startsWith('video/')
      ? normalized.replace('video/', 'audio/')
      : normalized;
    return { mimeType: cleanMime, ext: directExt };
  }
  const lowerName = originalName.toLowerCase();
  const extFallbacks: Array<[string, string, string]> = [
    ['.webm', 'audio/webm', '.webm'],
    ['.m4a', 'audio/mp4', '.m4a'],
    ['.mp4', 'audio/mp4', '.m4a'],
    ['.ogg', 'audio/ogg', '.ogg'],
    ['.mp3', 'audio/mpeg', '.mp3'],
    ['.wav', 'audio/wav', '.wav'],
    ['.aac', 'audio/aac', '.aac'],
    ['.flac', 'audio/flac', '.flac'],
    ['.3gp', 'audio/3gpp', '.3gp'],
    ['.caf', 'audio/x-caf', '.caf'],
  ];
  if (!normalized || normalized === 'application/octet-stream') {
    for (const [suffix, fallbackMime, ext] of extFallbacks) {
      if (lowerName.endsWith(suffix)) {
        return { mimeType: fallbackMime, ext };
      }
    }
    return { mimeType: 'audio/webm', ext: '.webm' };
  }
  return null;
}

function persistVoiceMessage(
  res: Response,
  params: {
    buffer: Buffer;
    rawMime: string;
    originalName?: string;
    rawName: unknown;
    rawEmail: unknown;
    rawTopic: unknown;
    rawNote: unknown;
    rawContact: unknown;
    rawDuration: unknown;
  }
): void {
  const { buffer, rawMime, originalName, rawName, rawEmail, rawTopic, rawNote, rawContact, rawDuration } =
    params;

  if (!buffer || buffer.length < 64) {
    res.status(400).json({ error: 'El mensaje de voz está vacío. Graba unos segundos antes de enviar.' });
    return;
  }

  if (buffer.length > MAX_AUDIO_BYTES) {
    res.status(413).json({ error: 'El audio supera el tamaño máximo permitido (12 MB).' });
    return;
  }

  const callerName = typeof rawName === 'string' ? rawName.trim().slice(0, 80) : '';
  if (!callerName) {
    res.status(400).json({ error: 'Escribe tu nombre para enviar el mensaje.' });
    return;
  }

  const callerEmail = typeof rawEmail === 'string' ? rawEmail.trim().toLowerCase().slice(0, 120) : '';
  if (!callerEmail || !EMAIL_REGEX.test(callerEmail)) {
    res.status(400).json({ error: 'Escribe un correo electrónico válido para enviar el mensaje.' });
    return;
  }

  const resolvedType = resolveAudioExtension(rawMime, originalName);
  if (!resolvedType) {
    res.status(400).json({
      error: 'Formato de audio no admitido. Usa grabación directa o archivos WebM, MP4, M4A, OGG, MP3 o WAV.',
    });
    return;
  }

  const rawTopicStr = typeof rawTopic === 'string' ? rawTopic.trim() : 'Desahogo';
  const topic = ALLOWED_TOPICS.has(rawTopicStr) ? rawTopicStr : 'Desahogo';
  const note = typeof rawNote === 'string' ? rawNote.trim().slice(0, 280) : '';
  const contact = typeof rawContact === 'string' ? rawContact.trim().slice(0, 80) : '';
  const parsedDuration = Number(rawDuration ?? 0);
  const durationSec = Number.isFinite(parsedDuration)
    ? Math.max(0, Math.min(MAX_DURATION_SEC + 30, Math.round(parsedDuration)))
    : 0;

  const id = crypto.randomUUID();
  const fileName = `${id}${resolvedType.ext}`;
  const targetPath = resolveAudioPath(fileName);
  if (!targetPath) {
    res.status(500).json({ error: 'Error interno al guardar el audio.' });
    return;
  }

  try {
    ensureDataDirs();
    fs.writeFileSync(targetPath, buffer);

    const newRecord: StoredMessage = {
      id,
      callerName,
      callerEmail,
      topic,
      note,
      contact,
      durationSec,
      mimeType: resolvedType.mimeType,
      fileName,
      fileSize: buffer.length,
      createdAt: new Date().toISOString(),
      listened: false,
      starred: false,
    };

    const existing = getMessages();
    existing.unshift(newRecord);
    saveMessages(existing);

    res.status(201).json({
      id: newRecord.id,
      createdAt: newRecord.createdAt,
      topic: newRecord.topic,
      callerName: newRecord.callerName,
    });
  } catch (err) {
    console.error('Failed to persist voice message:', err);
    if (fs.existsSync(targetPath)) {
      try {
        fs.unlinkSync(targetPath);
      } catch {
        // ignore cleanup failure
      }
    }
    res.status(500).json({ error: 'No se pudo guardar el mensaje de voz.' });
  }
}

// Public voice message submission (accepts JSON base64 or multipart/form-data)
app.post('/api/messages', (req: Request, res: Response, next: NextFunction) => {
  const ipKey = `upload:${req.ip || 'unknown'}`;
  if (!checkRateLimit(ipKey, 25, 10 * 60 * 1000)) {
    res.status(429).json({
      error: 'Has enviado muchos mensajes seguidos. Espera unos minutos e inténtalo de nuevo.',
    });
    return;
  }

  const contentType = (req.headers['content-type'] || '').toLowerCase();
  if (contentType.includes('application/json')) {
    messageJsonParser(req, res, (parseErr?: unknown) => {
      if (parseErr) {
        res.status(413).json({ error: 'El audio supera el tamaño máximo permitido (12 MB).' });
        return;
      }
      const rawBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
      if (!rawBase64) {
        res.status(400).json({ error: 'El mensaje de voz está vacío. Graba unos segundos antes de enviar.' });
        return;
      }
      const commaIdx = rawBase64.indexOf(',');
      const pureBase64 = rawBase64.startsWith('data:') && commaIdx !== -1 ? rawBase64.slice(commaIdx + 1) : rawBase64;
      let buffer: Buffer;
      try {
        buffer = Buffer.from(pureBase64, 'base64');
      } catch {
        res.status(400).json({ error: 'No se pudo decodificar el audio.' });
        return;
      }
      persistVoiceMessage(res, {
        buffer,
        rawMime: typeof req.body?.mimeType === 'string' ? req.body.mimeType : '',
        originalName: typeof req.body?.fileName === 'string' ? req.body.fileName : '',
        rawName: req.body?.callerName,
        rawEmail: req.body?.callerEmail,
        rawTopic: req.body?.topic,
        rawNote: req.body?.note,
        rawContact: req.body?.contact,
        rawDuration: req.body?.durationSec,
      });
    });
    return;
  }

  upload.single('audio')(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          error: 'El audio supera el tamaño máximo permitido (12 MB).',
        });
        return;
      }
      res.status(400).json({ error: 'No se pudo procesar el archivo de audio.' });
      return;
    }
    if (err) {
      next(err);
      return;
    }
    const file = req.file;
    if (!file || !file.buffer) {
      res.status(400).json({ error: 'El mensaje de voz está vacío. Graba unos segundos antes de enviar.' });
      return;
    }
    persistVoiceMessage(res, {
      buffer: file.buffer,
      rawMime: file.mimetype || '',
      originalName: file.originalname || '',
      rawName: req.body?.callerName,
      rawEmail: req.body?.callerEmail,
      rawTopic: req.body?.topic,
      rawNote: req.body?.note,
      rawContact: req.body?.contact,
      rawDuration: req.body?.durationSec,
    });
  });
});

// Admin auth status
app.get('/api/admin/status', (req: Request, res: Response) => {
  const source = getAdminSource();
  const token = extractBearerToken(req);
  res.json({
    configured: source !== 'none',
    source,
    authenticated: isTokenValid(token),
  });
});

// First-run atomic setup (only allowed when ADMIN_PASSCODE env is unset and no hash exists yet)
app.post('/api/admin/setup', (req: Request, res: Response) => {
  const ipKey = `setup:${req.ip || 'unknown'}`;
  if (!checkRateLimit(ipKey, 8, 60 * 1000)) {
    res.status(429).json({ error: 'Demasiados intentos. Espera un minuto.' });
    return;
  }

  if (getAdminSource() !== 'none') {
    res.status(409).json({ error: 'El panel ya tiene una clave configurada.' });
    return;
  }

  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
  if (passcode.length < 4 || passcode.length > 64) {
    res.status(400).json({ error: 'La clave debe tener entre 4 y 64 caracteres.' });
    return;
  }

  const { salt, hash } = hashPasscode(passcode);
  const record: StoredAdmin = {
    salt,
    hash,
    createdAt: new Date().toISOString(),
  };

  try {
    ensureDataDirs();
    fs.writeFileSync(ADMIN_FILE, JSON.stringify(record, null, 2), {
      encoding: 'utf-8',
      flag: 'wx',
    });
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EEXIST') {
      res.status(409).json({ error: 'El panel ya fue configurado.' });
      return;
    }
    res.status(500).json({ error: 'No se pudo guardar la clave de administración.' });
    return;
  }

  const token = issueSessionToken();
  res.status(201).json({ token, source: 'stored' });
});

// Admin login
app.post('/api/admin/login', (req: Request, res: Response) => {
  const ipKey = `login:${req.ip || 'unknown'}`;
  if (!checkRateLimit(ipKey, 8, 60 * 1000)) {
    res.status(429).json({ error: 'Demasiados intentos fallidos. Espera un minuto.' });
    return;
  }

  if (getAdminSource() === 'none') {
    res.status(400).json({ error: 'Primero configura la clave de administración.' });
    return;
  }

  const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
  if (!passcode || !verifyPasscode(passcode)) {
    res.status(401).json({ error: 'Clave incorrecta. Inténtalo de nuevo.' });
    return;
  }

  const token = issueSessionToken();
  res.json({ token, source: getAdminSource() });
});

app.post('/api/admin/logout', (req: Request, res: Response) => {
  const token = extractBearerToken(req);
  if (token) {
    activeSessions.delete(token);
  }
  res.json({ ok: true });
});

// Protected: change stored admin passcode
app.post('/api/admin/change-passcode', requireAdmin, (req: Request, res: Response) => {
  const ipKey = `change-pass:${req.ip || 'unknown'}`;
  if (!checkRateLimit(ipKey, 8, 60 * 1000)) {
    res.status(429).json({ error: 'Demasiados intentos. Espera un minuto.' });
    return;
  }

  if (getAdminSource() === 'env') {
    res.status(409).json({
      error:
        'La clave está definida en la variable secreta ADMIN_PASSCODE. Cámbiala desde Settings → Secrets.',
    });
    return;
  }

  const currentPasscode =
    typeof req.body?.currentPasscode === 'string' ? req.body.currentPasscode.trim() : '';
  const newPasscode =
    typeof req.body?.newPasscode === 'string' ? req.body.newPasscode.trim() : '';

  if (!currentPasscode || !verifyPasscode(currentPasscode)) {
    res.status(401).json({ error: 'La clave actual es incorrecta.' });
    return;
  }

  if (newPasscode.length < 4 || newPasscode.length > 64) {
    res.status(400).json({ error: 'La nueva clave debe tener entre 4 y 64 caracteres.' });
    return;
  }

  if (safeEqualStrings(currentPasscode, newPasscode)) {
    res.status(400).json({ error: 'La nueva clave debe ser distinta a la actual.' });
    return;
  }

  const { salt, hash } = hashPasscode(newPasscode);
  const record: StoredAdmin = {
    salt,
    hash,
    createdAt: new Date().toISOString(),
  };

  try {
    writeJsonAtomic(ADMIN_FILE, record);
    // Invalidate all other sessions while keeping the current session active
    const currentToken = extractBearerToken(req);
    for (const tokenKey of activeSessions.keys()) {
      if (tokenKey !== currentToken) {
        activeSessions.delete(tokenKey);
      }
    }
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'No se pudo actualizar la clave.' });
  }
});

// Protected: list voice messages
app.get('/api/admin/messages', requireAdmin, (_req: Request, res: Response) => {
  const all = getMessages().sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
  const unread = all.filter((m) => !m.listened).length;
  const starred = all.filter((m) => m.starred).length;
  res.json({
    messages: all.map(toPublicMessage),
    counts: {
      total: all.length,
      unread,
      listened: all.length - unread,
      starred,
    },
  });
});

// Protected: stream audio file
app.get('/api/admin/audio/:id', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!UUID_REGEX.test(id)) {
    res.status(400).json({ error: 'Identificador inválido.' });
    return;
  }

  const message = getMessages().find((m) => m.id === id);
  if (!message) {
    res.status(404).json({ error: 'Audio no encontrado.' });
    return;
  }

  const targetPath = resolveAudioPath(message.fileName);
  if (!targetPath || !fs.existsSync(targetPath)) {
    res.status(404).json({ error: 'Archivo de audio no disponible.' });
    return;
  }

  res.setHeader('Content-Type', message.mimeType || 'audio/webm');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.sendFile(targetPath);
});

// Protected: update listened / starred flags
app.patch('/api/admin/messages/:id', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!UUID_REGEX.test(id)) {
    res.status(400).json({ error: 'Identificador inválido.' });
    return;
  }

  const messages = getMessages();
  const idx = messages.findIndex((m) => m.id === id);
  if (idx === -1) {
    res.status(404).json({ error: 'Mensaje no encontrado.' });
    return;
  }

  const current = messages[idx];
  if (typeof req.body?.listened === 'boolean') {
    current.listened = req.body.listened;
  }
  if (typeof req.body?.starred === 'boolean') {
    current.starred = req.body.starred;
  }

  messages[idx] = current;
  saveMessages(messages);
  res.json(toPublicMessage(current));
});

// Protected: delete message and its audio file
app.delete('/api/admin/messages/:id', requireAdmin, (req: Request, res: Response) => {
  const id = String(req.params.id ?? '');
  if (!UUID_REGEX.test(id)) {
    res.status(400).json({ error: 'Identificador inválido.' });
    return;
  }

  const messages = getMessages();
  const idx = messages.findIndex((m) => m.id === id);
  if (idx === -1) {
    res.status(404).json({ error: 'Mensaje no encontrado.' });
    return;
  }

  const [removed] = messages.splice(idx, 1);
  saveMessages(messages);

  const targetPath = resolveAudioPath(removed.fileName);
  if (targetPath && fs.existsSync(targetPath)) {
    try {
      fs.unlinkSync(targetPath);
    } catch {
      // ignore missing file cleanup error
    }
  }

  res.json({ ok: true, id: removed.id });
});

// Protected: read/update WhatsApp Business settings
app.get('/api/admin/settings', requireAdmin, (_req: Request, res: Response) => {
  res.json(getSettings());
});

app.patch('/api/admin/settings', requireAdmin, (req: Request, res: Response) => {
  const current = getSettings();
  let whatsappNumber = current.whatsappNumber;
  let whatsappMessage = current.whatsappMessage;

  if (typeof req.body?.whatsappNumber === 'string') {
    const cleaned = sanitizeDigits(req.body.whatsappNumber);
    if (cleaned.length > 0 && cleaned.length < 7) {
      res.status(400).json({
        error: 'Ingresa un número válido con código de país (mínimo 7 dígitos).',
      });
      return;
    }
    whatsappNumber = cleaned;
  }

  if (typeof req.body?.whatsappMessage === 'string') {
    const trimmed = req.body.whatsappMessage.trim().slice(0, 300);
    whatsappMessage = trimmed.length > 0 ? trimmed : DEFAULT_WHATSAPP_MESSAGE;
  }

  const next: StoredSettings = { whatsappNumber, whatsappMessage };
  writeJsonAtomic(SETTINGS_FILE, next);
  res.json(next);
});

// Catch unknown API routes cleanly
app.all('/api/*', (_req: Request, res: Response) => {
  res.status(404).json({ error: 'Ruta de API no encontrada.' });
});

async function startServer(): Promise<void> {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
        ws: false,
        watch: null,
      },
      appType: 'spa',
    });
    app.get('/@vite/client', async (_req: Request, res: Response, next: NextFunction) => {
      try {
        const transformed = await vite.transformRequest('/@vite/client');
        if (!transformed?.code) {
          next();
          return;
        }
        const patched = transformed.code.replace(
          'transport.connect(createHMRHandler(handleMessage));',
          '/* HMR disabled in preview */'
        );
        res.setHeader('Content-Type', 'application/javascript');
        res.setHeader('Cache-Control', 'no-store');
        res.send(patched);
      } catch {
        next();
      }
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(DIST_DIR));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(DIST_DIR, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Menopause Hotline server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
