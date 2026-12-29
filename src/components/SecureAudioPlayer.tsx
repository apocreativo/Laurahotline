import { useEffect, useRef, useState } from 'react';
import { Download, Pause, Play } from 'lucide-react';
import { formatDuration } from '../types';

interface SecureAudioPlayerProps {
  messageId: string;
  token: string;
  knownDuration: number;
  fileNameHint: string;
  onFirstPlay?: () => void;
}

const SPEED_OPTIONS = [1, 1.25, 1.5, 2] as const;

export function SecureAudioPlayer({
  messageId,
  token,
  knownDuration,
  fileNameHint,
  onFirstPlay,
}: SecureAudioPlayerProps) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(knownDuration || 0);
  const [speedIndex, setSpeedIndex] = useState(0);
  const [markedPlayed, setMarkedPlayed] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const blobUrlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      if (blobUrlRef.current) {
        URL.revokeObjectURL(blobUrlRef.current);
        blobUrlRef.current = null;
      }
    };
  }, []);

  const ensureAudioLoaded = async (): Promise<string | null> => {
    if (blobUrlRef.current) return blobUrlRef.current;

    setLoading(true);
    setLoadError(null);
    try {
      const response = await fetch(`/api/admin/audio/${encodeURIComponent(messageId)}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        setLoadError('No se pudo cargar este audio.');
        return null;
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      blobUrlRef.current = url;
      setBlobUrl(url);
      return url;
    } catch {
      setLoadError('Error de conexión al cargar el audio.');
      return null;
    } finally {
      setLoading(false);
    }
  };

  const handleTogglePlay = async () => {
    if (!blobUrlRef.current) {
      const loaded = await ensureAudioLoaded();
      if (!loaded) return;
      // Wait a tick for <audio src={blobUrl}> to bind
      window.setTimeout(() => {
        const el = audioRef.current;
        if (!el) return;
        el.playbackRate = SPEED_OPTIONS[speedIndex];
        el.play().catch(() => {
          setLoadError('El navegador no pudo reproducir este formato.');
        });
      }, 40);
      return;
    }

    const el = audioRef.current;
    if (!el) return;
    if (el.paused) {
      el.playbackRate = SPEED_OPTIONS[speedIndex];
      el.play().catch(() => {
        setLoadError('No se pudo reproducir el audio.');
      });
    } else {
      el.pause();
    }
  };

  const handleSeek = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = Number(e.target.value);
    setCurrentTime(val);
    if (audioRef.current) {
      audioRef.current.currentTime = val;
    }
  };

  const handleCycleSpeed = () => {
    const nextIdx = (speedIndex + 1) % SPEED_OPTIONS.length;
    setSpeedIndex(nextIdx);
    if (audioRef.current) {
      audioRef.current.playbackRate = SPEED_OPTIONS[nextIdx];
    }
  };

  const handleDownload = async () => {
    const url = await ensureAudioLoaded();
    if (!url) return;
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileNameHint;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  };

  const effectiveDuration = Math.max(duration, currentTime, 0);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-3 rounded-xl bg-[#fdf2f4] border border-[#edd5da] px-3 py-2.5">
        <button
          type="button"
          onClick={handleTogglePlay}
          disabled={loading}
          aria-label={playing ? 'Pausar audio' : 'Reproducir audio'}
          className="w-10 h-10 shrink-0 rounded-full bg-[#a91e30] hover:bg-[#8d1827] disabled:bg-[#cfa4ac] text-white flex items-center justify-center transition-colors"
        >
          {loading ? (
            <span className="w-4 h-4 rounded-full border-2 border-white border-t-transparent animate-spin" />
          ) : playing ? (
            <Pause className="w-4 h-4" />
          ) : (
            <Play className="w-4 h-4 ml-0.5" />
          )}
        </button>

        <div className="flex-1 min-w-0 flex items-center gap-2.5">
          <span className="font-mono-timer text-xs text-[#5b484e] w-10 text-right shrink-0">
            {formatDuration(currentTime)}
          </span>
          <input
            type="range"
            min={0}
            max={effectiveDuration > 0 ? effectiveDuration : 1}
            step={0.1}
            value={Math.min(currentTime, effectiveDuration > 0 ? effectiveDuration : 1)}
            onChange={handleSeek}
            disabled={!blobUrl}
            aria-label="Posición del audio"
            className="hotline-range flex-1 min-w-[80px] disabled:opacity-50"
          />
          <span className="font-mono-timer text-xs text-[#7a646b] w-10 shrink-0">
            {formatDuration(effectiveDuration)}
          </span>
        </div>

        <button
          type="button"
          onClick={handleCycleSpeed}
          title="Velocidad de reproducción"
          className="font-mono-timer text-xs font-medium text-[#5b484e] hover:text-[#a91e30] px-2 py-1 rounded-md hover:bg-white transition-colors shrink-0 whitespace-nowrap"
        >
          {SPEED_OPTIONS[speedIndex]}x
        </button>

        <button
          type="button"
          onClick={handleDownload}
          disabled={loading}
          title="Descargar audio"
          aria-label="Descargar audio"
          className="p-2 rounded-md text-[#5b484e] hover:text-[#a91e30] hover:bg-white transition-colors shrink-0"
        >
          <Download className="w-4 h-4" />
        </button>

        {blobUrl && (
          <audio
            ref={audioRef}
            src={blobUrl}
            preload="metadata"
            onLoadedMetadata={(e) => {
              const dur = e.currentTarget.duration;
              if (Number.isFinite(dur) && dur > 0) {
                setDuration(dur);
              }
            }}
            onTimeUpdate={(e) => {
              setCurrentTime(e.currentTarget.currentTime);
            }}
            onPlay={() => {
              setPlaying(true);
              if (!markedPlayed) {
                setMarkedPlayed(true);
                onFirstPlay?.();
              }
            }}
            onPause={() => setPlaying(false)}
            onEnded={() => {
              setPlaying(false);
              setCurrentTime(0);
            }}
            className="hidden"
          />
        )}
      </div>

      {loadError && (
        <p className="text-xs text-[#8d1827]" role="alert">
          {loadError}
        </p>
      )}
    </div>
  );
}
