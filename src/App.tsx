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
            maxAudioBytes: data.maxAudioBytes,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="relative min-h-dvh w-full overflow-x-hidden bg-[#241219]">
      {/* Full-bleed studio photo background with lighter scrim so the photo shines through */}
      <img
        src={STUDIO_BG_URL}
        alt=""
        aria-hidden="true"
        className="fixed inset-0 w-full h-full object-cover object-[64%_18%] sm:object-[62%_16%]"
      />
      <div
        aria-hidden="true"
        className="fixed inset-0 bg-gradient-to-r from-[#210f16]/42 via-[#241118]/18 to-[#1c0c12]/8"
      />
      <div
        aria-hidden="true"
        className="fixed inset-0 bg-gradient-to-t from-[#1c0c12]/42 via-transparent to-[#1c0c12]/22"
      />

      {/* Discreet translucent Admin trigger */}
      <div className="fixed top-3 right-3 sm:top-6 sm:right-6 z-20">
        <button
          type="button"
          onClick={() => setAdminOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-full bg-[#2b141d]/55 hover:bg-[#2b141d]/80 text-[#fff6f8] border border-[#ffd0df]/35 text-xs font-semibold px-3.5 py-2 backdrop-blur-md shadow-lg transition-colors whitespace-nowrap"
        >
          <Lock className="w-3.5 h-3.5 text-[#f6d976]" />
          Admin
        </button>
      </div>

      {/* Single striking Hotline screen */}
      <main className="relative z-10 min-h-dvh max-w-6xl mx-auto px-4 sm:px-10 pt-14 pb-8 sm:py-14 flex items-center justify-center lg:justify-between gap-10">
        <div className="w-full max-w-md space-y-4 sm:space-y-6">
          {/* Editorial hotline headline echoing the studio poster and neon sign */}
          <div className="space-y-1.5 sm:space-y-2 text-center lg:text-left">
            <h1 className="font-display text-[clamp(2rem,4vw,3.25rem)] leading-[1.05] font-semibold text-white tracking-tight drop-shadow-[0_3px_14px_rgba(18,6,11,0.85)]">
              Menopause Hotline
            </h1>
            <p className="font-display italic text-[clamp(1.3rem,2.6vw,2.1rem)] leading-[1.12] font-semibold text-[#ffe4ef] neon-sign-glow text-balance">
              No es personal, es hormonal
            </p>
            <p className="text-[13px] sm:text-base text-[#fff2f6] leading-relaxed text-balance drop-shadow-[0_2px_10px_rgba(18,6,11,0.75)] pt-0.5">
              Desahógate sin pena: deja tu mensaje con lo que quieras compartir, aquí te escuchamos.
            </p>
          </div>

          <VoiceRecorderCard
            settings={settings}
            onOpenAdmin={() => setAdminOpen(true)}
          />
        </div>

        {/* Quiet editorial stamp at bottom-right letting the studio portrait breathe */}
        <div className="hidden lg:flex self-end pb-4 text-right">
          <p className="text-xs font-medium tracking-wide text-[#ffe8f0]/90 drop-shadow-[0_2px_8px_rgba(15,5,9,0.85)]">
            Café · Hormonas · Humor · Vida real
          </p>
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
