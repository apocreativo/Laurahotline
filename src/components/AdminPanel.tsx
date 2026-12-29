import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Check,
  CheckCheck,
  Eye,
  EyeOff,
  Lock,
  LogOut,
  RefreshCw,
  Search,
  Settings,
  Star,
  Trash2,
  Volume2,
} from 'lucide-react';
import {
  HOTLINE_TOPICS,
  buildWhatsAppUrl,
  formatDuration,
  sanitizePhoneDigits,
  type AdminMessagesResponse,
  type AdminStatusResponse,
  type PublicSettings,
  type VoiceMessageRecord,
} from '../types';
import { SecureAudioPlayer } from './SecureAudioPlayer';
import { WhatsAppIcon } from './WhatsAppIcon';

interface AdminPanelProps {
  onClose: () => void;
  onSettingsUpdated: (next: PublicSettings) => void;
  maxDurationSec: number;
}

type StatusFilter = 'all' | 'unread' | 'listened' | 'starred';
type AdminTab = 'messages' | 'settings';

const STUDIO_BG_URL = '/assets/aistudio/menopausehotlinelauratermini_33712bcc.png';

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('es', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function getExtensionFromMime(mimeType: string): string {
  const base = mimeType.split(';')[0].trim().toLowerCase();
  if (base.includes('mp4') || base.includes('m4a')) return 'm4a';
  if (base.includes('ogg')) return 'ogg';
  if (base.includes('mpeg') || base.includes('mp3')) return 'mp3';
  if (base.includes('wav')) return 'wav';
  if (base.includes('aac')) return 'aac';
  return 'webm';
}

export function AdminPanel({ onClose, onSettingsUpdated, maxDurationSec }: AdminPanelProps) {
  const [statusLoading, setStatusLoading] = useState(true);
  const [configured, setConfigured] = useState(true);
  const [adminSource, setAdminSource] = useState<'env' | 'stored' | 'none'>('none');
  const [token, setToken] = useState<string | null>(null);

  // Auth form fields
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [showPasscode, setShowPasscode] = useState(false);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // Console state
  const [activeTab, setActiveTab] = useState<AdminTab>('messages');
  const [messages, setMessages] = useState<VoiceMessageRecord[]>([]);
  const [counts, setCounts] = useState({ total: 0, unread: 0, listened: 0, starred: 0 });
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [topicFilter, setTopicFilter] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  // Settings form state
  const [waNumberInput, setWaNumberInput] = useState('');
  const [waMessageInput, setWaMessageInput] = useState('');
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsNotice, setSettingsNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Change passcode state
  const [currentPasscode, setCurrentPasscode] = useState('');
  const [newPasscode, setNewPasscode] = useState('');
  const [confirmNewPasscode, setConfirmNewPasscode] = useState('');
  const [showChangePass, setShowChangePass] = useState(false);
  const [passChanging, setPassChanging] = useState(false);
  const [passNotice, setPassNotice] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const checkAdminStatus = useCallback(async () => {
    setStatusLoading(true);
    try {
      const res = await fetch('/api/admin/status');
      const data = (await res.json()) as AdminStatusResponse;
      setConfigured(Boolean(data.configured));
      setAdminSource(data.source || 'none');
    } catch {
      setAuthError('No se pudo conectar con el servidor.');
    } finally {
      setStatusLoading(false);
    }
  }, []);

  useEffect(() => {
    checkAdminStatus();
  }, [checkAdminStatus]);

  const loadMessages = useCallback(async (authToken: string) => {
    setLoadingMessages(true);
    setListError(null);
    try {
      const res = await fetch('/api/admin/messages', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (res.status === 401) {
        setToken(null);
        setAuthError('Tu sesión expiró. Vuelve a ingresar tu clave.');
        return;
      }
      if (!res.ok) {
        setListError('No se pudieron cargar los mensajes de voz.');
        return;
      }
      const data = (await res.json()) as AdminMessagesResponse;
      setMessages(data.messages);
      setCounts(data.counts);
    } catch {
      setListError('Error de conexión al cargar los audios.');
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  const loadAdminSettings = useCallback(async (authToken: string) => {
    try {
      const res = await fetch('/api/admin/settings', {
        headers: { Authorization: `Bearer ${authToken}` },
      });
      if (!res.ok) return;
      const data = (await res.json()) as { whatsappNumber: string; whatsappMessage: string };
      setWaNumberInput(data.whatsappNumber || '');
      setWaMessageInput(data.whatsappMessage || '');
    } catch {
      // ignore non-blocking fetch error
    }
  }, []);

  useEffect(() => {
    if (token) {
      loadMessages(token);
      loadAdminSettings(token);
    }
  }, [token, loadMessages, loadAdminSettings]);

  const recomputeCounts = (list: VoiceMessageRecord[]) => {
    const unread = list.filter((m) => !m.listened).length;
    const starred = list.filter((m) => m.starred).length;
    setCounts({
      total: list.length,
      unread,
      listened: list.length - unread,
      starred,
    });
  };

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);

    const trimmed = passcode.trim();
    if (!trimmed) {
      setAuthError('Ingresa la clave de administración.');
      return;
    }

    if (!configured) {
      if (trimmed.length < 4) {
        setAuthError('La clave debe tener al menos 4 caracteres.');
        return;
      }
      if (trimmed !== confirmPasscode.trim()) {
        setAuthError('Las claves no coinciden.');
        return;
      }
    }

    setAuthSubmitting(true);
    try {
      const endpoint = configured ? '/api/admin/login' : '/api/admin/setup';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passcode: trimmed }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        token?: string;
        source?: 'env' | 'stored' | 'none';
        error?: string;
      };

      if (!res.ok || !payload.token) {
        setAuthError(payload.error || 'No se pudo iniciar sesión.');
        return;
      }

      setConfigured(true);
      if (payload.source) {
        setAdminSource(payload.source);
      }
      setPasscode('');
      setConfirmPasscode('');
      setToken(payload.token);
    } catch {
      setAuthError('Error de conexión con el servidor.');
    } finally {
      setAuthSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (token) {
      await fetch('/api/admin/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      }).catch(() => {});
    }
    setToken(null);
    setMessages([]);
    setConfirmDeleteId(null);
  };

  const handleUpdateFlag = async (
    id: string,
    patch: { listened?: boolean; starred?: boolean }
  ) => {
    if (!token) return;
    try {
      const res = await fetch(`/api/admin/messages/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(patch),
      });
      if (!res.ok) return;
      const updated = (await res.json()) as VoiceMessageRecord;
      setMessages((prev) => {
        const next = prev.map((m) => (m.id === id ? updated : m));
        recomputeCounts(next);
        return next;
      });
    } catch {
      // ignore transient toggle error
    }
  };

  const handleDelete = async (id: string) => {
    if (!token) return;
    try {
      const res = await fetch(`/api/admin/messages/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) return;
      setConfirmDeleteId(null);
      setMessages((prev) => {
        const next = prev.filter((m) => m.id !== id);
        recomputeCounts(next);
        return next;
      });
    } catch {
      // ignore
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setSettingsSaving(true);
    setSettingsNotice(null);

    try {
      const res = await fetch('/api/admin/settings', {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          whatsappNumber: waNumberInput,
          whatsappMessage: waMessageInput,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        whatsappNumber?: string;
        whatsappMessage?: string;
        error?: string;
      };
      if (!res.ok) {
        setSettingsNotice({
          type: 'error',
          text: payload.error || 'No se pudo guardar la configuración.',
        });
        return;
      }
      const next: PublicSettings = {
        whatsappNumber: payload.whatsappNumber ?? '',
        whatsappMessage: payload.whatsappMessage ?? '',
        maxDurationSec,
      };
      setWaNumberInput(next.whatsappNumber);
      setWaMessageInput(next.whatsappMessage);
      onSettingsUpdated(next);
      setSettingsNotice({
        type: 'success',
        text: 'Configuración de WhatsApp Business guardada.',
      });
    } catch {
      setSettingsNotice({
        type: 'error',
        text: 'Error de conexión al guardar la configuración.',
      });
    } finally {
      setSettingsSaving(false);
    }
  };

  const handleChangePasscode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setPassNotice(null);

    const curr = currentPasscode.trim();
    const next = newPasscode.trim();
    const conf = confirmNewPasscode.trim();

    if (!curr) {
      setPassNotice({ type: 'error', text: 'Ingresa tu clave actual.' });
      return;
    }
    if (next.length < 4 || next.length > 64) {
      setPassNotice({
        type: 'error',
        text: 'La nueva clave debe tener entre 4 y 64 caracteres.',
      });
      return;
    }
    if (next !== conf) {
      setPassNotice({ type: 'error', text: 'Las nuevas claves no coinciden.' });
      return;
    }

    setPassChanging(true);
    try {
      const res = await fetch('/api/admin/change-passcode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ currentPasscode: curr, newPasscode: next }),
      });

      const payload = (await res.json().catch(() => ({}))) as {
        token?: string;
        error?: string;
      };
      if (!res.ok) {
        setPassNotice({
          type: 'error',
          text: payload.error || 'No se pudo cambiar la clave.',
        });
        return;
      }

      if (payload.token) {
        setToken(payload.token);
      }
      setCurrentPasscode('');
      setNewPasscode('');
      setConfirmNewPasscode('');
      setPassNotice({
        type: 'success',
        text: 'Clave actualizada correctamente. Las demás sesiones fueron cerradas.',
      });
    } catch {
      setPassNotice({
        type: 'error',
        text: 'Error de conexión al cambiar la clave.',
      });
    } finally {
      setPassChanging(false);
    }
  };

  const filteredMessages = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return messages.filter((m) => {
      if (statusFilter === 'unread' && m.listened) return false;
      if (statusFilter === 'listened' && !m.listened) return false;
      if (statusFilter === 'starred' && !m.starred) return false;
      if (topicFilter !== 'all' && m.topic !== topicFilter) return false;
      if (query) {
        const hay = `${m.callerName} ${m.callerEmail || ''} ${m.note} ${m.contact} ${m.topic}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [messages, statusFilter, topicFilter, searchQuery]);

  const previewWaUrl = buildWhatsAppUrl(waNumberInput, waMessageInput);

  // Unauthenticated gate screen
  if (!token) {
    return (
      <div className="fixed inset-0 z-50 overflow-y-auto bg-[#23191c]">
        <img
          src={STUDIO_BG_URL}
          alt=""
          aria-hidden="true"
          className="fixed inset-0 w-full h-full object-cover object-top opacity-35"
        />
        <div
          aria-hidden="true"
          className="fixed inset-0 bg-gradient-to-br from-[#23191c]/90 via-[#321b22]/85 to-[#23191c]/92"
        />

        <div className="relative min-h-full flex flex-col items-center justify-center px-4 py-10">
          <div className="w-full max-w-md rounded-2xl bg-[#fdf5f6] border border-[#e4cdd2] shadow-2xl p-7 sm:p-8 text-[#23191c]">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-[#6c575d] hover:text-[#a91e30] mb-6 whitespace-nowrap"
            >
              <ArrowLeft className="w-4 h-4" />
              Volver a la línea
            </button>

            <div className="flex items-center gap-3 mb-2">
              <div className="w-10 h-10 rounded-xl bg-[#fbe8ec] text-[#a91e30] flex items-center justify-center shrink-0">
                <Lock className="w-5 h-5" />
              </div>
              <div>
                <h1 className="font-display text-2xl font-semibold text-[#23191c] leading-tight">
                  Panel de administración
                </h1>
              </div>
            </div>

            {statusLoading ? (
              <p className="text-sm text-[#6c575d] py-6">Verificando acceso…</p>
            ) : (
              <>
                <p className="text-sm text-[#5b484e] leading-relaxed mb-6">
                  {configured
                    ? 'Ingresa la clave para escuchar los mensajes de voz privados y configurar WhatsApp Business.'
                    : 'Configura la clave de acceso por primera vez para proteger los mensajes de voz privados.'}
                </p>

                <form onSubmit={handleAuthSubmit} className="space-y-4">
                  <div>
                    <label
                      htmlFor="admin-passcode"
                      className="block text-xs font-medium text-[#5b484e] mb-1.5"
                    >
                      {configured ? 'Clave de administración' : 'Nueva clave de administración'}
                    </label>
                    <div className="relative">
                      <input
                        id="admin-passcode"
                        type={showPasscode ? 'text' : 'password'}
                        value={passcode}
                        onChange={(e) => setPasscode(e.target.value)}
                        autoFocus
                        autoComplete={configured ? 'current-password' : 'new-password'}
                        placeholder="Ingresa tu clave"
                        className="w-full rounded-lg bg-white border border-[#dec2c8] pl-3.5 pr-10 py-2.5 text-sm text-[#23191c] focus:border-[#a91e30] focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPasscode((v) => !v)}
                        aria-label={showPasscode ? 'Ocultar clave' : 'Mostrar clave'}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#7a646b] hover:text-[#23191c] p-1"
                      >
                        {showPasscode ? (
                          <EyeOff className="w-4 h-4" />
                        ) : (
                          <Eye className="w-4 h-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {!configured && (
                    <div>
                      <label
                        htmlFor="admin-passcode-confirm"
                        className="block text-xs font-medium text-[#5b484e] mb-1.5"
                      >
                        Confirmar clave
                      </label>
                      <input
                        id="admin-passcode-confirm"
                        type={showPasscode ? 'text' : 'password'}
                        value={confirmPasscode}
                        onChange={(e) => setConfirmPasscode(e.target.value)}
                        autoComplete="new-password"
                        placeholder="Repite tu clave"
                        className="w-full rounded-lg bg-white border border-[#dec2c8] px-3.5 py-2.5 text-sm text-[#23191c] focus:border-[#a91e30] focus:outline-none"
                      />
                    </div>
                  )}

                  {authError && (
                    <p
                      role="alert"
                      className="text-xs font-medium text-[#8d1827] bg-[#fbe8ec] border border-[#e9b8c2] rounded-lg px-3 py-2"
                    >
                      {authError}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={authSubmitting}
                    className="w-full rounded-lg bg-[#a91e30] hover:bg-[#8d1827] disabled:bg-[#cfa4ac] text-white text-sm font-semibold py-2.5 px-4 transition-colors"
                  >
                    {authSubmitting
                      ? 'Verificando…'
                      : configured
                        ? 'Entrar al panel'
                        : 'Guardar clave y entrar'}
                  </button>
                </form>
              </>
            )}
          </div>
        </div>
      </div>
    );
  }

  // Authenticated Admin Studio Console
  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-[#faf2f3] text-[#23191c]">
      {/* Top Bar */}
      <header className="sticky top-0 z-10 bg-[#fdf5f6]/95 backdrop-blur-md border-b border-[#e4cdd2]">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-4 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 text-sm font-medium text-[#5b484e] hover:text-[#a91e30] whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              Volver
            </button>
            <span className="h-4 w-px bg-[#e4cdd2] shrink-0" aria-hidden="true" />
            <h1 className="font-display text-lg font-semibold text-[#23191c] truncate whitespace-nowrap">
              Menopause Hotline · Admin
            </h1>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => loadMessages(token)}
              disabled={loadingMessages}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-[#5b484e] hover:text-[#a91e30] hover:bg-[#fbe8ec] transition-colors whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingMessages ? 'animate-spin' : ''}`} />
              Actualizar
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg border border-[#dcc0c7] bg-white hover:bg-[#fbe8ec] text-xs font-medium text-[#23191c] transition-colors whitespace-nowrap shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
              Salir
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-8">
        {/* Tabs + Summary metrics */}
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-6 border-b border-[#e4cdd2]">
          <div className="space-y-4">
            <div
              className="inline-flex items-center gap-1 p-1 rounded-lg bg-[#f3e1e5]"
              role="tablist"
              aria-label="Secciones de administración"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'messages'}
                onClick={() => setActiveTab('messages')}
                className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'messages'
                    ? 'bg-white text-[#23191c] shadow-sm'
                    : 'text-[#5b484e] hover:text-[#23191c]'
                }`}
              >
                <Volume2 className="w-3.5 h-3.5" />
                Mensajes de voz
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'settings'}
                onClick={() => setActiveTab('settings')}
                className={`inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap ${
                  activeTab === 'settings'
                    ? 'bg-white text-[#23191c] shadow-sm'
                    : 'text-[#5b484e] hover:text-[#23191c]'
                }`}
              >
                <Settings className="w-3.5 h-3.5" />
                Configuración
              </button>
            </div>
          </div>

          <div className="grid grid-cols-4 gap-6 sm:gap-8 text-left">
            <div>
              <p className="text-xs text-[#7a646b]">Total</p>
              <p className="font-mono-timer text-2xl font-medium text-[#23191c]">
                {counts.total}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#7a646b]">Sin escuchar</p>
              <p className="font-mono-timer text-2xl font-medium text-[#a91e30]">
                {counts.unread}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#7a646b]">Escuchados</p>
              <p className="font-mono-timer text-2xl font-medium text-[#23191c]">
                {counts.listened}
              </p>
            </div>
            <div>
              <p className="text-xs text-[#7a646b]">Destacados</p>
              <p className="font-mono-timer text-2xl font-medium text-[#23191c]">
                {counts.starred}
              </p>
            </div>
          </div>
        </div>

        {activeTab === 'messages' ? (
          <section className="space-y-6">
            {/* Filters */}
            <div className="flex flex-col lg:flex-row gap-3 lg:items-center justify-between">
              <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-[#f3e1e5] w-fit">
                {(
                  [
                    ['all', 'Todos'],
                    ['unread', 'Sin escuchar'],
                    ['listened', 'Escuchados'],
                    ['starred', 'Destacados'],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => setStatusFilter(value)}
                    className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                      statusFilter === value
                        ? 'bg-white text-[#23191c] shadow-sm'
                        : 'text-[#5b484e] hover:text-[#23191c]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex flex-col sm:flex-row gap-2.5 sm:items-center">
                <select
                  value={topicFilter}
                  onChange={(e) => setTopicFilter(e.target.value)}
                  aria-label="Filtrar por tema"
                  className="rounded-lg bg-white border border-[#e0c4ca] px-3 py-2 text-xs font-medium text-[#23191c] focus:border-[#a91e30] focus:outline-none"
                >
                  <option value="all">Todos los temas</option>
                  {HOTLINE_TOPICS.map((topic) => (
                    <option key={topic} value={topic}>
                      {topic}
                    </option>
                  ))}
                </select>

                <div className="relative">
                  <Search className="w-4 h-4 text-[#8c737b] absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Buscar nombre, nota o contacto…"
                    className="w-full sm:w-64 rounded-lg bg-white border border-[#e0c4ca] pl-9 pr-3 py-2 text-xs text-[#23191c] placeholder:text-[#9c848b] focus:border-[#a91e30] focus:outline-none"
                  />
                </div>
              </div>
            </div>

            {listError && (
              <p
                role="alert"
                className="text-sm text-[#8d1827] bg-[#fbe8ec] border border-[#e9b8c2] rounded-xl px-4 py-3"
              >
                {listError}
              </p>
            )}

            {/* Message list */}
            {loadingMessages && messages.length === 0 ? (
              <div className="py-16 text-center text-sm text-[#6c575d]">
                Cargando mensajes de voz…
              </div>
            ) : filteredMessages.length === 0 ? (
              <div className="rounded-2xl bg-white border border-[#e4cdd2] py-16 px-6 text-center space-y-2">
                <p className="font-display text-xl text-[#23191c]">
                  {messages.length === 0
                    ? 'Aún no hay mensajes de voz'
                    : 'No hay mensajes que coincidan con este filtro'}
                </p>
                <p className="text-sm text-[#6c575d]">
                  {messages.length === 0
                    ? 'Cuando alguien grabe y envíe un audio desde la línea, aparecerá aquí listo para escuchar.'
                    : 'Prueba cambiando el filtro o limpiando la búsqueda.'}
                </p>
              </div>
            ) : (
              <div className="rounded-2xl bg-white border border-[#e4cdd2] divide-y divide-[#edd5da]">
                {filteredMessages.map((msg) => {
                  const replyDigits = sanitizePhoneDigits(msg.contact);
                  const replyUrl =
                    replyDigits.length >= 7
                      ? buildWhatsAppUrl(
                          replyDigits,
                          `Hola ${msg.callerName === 'Anónima' ? '' : msg.callerName}, escuchamos tu mensaje de voz en Menopause Hotline sobre "${msg.topic}". `
                        )
                      : null;

                  return (
                    <article key={msg.id} className="p-5 sm:p-6 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                        <div className="space-y-1 min-w-0">
                          <div className="flex items-center gap-2.5 flex-wrap">
                            <h3 className="text-base font-semibold text-[#23191c]">
                              {msg.callerName}
                            </h3>
                            {!msg.listened && (
                              <span className="text-xs font-semibold text-[#a91e30]">
                                Nuevo
                              </span>
                            )}
                            {msg.starred && (
                              <span className="text-xs font-semibold text-[#8c640c]">
                                Destacado
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#6c575d]">
                            {msg.callerEmail && (
                              <>
                                <a
                                  href={`mailto:${encodeURIComponent(msg.callerEmail)}`}
                                  className="text-[#a91e30] hover:underline font-medium"
                                >
                                  {msg.callerEmail}
                                </a>
                                <span aria-hidden="true">·</span>
                              </>
                            )}
                            <span>{msg.topic}</span>
                            <span aria-hidden="true">·</span>
                            <span>{formatDateTime(msg.createdAt)}</span>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono-timer">
                              {formatDuration(msg.durationSec)}
                            </span>
                            {msg.contact && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-[#23191c]">{msg.contact}</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateFlag(msg.id, { listened: !msg.listened })
                            }
                            title={
                              msg.listened ? 'Marcar como sin escuchar' : 'Marcar como escuchado'
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-[#5b484e] hover:text-[#23191c] hover:bg-[#fbe8ec] transition-colors whitespace-nowrap"
                          >
                            {msg.listened ? (
                              <>
                                <CheckCheck className="w-3.5 h-3.5 text-[#146a44]" />
                                Escuchado
                              </>
                            ) : (
                              <>
                                <Check className="w-3.5 h-3.5" />
                                Marcar escuchado
                              </>
                            )}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              handleUpdateFlag(msg.id, { starred: !msg.starred })
                            }
                            aria-label={
                              msg.starred ? 'Quitar destacado' : 'Destacar mensaje'
                            }
                            className={`p-1.5 rounded-lg transition-colors ${
                              msg.starred
                                ? 'text-[#b57f08] bg-[#fcf1c9]'
                                : 'text-[#7a646b] hover:text-[#23191c] hover:bg-[#fbe8ec]'
                            }`}
                          >
                            <Star
                              className={`w-4 h-4 ${msg.starred ? 'fill-current' : ''}`}
                            />
                          </button>

                          {replyUrl && (
                            <a
                              href={replyUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#146a44] hover:bg-[#0f5637] text-white text-xs font-medium transition-colors whitespace-nowrap"
                            >
                              <WhatsAppIcon className="w-3.5 h-3.5" />
                              Responder
                            </a>
                          )}

                          {confirmDeleteId === msg.id ? (
                            <div className="inline-flex items-center gap-1 pl-1">
                              <button
                                type="button"
                                onClick={() => handleDelete(msg.id)}
                                className="px-2.5 py-1.5 rounded-lg bg-[#a91e30] hover:bg-[#8d1827] text-white text-xs font-semibold whitespace-nowrap"
                              >
                                Confirmar
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1.5 rounded-lg text-xs text-[#5b484e] hover:bg-[#fbe8ec] whitespace-nowrap"
                              >
                                Cancelar
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(msg.id)}
                              aria-label="Eliminar mensaje"
                              className="p-1.5 rounded-lg text-[#7a646b] hover:text-[#a91e30] hover:bg-[#fbe8ec] transition-colors"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>

                      {msg.note && (
                        <p className="text-sm text-[#3b2b30] leading-relaxed max-w-3xl">
                          {msg.note}
                        </p>
                      )}

                      <SecureAudioPlayer
                        messageId={msg.id}
                        token={token}
                        knownDuration={msg.durationSec}
                        fileNameHint={`menopause-hotline-${msg.callerName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'audio'}-${msg.id.slice(0, 6)}.${getExtensionFromMime(msg.mimeType)}`}
                        onFirstPlay={() => {
                          if (!msg.listened) {
                            handleUpdateFlag(msg.id, { listened: true });
                          }
                        }}
                      />
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        ) : (
          <section className="max-w-2xl">
            <form
              onSubmit={handleSaveSettings}
              className="rounded-2xl bg-white border border-[#e4cdd2] p-6 sm:p-8 space-y-6"
            >
              <div className="space-y-1">
                <h2 className="font-display text-2xl font-semibold text-[#23191c]">
                  Botón directo a WhatsApp Business
                </h2>
                <p className="text-sm text-[#5b484e] leading-relaxed">
                  Configura el número oficial al que irán las personas al pulsar el botón de
                  WhatsApp Business en la página principal.
                </p>
              </div>

              <div className="space-y-4">
                <div>
                  <label
                    htmlFor="wa-number"
                    className="block text-xs font-medium text-[#5b484e] mb-1.5"
                  >
                    Número de WhatsApp Business (con código de país)
                  </label>
                  <input
                    id="wa-number"
                    type="text"
                    value={waNumberInput}
                    onChange={(e) => setWaNumberInput(e.target.value)}
                    placeholder="Ej. 13055550199"
                    className="w-full rounded-lg bg-[#fdf5f6] border border-[#dec2c8] px-3.5 py-2.5 text-sm font-mono-timer text-[#23191c] focus:border-[#a91e30] focus:outline-none"
                  />
                  <p className="text-xs text-[#7a646b] mt-1">
                    Solo dígitos con código de país (sin +, espacios ni guiones).
                  </p>
                </div>

                <div>
                  <label
                    htmlFor="wa-message"
                    className="block text-xs font-medium text-[#5b484e] mb-1.5"
                  >
                    Mensaje inicial sugerido
                  </label>
                  <textarea
                    id="wa-message"
                    rows={3}
                    maxLength={300}
                    value={waMessageInput}
                    onChange={(e) => setWaMessageInput(e.target.value)}
                    className="w-full rounded-lg bg-[#fdf5f6] border border-[#dec2c8] px-3.5 py-2.5 text-sm text-[#23191c] focus:border-[#a91e30] focus:outline-none resize-none"
                  />
                </div>
              </div>

              {previewWaUrl && (
                <div className="rounded-lg bg-[#e8f5ee] border border-[#c3e2d1] px-4 py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <p className="text-xs font-semibold text-[#0f5637]">
                      Enlace directo listo
                    </p>
                    <p className="text-xs text-[#255e43] truncate">{previewWaUrl}</p>
                  </div>
                  <a
                    href={previewWaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#146a44] hover:bg-[#0f5637] text-white text-xs font-semibold whitespace-nowrap shrink-0"
                  >
                    <WhatsAppIcon className="w-3.5 h-3.5" />
                    Probar
                  </a>
                </div>
              )}

              {settingsNotice && (
                <p
                  role="status"
                  className={`text-xs font-medium rounded-lg px-3.5 py-2.5 border ${
                    settingsNotice.type === 'success'
                      ? 'bg-[#e8f5ee] border-[#c3e2d1] text-[#0f5637]'
                      : 'bg-[#fbe8ec] border-[#e9b8c2] text-[#8d1827]'
                  }`}
                >
                  {settingsNotice.text}
                </p>
              )}

              <button
                type="submit"
                disabled={settingsSaving}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#a91e30] hover:bg-[#8d1827] disabled:bg-[#cfa4ac] text-white text-sm font-semibold px-6 py-2.5 transition-colors"
              >
                {settingsSaving ? 'Guardando…' : 'Guardar configuración'}
              </button>
            </form>

            {/* Change Admin Passcode */}
            <form
              onSubmit={handleChangePasscode}
              className="mt-6 rounded-2xl bg-white border border-[#e4cdd2] p-6 sm:p-8 space-y-5"
            >
              <div className="space-y-1">
                <h2 className="font-display text-2xl font-semibold text-[#23191c]">
                  Cambiar clave del panel
                </h2>
                <p className="text-sm text-[#5b484e] leading-relaxed">
                  {adminSource === 'env'
                    ? 'Tu clave está controlada por la variable secreta ADMIN_PASSCODE. Para cambiarla, edítala en Settings → Secrets.'
                    : 'Actualiza tu clave de acceso. Al guardarla, se cerrarán otras sesiones abiertas.'}
                </p>
              </div>

              {adminSource !== 'env' && (
                <>
                  <div className="space-y-4">
                    <div>
                      <label
                        htmlFor="curr-passcode"
                        className="block text-xs font-medium text-[#5b484e] mb-1.5"
                      >
                        Clave actual
                      </label>
                      <div className="relative">
                        <input
                          id="curr-passcode"
                          type={showChangePass ? 'text' : 'password'}
                          value={currentPasscode}
                          onChange={(e) => setCurrentPasscode(e.target.value)}
                          autoComplete="current-password"
                          className="w-full rounded-lg bg-[#fdf5f6] border border-[#dec2c8] pl-3.5 pr-10 py-2.5 text-sm text-[#23191c] focus:border-[#a91e30] focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={() => setShowChangePass((v) => !v)}
                          aria-label={showChangePass ? 'Ocultar claves' : 'Mostrar claves'}
                          className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#7a646b] hover:text-[#23191c] p-1"
                        >
                          {showChangePass ? (
                            <EyeOff className="w-4 h-4" />
                          ) : (
                            <Eye className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div>
                        <label
                          htmlFor="new-passcode"
                          className="block text-xs font-medium text-[#5b484e] mb-1.5"
                        >
                          Nueva clave
                        </label>
                        <input
                          id="new-passcode"
                          type={showChangePass ? 'text' : 'password'}
                          value={newPasscode}
                          onChange={(e) => setNewPasscode(e.target.value)}
                          autoComplete="new-password"
                          className="w-full rounded-lg bg-[#fdf5f6] border border-[#dec2c8] px-3.5 py-2.5 text-sm text-[#23191c] focus:border-[#a91e30] focus:outline-none"
                        />
                      </div>

                      <div>
                        <label
                          htmlFor="confirm-new-passcode"
                          className="block text-xs font-medium text-[#5b484e] mb-1.5"
                        >
                          Confirmar nueva clave
                        </label>
                        <input
                          id="confirm-new-passcode"
                          type={showChangePass ? 'text' : 'password'}
                          value={confirmNewPasscode}
                          onChange={(e) => setConfirmNewPasscode(e.target.value)}
                          autoComplete="new-password"
                          className="w-full rounded-lg bg-[#fdf5f6] border border-[#dec2c8] px-3.5 py-2.5 text-sm text-[#23191c] focus:border-[#a91e30] focus:outline-none"
                        />
                      </div>
                    </div>
                  </div>

                  {passNotice && (
                    <p
                      role="status"
                      className={`text-xs font-medium rounded-lg px-3.5 py-2.5 border ${
                        passNotice.type === 'success'
                          ? 'bg-[#e8f5ee] border-[#c3e2d1] text-[#0f5637]'
                          : 'bg-[#fbe8ec] border-[#e9b8c2] text-[#8d1827]'
                      }`}
                    >
                      {passNotice.text}
                    </p>
                  )}

                  <button
                    type="submit"
                    disabled={passChanging}
                    className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#a91e30] hover:bg-[#8d1827] disabled:bg-[#cfa4ac] text-white text-sm font-semibold px-6 py-2.5 transition-colors"
                  >
                    {passChanging ? 'Actualizando…' : 'Actualizar clave'}
                  </button>
                </>
              )}
            </form>
          </section>
        )}
      </main>
    </div>
  );
}
