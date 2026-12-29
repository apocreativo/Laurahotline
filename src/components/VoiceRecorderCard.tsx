import { useEffect, useRef, useState } from 'react';
import { Check, Mic, Pause, Play, RotateCcw, Send, Square } from 'lucide-react';
import { buildWhatsAppUrl, formatDuration, type PublicSettings } from '../types';
import { WhatsAppIcon } from './WhatsAppIcon';

type RecorderStage = 'idle' | 'recording' | 'preview' | 'uploading' | 'sent';

interface VoiceRecorderCardProps {
  settings: PublicSettings;
  onOpenAdmin: () => void;
}

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg',
];

function getSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate));
}

export function VoiceRecorderCard({ settings, onOpenAdmin }: VoiceRecorderCardProps) {
  const [stage, setStage] = useState<RecorderStage>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);
  const [callerName, setCallerName] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [whatsappNotice, setWhatsappNotice] = useState(false);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startTimeRef = useRef<number>(0);

  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const maxSec = settings.maxDurationSec || 180;

  const stopTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const stopWaveform = () => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioContextRef.current) {
      audioContextRef.current.close().catch(() => {});
      audioContextRef.current = null;
    }
    analyserRef.current = null;
  };

  const releaseStream = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
  };

  const clearPreviewUrl = () => {
    if (audioUrl) {
      URL.revokeObjectURL(audioUrl);
      setAudioUrl(null);
    }
  };

  useEffect(() => {
    return () => {
      stopTimer();
      stopWaveform();
      releaseStream();
      if (audioUrl) {
        URL.revokeObjectURL(audioUrl);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drawWaveform = () => {
    const canvas = canvasRef.current;
    const analyser = analyserRef.current;
    if (!canvas || !analyser) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const render = () => {
      rafRef.current = window.requestAnimationFrame(render);
      analyser.getByteFrequencyData(dataArray);

      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const barCount = 28;
      const gap = 5;
      const barWidth = Math.max(3, (width - gap * (barCount - 1)) / barCount);
      const step = Math.max(1, Math.floor(bufferLength / barCount));

      for (let i = 0; i < barCount; i++) {
        const value = dataArray[i * step] ?? 0;
        const normalized = Math.max(0.1, value / 255);
        const barHeight = normalized * (height - 8);
        const x = i * (barWidth + gap);
        const y = (height - barHeight) / 2;

        ctx.fillStyle = i % 3 === 0 ? '#a91e30' : '#df6c89';
        ctx.beginPath();
        ctx.roundRect(x, y, barWidth, barHeight, 4);
        ctx.fill();
      }
    };

    render();
  };

  const startRecording = async () => {
    setErrorMsg(null);
    setWhatsappNotice(false);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      fileInputRef.current?.click();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];

      const mimeType = getSupportedMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        stopTimer();
        stopWaveform();
        releaseStream();

        const finalType = recorder.mimeType || mimeType || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: finalType });
        const finalSec = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));

        if (blob.size < 128) {
          setErrorMsg('Audio muy corto. Intenta de nuevo.');
          setStage('idle');
          setElapsedSec(0);
          return;
        }

        clearPreviewUrl();
        const url = URL.createObjectURL(blob);
        setAudioBlob(blob);
        setAudioUrl(url);
        setAudioDuration(Math.min(finalSec, maxSec));
        setStage('preview');
      };

      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        const audioCtx = new AudioCtx();
        const source = audioCtx.createMediaStreamSource(stream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.78;
        source.connect(analyser);
        audioContextRef.current = audioCtx;
        analyserRef.current = analyser;
      }

      startTimeRef.current = Date.now();
      setElapsedSec(0);
      setStage('recording');
      recorder.start(200);

      window.setTimeout(() => drawWaveform(), 30);

      timerRef.current = window.setInterval(() => {
        const sec = Math.floor((Date.now() - startTimeRef.current) / 1000);
        setElapsedSec(sec);
        if (sec >= maxSec && mediaRecorderRef.current?.state === 'recording') {
          mediaRecorderRef.current.stop();
        }
      }, 200);
    } catch {
      releaseStream();
      stopWaveform();
      setErrorMsg('Sin acceso al micrófono. Revisa el permiso o sube un audio.');
    }
  };

  const stopRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
  };

  const resetRecording = () => {
    stopTimer();
    stopWaveform();
    releaseStream();
    if (previewAudioRef.current) {
      previewAudioRef.current.pause();
    }
    setIsPlayingPreview(false);
    clearPreviewUrl();
    setAudioBlob(null);
    setAudioDuration(0);
    setElapsedSec(0);
    setErrorMsg(null);
    setStage('idle');
  };

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg(null);
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    if (!file.type.startsWith('audio/')) {
      setErrorMsg('Elige un archivo de audio válido.');
      return;
    }

    if (file.size > 12 * 1024 * 1024) {
      setErrorMsg('El audio supera 12 MB.');
      return;
    }

    clearPreviewUrl();
    setAudioBlob(file);
    setAudioUrl(URL.createObjectURL(file));
    setAudioDuration(0);
    setStage('preview');
  };

  const togglePreviewPlay = () => {
    const el = previewAudioRef.current;
    if (!el) return;
    if (el.paused) {
      el.play().catch(() => {});
      setIsPlayingPreview(true);
    } else {
      el.pause();
      setIsPlayingPreview(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!audioBlob) return;

    setErrorMsg(null);
    setStage('uploading');

    const mimeBase = (audioBlob.type || 'audio/webm').split(';')[0].trim();
    const extMap: Record<string, string> = {
      'audio/webm': 'webm',
      'audio/mp4': 'm4a',
      'audio/x-m4a': 'm4a',
      'audio/ogg': 'ogg',
      'audio/mpeg': 'mp3',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
      'audio/aac': 'aac',
    };
    const ext = extMap[mimeBase] ?? 'webm';

    const formData = new FormData();
    formData.append('audio', audioBlob, `mensaje.${ext}`);
    formData.append('callerName', callerName.trim() || 'Anónima');
    formData.append('topic', 'Desahogo');
    formData.append('durationSec', String(Math.round(audioDuration || elapsedSec)));

    try {
      const response = await fetch('/api/messages', {
        method: 'POST',
        body: formData,
      });

      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) {
        setErrorMsg(payload.error || 'No se pudo enviar. Intenta de nuevo.');
        setStage('preview');
        return;
      }

      setCallerName('');
      setStage('sent');
    } catch {
      setErrorMsg('Error de conexión.');
      setStage('preview');
    }
  };

  const whatsappUrl = buildWhatsAppUrl(
    settings.whatsappNumber,
    settings.whatsappMessage || 'Hola, vengo de Menopause Hotline.'
  );

  return (
    <div className="w-full max-w-md rounded-3xl bg-[#fdf5f6]/92 backdrop-blur-lg border border-white/60 shadow-[0_24px_64px_-20px_rgba(24,14,18,0.6)] p-7 sm:p-8 text-[#23191c]">
      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        onChange={handleFileUpload}
        className="hidden"
      />

      <div className="text-center space-y-1.5 mb-7">
        <h1 className="font-display text-3xl sm:text-[2.15rem] leading-tight font-semibold text-[#23191c]">
          Menopause Hotline
        </h1>
        <p className="text-sm text-[#5b484e]">Deja tu mensaje de voz</p>
      </div>

      {stage === 'idle' && (
        <div className="flex flex-col items-center gap-4 py-2">
          <button
            type="button"
            onClick={startRecording}
            aria-label="Grabar mensaje de voz"
            className="w-24 h-24 rounded-full bg-[#a91e30] hover:bg-[#8d1827] text-white flex items-center justify-center shadow-[0_14px_30px_-10px_rgba(169,30,48,0.65)] transition-transform hover:scale-105 active:scale-95"
          >
            <Mic className="w-10 h-10" />
          </button>
          <span className="text-sm font-semibold text-[#23191c]">Toca para grabar</span>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="text-xs text-[#6c575d] hover:text-[#a91e30] underline underline-offset-2"
          >
            o subir audio
          </button>
        </div>
      )}

      {stage === 'recording' && (
        <div className="flex flex-col items-center gap-4 py-2">
          <span className="font-mono-timer text-2xl font-medium text-[#a91e30]">
            {formatDuration(elapsedSec)}
          </span>
          <canvas
            ref={canvasRef}
            width={340}
            height={48}
            className="w-full h-12 rounded-xl bg-white/80"
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={stopRecording}
            className="inline-flex items-center gap-2 rounded-full bg-[#a91e30] hover:bg-[#8d1827] text-white text-sm font-semibold px-7 py-3 transition-colors shadow-sm"
          >
            <Square className="w-4 h-4 fill-current" />
            Detener
          </button>
        </div>
      )}

      {(stage === 'preview' || stage === 'uploading') && audioUrl && (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="flex items-center gap-3 rounded-xl bg-white border border-[#ead3d8] px-3.5 py-2.5">
            <button
              type="button"
              onClick={togglePreviewPlay}
              aria-label={isPlayingPreview ? 'Pausar' : 'Escuchar'}
              className="w-10 h-10 shrink-0 rounded-full bg-[#a91e30] hover:bg-[#8d1827] text-white flex items-center justify-center transition-colors"
            >
              {isPlayingPreview ? (
                <Pause className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4 ml-0.5" />
              )}
            </button>
            <div className="flex-1 min-w-0">
              <audio
                ref={previewAudioRef}
                src={audioUrl}
                preload="metadata"
                onLoadedMetadata={(e) => {
                  const dur = e.currentTarget.duration;
                  if (Number.isFinite(dur) && dur > 0) setAudioDuration(dur);
                }}
                onEnded={() => setIsPlayingPreview(false)}
                onPause={() => setIsPlayingPreview(false)}
                onPlay={() => setIsPlayingPreview(true)}
                className="hidden"
              />
              <span className="font-mono-timer text-sm text-[#23191c]">
                {formatDuration(audioDuration || elapsedSec)}
              </span>
            </div>
            <button
              type="button"
              onClick={resetRecording}
              disabled={stage === 'uploading'}
              aria-label="Grabar de nuevo"
              className="p-2 text-[#6c575d] hover:text-[#a91e30] disabled:opacity-40"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>

          <input
            type="text"
            maxLength={60}
            value={callerName}
            onChange={(e) => setCallerName(e.target.value)}
            placeholder="Tu nombre (opcional)"
            aria-label="Tu nombre (opcional)"
            className="w-full rounded-xl bg-white border border-[#e2c6cc] px-4 py-2.5 text-sm text-[#23191c] placeholder:text-[#9c848b] focus:border-[#a91e30] focus:outline-none"
          />

          <button
            type="submit"
            disabled={stage === 'uploading'}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#a91e30] hover:bg-[#8d1827] disabled:bg-[#cfa4ac] text-white text-sm font-semibold py-3.5 px-5 transition-colors shadow-sm"
          >
            <Send className="w-4 h-4" />
            {stage === 'uploading' ? 'Enviando…' : 'Enviar audio'}
          </button>
        </form>
      )}

      {stage === 'sent' && (
        <div className="text-center py-3 space-y-4">
          <div className="mx-auto w-14 h-14 rounded-full bg-[#e8f5ee] text-[#146a44] flex items-center justify-center">
            <Check className="w-7 h-7" />
          </div>
          <p className="font-display text-xl font-semibold text-[#23191c]">
            ¡Listo! Mensaje enviado
          </p>
          <button
            type="button"
            onClick={resetRecording}
            className="text-xs font-semibold text-[#a91e30] hover:underline"
          >
            Grabar otro
          </button>
        </div>
      )}

      {errorMsg && (
        <p role="alert" className="mt-4 text-center text-xs font-medium text-[#8d1827]">
          {errorMsg}
        </p>
      )}

      {/* Single direct WhatsApp Business action */}
      <div className="mt-7 pt-5 border-t border-[#ead3d8] space-y-2">
        {whatsappUrl ? (
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#146a44] hover:bg-[#0f5637] text-white text-sm font-semibold py-3.5 px-5 transition-colors shadow-sm"
          >
            <WhatsAppIcon className="w-5 h-5" />
            WhatsApp Business
          </a>
        ) : (
          <button
            type="button"
            onClick={() => setWhatsappNotice(true)}
            className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#146a44] hover:bg-[#0f5637] text-white text-sm font-semibold py-3.5 px-5 transition-colors shadow-sm"
          >
            <WhatsAppIcon className="w-5 h-5" />
            WhatsApp Business
          </button>
        )}
        {whatsappNotice && !whatsappUrl && (
          <p className="text-center text-xs text-[#6c575d]">
            Configura tu número en{' '}
            <button
              type="button"
              onClick={onOpenAdmin}
              className="font-semibold text-[#a91e30] underline"
            >
              Admin
            </button>
            .
          </p>
        )}
      </div>
    </div>
  );
}
