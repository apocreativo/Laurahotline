export const HOTLINE_TOPICS = [
  'Bochornos',
  'Sueño',
  'Humor',
  'Trabajo',
  'Desahogo',
  'Otro',
] as const;

export type HotlineTopic = (typeof HOTLINE_TOPICS)[number];

export interface PublicSettings {
  whatsappNumber: string;
  whatsappMessage: string;
  maxDurationSec: number;
  maxAudioBytes?: number;
}

export interface VoiceMessageRecord {
  id: string;
  callerName: string;
  callerEmail: string;
  topic: HotlineTopic;
  note: string;
  contact: string;
  durationSec: number;
  mimeType: string;
  fileSize: number;
  createdAt: string;
  listened: boolean;
  starred: boolean;
}

export interface AdminStatusResponse {
  configured: boolean;
  source: 'env' | 'stored' | 'none';
  authenticated: boolean;
}

export interface AdminMessagesResponse {
  messages: VoiceMessageRecord[];
  counts: {
    total: number;
    unread: number;
    listened: number;
    starred: number;
  };
}

export function formatDuration(seconds: number): string {
  const safe = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export function sanitizePhoneDigits(input: string): string {
  return input.replace(/\D/g, '').slice(0, 15);
}

export function buildWhatsAppUrl(number: string, text: string): string | null {
  const digits = sanitizePhoneDigits(number);
  if (digits.length < 7) {
    return null;
  }
  const encoded = encodeURIComponent(text.trim());
  return `https://wa.me/${digits}${encoded ? `?text=${encoded}` : ''}`;
}
