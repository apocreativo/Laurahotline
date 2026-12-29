import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  DEFAULT_WHATSAPP_MESSAGE,
  StorageNotConfiguredError,
  createMessage,
  deleteMessage,
  getMessageById,
  getSettings,
  getStoredAdmin,
  isBlobConfigured,
  isRunningOnVercel,
  listMessages,
  readAudioBuffer,
  sanitizeDigits,
  saveSettings,
  saveStoredAdmin,
  updateMessage,
  type StoredAdmin,
  type StoredMessage,
  type StoredSettings,
} from './store.ts';

const MAX_DURATION_SEC = 180;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const ALLOWED_TOPICS = new Set([
  'Bochornos',
  'Sueño',
  'Humor',
  'Trabajo',
  'Desahogo',
  'Otro',
]);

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

const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');
const rateLimitBuckets = new Map<string, { count: number; resetAt: number }>();

function getMaxAudioBytes(): number {
  // Vercel Serverless Functions enforce a 4.5 MB request body ceiling (~3 MB raw audio as base64 JSON).
  return isRunningOnVercel() ? 3 * 1024 * 1024 : 12 * 1024 * 1024;
}

function getSessionSecret(): string {
  const envSecret = (process.env.SESSION_SECRET ?? '').trim();
  if (envSecret.length >= 16) return envSecret;
  const blobToken = (process.env.BLOB_READ_WRITE_TOKEN ?? '').trim();
  if (blobToken) {
    return crypto
      .createHash('sha256')
      .update(`${blobToken}:menopause-hotline-session-v1`)
      .digest('hex');
  }
  return EPHEMERAL_SECRET;
}

function getEnvPasscode(): string {
  return (process.env.ADMIN_PASSCODE ?? '').trim();
}

async function getAdminState(): Promise<{
  source: 'env' | 'stored' | 'none';
  stored: StoredAdmin | null;
}> {
  if (getEnvPasscode().length > 0) {
    return { source: 'env', stored: null };
  }
  const stored = await getStoredAdmin();
  return { source: stored ? 'stored' : 'none', stored };
}

function getCredentialVersion(source: 'env' | 'stored' | 'none', stored: StoredAdmin | null): string {
  if (source === 'env') {
    return crypto.createHash('sha256').update(`env:${getEnvPasscode()}`).digest('hex').slice(0, 16);
  }
  if (source === 'stored' && stored) {
    return crypto.createHash('sha256').update(`stored:${stored.salt}:${stored.hash}`).digest('hex').slice(0, 16);
  }
  return 'none';
}

function hashPasscode(passcode: string, salt?: string): { salt: string; hash: string } {
  const useSalt = salt ?? crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(passcode, useSalt, 64).toString('hex');
  return { salt: useSalt, hash: derived };
}

function safeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function verifyPasscodeAgainstState(
  candidate: string,
  source: 'env' | 'stored' | 'none',
  stored: StoredAdmin | null
): boolean {
  if (source === 'env') {
    const candidateHash = crypto.createHash('sha256').update(candidate).digest('hex');
    const envHash = crypto.createHash('sha256').update(getEnvPasscode()).digest('hex');
    return safeEqualStrings(candidateHash, envHash);
  }
  if (source === 'stored' && stored) {
    const computed = hashPasscode(candidate, stored.salt).hash;
    return safeEqualStrings(computed, stored.hash);
  }
  return false;
}

function signSessionToken(ver: string): string {
  const payloadObj = { exp: Date.now() + SESSION_TTL_MS, ver };
  const payload = Buffer.from(JSON.stringify(payloadObj), 'utf-8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
  return `${payload}.${sig}`;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || typeof header !== 'string' || !header.startsWith('Bearer ')) {
    return null;
  }
  const token = header.slice(7).trim();
  return token.length > 0 ? token : null;
}

async function isTokenValid(token: string | null): Promise<boolean> {
  if (!token) return false;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return false;
  const payload = token.slice(0, dotIdx);
  const sig = token.slice(dotIdx + 1);
  if (!payload || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');

  if (!safeEqualStrings(sig, expectedSig)) return false;

  let decoded: { exp?: number; ver?: string };
  try {
    decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf-8')) as {
      exp?: number;
      ver?: string;
    };
  } catch {
    return false;
  }

  if (typeof decoded.exp !== 'number' || decoded.exp <= Date.now()) {
    return false;
  }

  const { source, stored } = await getAdminState();
  const currentVer = getCredentialVersion(source, stored);
  return currentVer !== 'none' && typeof decoded.ver === 'string' && safeEqualStrings(decoded.ver, currentVer);
}

function checkRateLimit(key: string, maxRequests: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = rateLimitBuckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    rateLimitBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= maxRequests) return false;
  bucket.count += 1;
  return true;
}

function handleApiError(res: Response, err: unknown, fallbackMessage: string): void {
  if (err instanceof StorageNotConfiguredError) {
    res.status(503).json({ error: err.message });
    return;
  }
  console.error(fallbackMessage, err);
  res.status(500).json({ error: fallbackMessage });
}

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  isTokenValid(token)
    .then((valid) => {
      if (!valid) {
        res.status(401).json({ error: 'Sesión no válida o expirada. Inicia sesión nuevamente.' });
        return;
      }
      next();
    })
    .catch((err) => handleApiError(res, err, 'Error verificando la sesión.'));
}

function normalizeMimeType(raw: string): string {
  return raw.split(';')[0].trim().toLowerCase();
}

function resolveAudioExtension(
  rawMime: string,
  originalName = ''
): { mimeType: string; ext: string } | null {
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

function hasParsedBody(req: Request): boolean {
  return Boolean(req.body && typeof req.body === 'object' && Object.keys(req.body).length > 0);
}

async function persistVoiceMessage(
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
): Promise<void> {
  const maxBytes = getMaxAudioBytes();
  const maxMb = Math.round(maxBytes / (1024 * 1024));
  const {
    buffer,
    rawMime,
    originalName,
    rawName,
    rawEmail,
    rawTopic,
    rawNote,
    rawContact,
    rawDuration,
  } = params;

  if (!buffer || buffer.length < 64) {
    res.status(400).json({ error: 'El mensaje de voz está vacío. Graba unos segundos antes de enviar.' });
    return;
  }

  if (buffer.length > maxBytes) {
    res.status(413).json({
      error: `El audio supera el tamaño máximo permitido (${maxMb} MB).`,
    });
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

  try {
    await createMessage(newRecord, buffer);
    res.status(201).json({
      id: newRecord.id,
      createdAt: newRecord.createdAt,
      topic: newRecord.topic,
      callerName: newRecord.callerName,
    });
  } catch (err) {
    handleApiError(res, err, 'No se pudo guardar el mensaje de voz.');
  }
}

export function createApiApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  const smallJsonParser = express.json({ limit: '100kb' });
  const messageJsonParser = express.json({
    limit: isRunningOnVercel() ? '4.5mb' : '18mb',
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: getMaxAudioBytes(), files: 1 },
  });

  app.use((req: Request, res: Response, next: NextFunction) => {
    if (req.path.replace(/\/+$/, '') === '/api/messages' && req.method === 'POST') {
      next();
      return;
    }
    if (hasParsedBody(req)) {
      next();
      return;
    }
    smallJsonParser(req, res, next);
  });

  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({
      ok: true,
      storage: isBlobConfigured()
        ? 'blob'
        : isRunningOnVercel()
          ? 'unconfigured'
          : 'local',
    });
  });

  app.get('/api/settings', async (_req: Request, res: Response) => {
    try {
      const settings = await getSettings();
      res.json({
        whatsappNumber: settings.whatsappNumber,
        whatsappMessage: settings.whatsappMessage,
        maxDurationSec: MAX_DURATION_SEC,
        maxAudioBytes: getMaxAudioBytes(),
      });
    } catch {
      res.json({
        whatsappNumber: sanitizeDigits(process.env.WHATSAPP_BUSINESS_NUMBER ?? ''),
        whatsappMessage: DEFAULT_WHATSAPP_MESSAGE,
        maxDurationSec: MAX_DURATION_SEC,
        maxAudioBytes: getMaxAudioBytes(),
      });
    }
  });

  app.post('/api/messages', (req: Request, res: Response, next: NextFunction) => {
    const ipKey = `upload:${req.ip || 'unknown'}`;
    if (!checkRateLimit(ipKey, 25, 10 * 60 * 1000)) {
      res.status(429).json({
        error: 'Has enviado muchos mensajes seguidos. Espera unos minutos e inténtalo de nuevo.',
      });
      return;
    }

    const handleJson = () => {
      const rawBase64 = typeof req.body?.audioBase64 === 'string' ? req.body.audioBase64.trim() : '';
      if (!rawBase64) {
        res.status(400).json({ error: 'El mensaje de voz está vacío. Graba unos segundos antes de enviar.' });
        return;
      }
      const commaIdx = rawBase64.indexOf(',');
      const pureBase64 =
        rawBase64.startsWith('data:') && commaIdx !== -1
          ? rawBase64.slice(commaIdx + 1)
          : rawBase64;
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
      }).catch((err) => handleApiError(res, err, 'No se pudo guardar el mensaje de voz.'));
    };

    const contentType = (req.headers['content-type'] || '').toLowerCase();
    if (contentType.includes('application/json')) {
      if (hasParsedBody(req)) {
        handleJson();
        return;
      }
      messageJsonParser(req, res, (parseErr?: unknown) => {
        if (parseErr) {
          const maxMb = Math.round(getMaxAudioBytes() / (1024 * 1024));
          res.status(413).json({
            error: `El audio supera el tamaño máximo permitido (${maxMb} MB).`,
          });
          return;
        }
        handleJson();
      });
      return;
    }

    upload.single('audio')(req, res, (err: unknown) => {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          const maxMb = Math.round(getMaxAudioBytes() / (1024 * 1024));
          res.status(413).json({
            error: `El audio supera el tamaño máximo permitido (${maxMb} MB).`,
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
      }).catch((err2) => handleApiError(res, err2, 'No se pudo guardar el mensaje de voz.'));
    });
  });

  app.get('/api/admin/status', async (req: Request, res: Response) => {
    try {
      const { source } = await getAdminState();
      const token = extractBearerToken(req);
      const authenticated = await isTokenValid(token);
      res.json({
        configured: source !== 'none',
        source,
        authenticated,
      });
    } catch (err) {
      handleApiError(res, err, 'No se pudo verificar el estado de administración.');
    }
  });

  app.post('/api/admin/setup', async (req: Request, res: Response) => {
    const ipKey = `setup:${req.ip || 'unknown'}`;
    if (!checkRateLimit(ipKey, 8, 60 * 1000)) {
      res.status(429).json({ error: 'Demasiados intentos. Espera un minuto.' });
      return;
    }

    try {
      const { source } = await getAdminState();
      if (source !== 'none') {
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

      const saved = await saveStoredAdmin(record, { exclusive: true });
      if (!saved) {
        res.status(409).json({ error: 'El panel ya fue configurado.' });
        return;
      }

      const token = signSessionToken(getCredentialVersion('stored', record));
      res.status(201).json({ token, source: 'stored' });
    } catch (err) {
      handleApiError(res, err, 'No se pudo guardar la clave de administración.');
    }
  });

  app.post('/api/admin/login', async (req: Request, res: Response) => {
    const ipKey = `login:${req.ip || 'unknown'}`;
    if (!checkRateLimit(ipKey, 8, 60 * 1000)) {
      res.status(429).json({ error: 'Demasiados intentos fallidos. Espera un minuto.' });
      return;
    }

    try {
      const { source, stored } = await getAdminState();
      if (source === 'none') {
        res.status(400).json({ error: 'Primero configura la clave de administración.' });
        return;
      }

      const passcode = typeof req.body?.passcode === 'string' ? req.body.passcode.trim() : '';
      if (!passcode || !verifyPasscodeAgainstState(passcode, source, stored)) {
        res.status(401).json({ error: 'Clave incorrecta. Inténtalo de nuevo.' });
        return;
      }

      const token = signSessionToken(getCredentialVersion(source, stored));
      res.json({ token, source });
    } catch (err) {
      handleApiError(res, err, 'No se pudo iniciar sesión.');
    }
  });

  app.post('/api/admin/logout', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  app.post('/api/admin/change-passcode', requireAdmin, async (req: Request, res: Response) => {
    const ipKey = `change-pass:${req.ip || 'unknown'}`;
    if (!checkRateLimit(ipKey, 8, 60 * 1000)) {
      res.status(429).json({ error: 'Demasiados intentos. Espera un minuto.' });
      return;
    }

    try {
      const { source, stored } = await getAdminState();
      if (source === 'env') {
        res.status(409).json({
          error:
            'La clave está definida en la variable secreta ADMIN_PASSCODE. Cámbiala desde la configuración de variables de entorno.',
        });
        return;
      }

      const currentPasscode =
        typeof req.body?.currentPasscode === 'string' ? req.body.currentPasscode.trim() : '';
      const newPasscode =
        typeof req.body?.newPasscode === 'string' ? req.body.newPasscode.trim() : '';

      if (!currentPasscode || !verifyPasscodeAgainstState(currentPasscode, source, stored)) {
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

      await saveStoredAdmin(record, { exclusive: false });
      // Return a fresh signed token bound to the new password hash (invalidates all old tokens automatically).
      const newToken = signSessionToken(getCredentialVersion('stored', record));
      res.json({ ok: true, token: newToken });
    } catch (err) {
      handleApiError(res, err, 'No se pudo actualizar la clave.');
    }
  });

  app.get('/api/admin/messages', requireAdmin, async (_req: Request, res: Response) => {
    try {
      const all = await listMessages();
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
    } catch (err) {
      handleApiError(res, err, 'No se pudieron cargar los mensajes de voz.');
    }
  });

  app.get('/api/admin/audio/:id', requireAdmin, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }

    try {
      const message = await getMessageById(id);
      if (!message) {
        res.status(404).json({ error: 'Audio no encontrado.' });
        return;
      }

      const audio = await readAudioBuffer(message.fileName);
      if (!audio) {
        res.status(404).json({ error: 'Archivo de audio no disponible.' });
        return;
      }

      res.setHeader('Content-Type', message.mimeType || audio.contentType || 'audio/webm');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(audio.buffer);
    } catch (err) {
      handleApiError(res, err, 'No se pudo cargar el audio.');
    }
  });

  app.patch('/api/admin/messages/:id', requireAdmin, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }

    try {
      const updated = await updateMessage(id, {
        listened: typeof req.body?.listened === 'boolean' ? req.body.listened : undefined,
        starred: typeof req.body?.starred === 'boolean' ? req.body.starred : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: 'Mensaje no encontrado.' });
        return;
      }
      res.json(toPublicMessage(updated));
    } catch (err) {
      handleApiError(res, err, 'No se pudo actualizar el mensaje.');
    }
  });

  app.delete('/api/admin/messages/:id', requireAdmin, async (req: Request, res: Response) => {
    const id = String(req.params.id ?? '');
    if (!UUID_REGEX.test(id)) {
      res.status(400).json({ error: 'Identificador inválido.' });
      return;
    }

    try {
      const deleted = await deleteMessage(id);
      if (!deleted) {
        res.status(404).json({ error: 'Mensaje no encontrado.' });
        return;
      }
      res.json({ ok: true, id });
    } catch (err) {
      handleApiError(res, err, 'No se pudo eliminar el mensaje.');
    }
  });

  app.get('/api/admin/settings', requireAdmin, async (_req: Request, res: Response) => {
    try {
      res.json(await getSettings());
    } catch (err) {
      handleApiError(res, err, 'No se pudo leer la configuración.');
    }
  });

  app.patch('/api/admin/settings', requireAdmin, async (req: Request, res: Response) => {
    try {
      const current = await getSettings();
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
      await saveSettings(next);
      res.json(next);
    } catch (err) {
      handleApiError(res, err, 'No se pudo guardar la configuración.');
    }
  });

  app.all('/api/*', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'Ruta de API no encontrada.' });
  });

  return app;
}
