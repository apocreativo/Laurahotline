import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { del, get, list, put } from '@vercel/blob';

export interface StoredMessage {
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

export interface StoredAdmin {
  salt: string;
  hash: string;
  createdAt: string;
}

export interface StoredSettings {
  whatsappNumber: string;
  whatsappMessage: string;
}

export class StorageNotConfiguredError extends Error {
  constructor() {
    super(
      'Falta conectar Vercel Blob en tu proyecto (Storage → Blob → Private → Connect Project) para guardar y escuchar los audios.'
    );
    this.name = 'StorageNotConfiguredError';
  }
}

export const DEFAULT_WHATSAPP_MESSAGE =
  'Hola, vengo de Menopause Hotline y quiero hablar sobre un tema hormonal.';

const DATA_DIR = path.resolve(process.cwd(), 'data');
const AUDIO_DIR = path.resolve(DATA_DIR, 'audio');
const MESSAGES_FILE = path.resolve(DATA_DIR, 'messages.json');
const ADMIN_FILE = path.resolve(DATA_DIR, 'admin.json');
const SETTINGS_FILE = path.resolve(DATA_DIR, 'settings.json');

const BLOB_META_PREFIX = 'meta/messages/';
const BLOB_AUDIO_PREFIX = 'audio/';
const BLOB_ADMIN_PATH = 'meta/admin.json';
const BLOB_SETTINGS_PATH = 'meta/settings.json';

export function isBlobConfigured(): boolean {
  return Boolean(
    (process.env.BLOB_READ_WRITE_TOKEN ?? '').trim() ||
      (process.env.BLOB_STORE_ID ?? '').trim()
  );
}

export function isRunningOnVercel(): boolean {
  return process.env.VERCEL === '1' || Boolean(process.env.VERCEL_ENV);
}

function assertStorageReady(): 'blob' | 'local' {
  if (isBlobConfigured()) return 'blob';
  if (isRunningOnVercel()) {
    throw new StorageNotConfiguredError();
  }
  return 'local';
}

function ensureLocalDirs(): void {
  fs.mkdirSync(AUDIO_DIR, { recursive: true });
}

function resolveLocalAudioPath(fileName: string): string | null {
  const safeBase = path.basename(fileName);
  if (safeBase !== fileName) return null;
  const resolved = path.resolve(AUDIO_DIR, safeBase);
  if (!resolved.startsWith(AUDIO_DIR + path.sep)) return null;
  return resolved;
}

function readLocalJson<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    return JSON.parse(fs.readFileSync(filePath, 'utf-8')) as T;
  } catch {
    return fallback;
  }
}

function writeLocalJsonAtomic(filePath: string, data: unknown): void {
  ensureLocalDirs();
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

async function readBlobJson<T>(pathname: string): Promise<T | null> {
  const result = await get(pathname, { access: 'private', useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) {
    return null;
  }
  const text = await new Response(result.stream).text();
  return JSON.parse(text) as T;
}

export function sanitizeDigits(value: string): string {
  return value.replace(/\D/g, '').slice(0, 15);
}

// --- Admin credentials ---

export async function getStoredAdmin(): Promise<StoredAdmin | null> {
  const mode = assertStorageReady();
  const raw =
    mode === 'blob'
      ? await readBlobJson<StoredAdmin>(BLOB_ADMIN_PATH).catch(() => null)
      : readLocalJson<StoredAdmin | null>(ADMIN_FILE, null);

  if (
    raw &&
    typeof raw.salt === 'string' &&
    typeof raw.hash === 'string' &&
    raw.salt.length > 0 &&
    raw.hash.length > 0
  ) {
    return raw;
  }
  return null;
}

export async function saveStoredAdmin(
  record: StoredAdmin,
  options: { exclusive?: boolean } = {}
): Promise<boolean> {
  const mode = assertStorageReady();
  if (mode === 'blob') {
    try {
      await put(BLOB_ADMIN_PATH, JSON.stringify(record, null, 2), {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: !options.exclusive,
        contentType: 'application/json',
      });
      return true;
    } catch (err) {
      if (options.exclusive) {
        return false;
      }
      throw err;
    }
  }

  ensureLocalDirs();
  if (options.exclusive) {
    try {
      fs.writeFileSync(ADMIN_FILE, JSON.stringify(record, null, 2), {
        encoding: 'utf-8',
        flag: 'wx',
      });
      return true;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'EEXIST') return false;
      throw err;
    }
  }
  writeLocalJsonAtomic(ADMIN_FILE, record);
  return true;
}

// --- Settings ---

export async function getSettings(): Promise<StoredSettings> {
  const envPhone = sanitizeDigits(process.env.WHATSAPP_BUSINESS_NUMBER ?? '');
  let saved: Partial<StoredSettings> = {};

  if (isBlobConfigured()) {
    saved = (await readBlobJson<Partial<StoredSettings>>(BLOB_SETTINGS_PATH).catch(() => null)) ?? {};
  } else if (!isRunningOnVercel()) {
    saved = readLocalJson<Partial<StoredSettings>>(SETTINGS_FILE, {});
  }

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

export async function saveSettings(next: StoredSettings): Promise<void> {
  const mode = assertStorageReady();
  if (mode === 'blob') {
    await put(BLOB_SETTINGS_PATH, JSON.stringify(next, null, 2), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    });
    return;
  }
  writeLocalJsonAtomic(SETTINGS_FILE, next);
}

// --- Voice messages ---

export async function listMessages(): Promise<StoredMessage[]> {
  const mode = assertStorageReady();
  if (mode === 'blob') {
    const { blobs } = await list({ prefix: BLOB_META_PREFIX, limit: 200 });
    const sorted = [...blobs].sort(
      (a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime()
    );

    const entries = await Promise.all(
      sorted.map(async (item) => {
        try {
          return await readBlobJson<StoredMessage>(item.pathname);
        } catch {
          return null;
        }
      })
    );

    return entries
      .filter((m): m is StoredMessage => Boolean(m && typeof m.id === 'string'))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  const listLocal = readLocalJson<StoredMessage[]>(MESSAGES_FILE, []);
  return (Array.isArray(listLocal) ? listLocal : []).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );
}

export async function getMessageById(id: string): Promise<StoredMessage | null> {
  const mode = assertStorageReady();
  if (mode === 'blob') {
    return await readBlobJson<StoredMessage>(`${BLOB_META_PREFIX}${id}.json`).catch(() => null);
  }
  const all = readLocalJson<StoredMessage[]>(MESSAGES_FILE, []);
  return (Array.isArray(all) ? all : []).find((m) => m.id === id) ?? null;
}

export async function createMessage(record: StoredMessage, audioBuffer: Buffer): Promise<void> {
  const mode = assertStorageReady();
  if (mode === 'blob') {
    const audioPath = `${BLOB_AUDIO_PREFIX}${path.basename(record.fileName)}`;
    const metaPath = `${BLOB_META_PREFIX}${record.id}.json`;

    await put(audioPath, audioBuffer, {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: false,
      contentType: record.mimeType || 'audio/webm',
    });

    try {
      await put(metaPath, JSON.stringify(record, null, 2), {
        access: 'private',
        addRandomSuffix: false,
        allowOverwrite: false,
        contentType: 'application/json',
      });
    } catch (err) {
      await del(audioPath).catch(() => {});
      throw err;
    }
    return;
  }

  const targetPath = resolveLocalAudioPath(record.fileName);
  if (!targetPath) {
    throw new Error('Invalid audio path');
  }
  ensureLocalDirs();
  fs.writeFileSync(targetPath, audioBuffer);
  try {
    const existing = readLocalJson<StoredMessage[]>(MESSAGES_FILE, []);
    const next = Array.isArray(existing) ? existing : [];
    next.unshift(record);
    writeLocalJsonAtomic(MESSAGES_FILE, next);
  } catch (err) {
    if (fs.existsSync(targetPath)) {
      try {
        fs.unlinkSync(targetPath);
      } catch {
        // ignore cleanup error
      }
    }
    throw err;
  }
}

export async function updateMessage(
  id: string,
  patch: { listened?: boolean; starred?: boolean }
): Promise<StoredMessage | null> {
  const mode = assertStorageReady();
  if (mode === 'blob') {
    const metaPath = `${BLOB_META_PREFIX}${id}.json`;
    const current = await readBlobJson<StoredMessage>(metaPath).catch(() => null);
    if (!current) return null;
    if (typeof patch.listened === 'boolean') current.listened = patch.listened;
    if (typeof patch.starred === 'boolean') current.starred = patch.starred;
    await put(metaPath, JSON.stringify(current, null, 2), {
      access: 'private',
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: 'application/json',
    });
    return current;
  }

  const messages = readLocalJson<StoredMessage[]>(MESSAGES_FILE, []);
  if (!Array.isArray(messages)) return null;
  const idx = messages.findIndex((m) => m.id === id);
  if (idx === -1) return null;
  const current = messages[idx];
  if (typeof patch.listened === 'boolean') current.listened = patch.listened;
  if (typeof patch.starred === 'boolean') current.starred = patch.starred;
  messages[idx] = current;
  writeLocalJsonAtomic(MESSAGES_FILE, messages);
  return current;
}

export async function deleteMessage(id: string): Promise<boolean> {
  const mode = assertStorageReady();
  if (mode === 'blob') {
    const metaPath = `${BLOB_META_PREFIX}${id}.json`;
    const current = await readBlobJson<StoredMessage>(metaPath).catch(() => null);
    if (!current) return false;
    const audioPath = `${BLOB_AUDIO_PREFIX}${path.basename(current.fileName)}`;
    await Promise.all([
      del(metaPath).catch(() => {}),
      del(audioPath).catch(() => {}),
    ]);
    return true;
  }

  const messages = readLocalJson<StoredMessage[]>(MESSAGES_FILE, []);
  if (!Array.isArray(messages)) return false;
  const idx = messages.findIndex((m) => m.id === id);
  if (idx === -1) return false;
  const [removed] = messages.splice(idx, 1);
  writeLocalJsonAtomic(MESSAGES_FILE, messages);

  const targetPath = resolveLocalAudioPath(removed.fileName);
  if (targetPath && fs.existsSync(targetPath)) {
    try {
      fs.unlinkSync(targetPath);
    } catch {
      // ignore cleanup error
    }
  }
  return true;
}

export async function readAudioBuffer(
  fileName: string
): Promise<{ buffer: Buffer; contentType?: string } | null> {
  const mode = assertStorageReady();
  if (mode === 'blob') {
    const audioPath = `${BLOB_AUDIO_PREFIX}${path.basename(fileName)}`;
    const result = await get(audioPath, { access: 'private', useCache: false }).catch(
      () => null
    );
    if (!result || result.statusCode !== 200 || !result.stream) {
      return null;
    }
    const arrayBuffer = await new Response(result.stream).arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuffer),
      contentType: result.blob.contentType || undefined,
    };
  }

  const targetPath = resolveLocalAudioPath(fileName);
  if (!targetPath || !fs.existsSync(targetPath)) {
    return null;
  }
  return { buffer: fs.readFileSync(targetPath) };
}
