import { useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import { AdminPanel } from './components/AdminPanel';
import { VoiceRecorderCard } from './components/VoiceRecorderCard';
import type { PublicSettings } from './types';

const STUDIO_BG_URL = '/assets/aistudio/menopausehotlinelauratermini_33712bcc.png';

const DEFAULT_SETTINGS: PublicSettings = {
  whatsappNumber: '',
  whatsappMessage: 'Hola, vengo de Menopause Hotline.',
  maxDurationSec: 180,
};

export default function App() {
  const [settings, setSettings] = useState<PublicSettings>(DEFAULT_SETTINGS);
  const [adminOpen, setAdminOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/settings')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: PublicSettings | null) => {
        if (!cancelled && data) {
          setSettings({
            whatsappNumber: data.whatsappNumber || '',
            whatsappMessage: data.whatsappMessage || DEFAULT_SETTINGS.whatsappMessage,
            maxDurationSec: data.maxDurationSec || 180,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="relative min-h-dvh w-full overflow-hidden bg-[#2a1b20]">
      {/* Full-bleed studio photo background */}
      <img
        src={STUDIO_BG_URL}
        alt=""
        aria-hidden="true"
        className="fixed inset-0 w-full h-full object-cover object-[62%_20%]"
      />
      <div
        aria-hidden="true"
        className="fixed inset-0 bg-gradient-to-r from-[#23161b]/72 via-[#23161b]/40 to-[#23161b]/18"
      />

      {/* Discreet top-right Admin trigger */}
      <div className="fixed top-4 right-4 sm:top-6 sm:right-6 z-20">
        <button
          type="button"
          onClick={() => setAdminOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#fdf5f6]/90 hover:bg-white text-[#23191c] text-xs font-semibold px-3.5 py-2 shadow-md backdrop-blur-sm transition-colors whitespace-nowrap"
        >
          <Lock className="w-3.5 h-3.5 text-[#a91e30]" />
          Admin
        </button>
      </div>

      {/* Single clean focal screen */}
      <main className="relative z-10 min-h-dvh max-w-6xl mx-auto px-5 sm:px-10 py-16 flex items-center justify-center lg:justify-start">
        <div className="w-full max-w-md space-y-5">
          <p className="font-display text-xl sm:text-2xl leading-snug text-[#fdf5f6] text-center lg:text-left text-balance drop-shadow-[0_2px_10px_rgba(24,14,18,0.65)]">
            Desahógate sin pena: deja tu mensaje con lo que quieras compartir, aquí te escuchamos.
          </p>
          <VoiceRecorderCard
            settings={settings}
            onOpenAdmin={() => setAdminOpen(true)}
          />
        </div>
      </main>

      {adminOpen && (
        <AdminPanel
          onClose={() => setAdminOpen(false)}
          onSettingsUpdated={(next) => setSettings(next)}
          maxDurationSec={settings.maxDurationSec}
        />
      )}
    </div>
  );
}
