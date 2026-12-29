import { useEffect, useRef, useState } from 'react';
import { Check, Mic, Pause, PhoneCall, Play, RotateCcw, Send, Square } from 'lucide-react';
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

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function getSupportedMimeType(): string | undefined {
  if (typeof MediaRecorder === 'undefined') return undefined;
  return MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate));
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = reader.result;
      if (typeof result !== 'string') {
        reject(new Error('Invalid audio data'));
        return;
      }
      const commaIdx = result.indexOf(',');
      resolve(commaIdx !== -1 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read audio'));
    reader.readAsDataURL(blob);
  });
}

export function VoiceRecorderCard({ settings, onOpenAdmin }: VoiceRecorderCardProps) {
  const [stage, setStage] = useState<RecorderStage>('idle');
  const [elapsedSec, setElapsedSec] = useState(0);
  const [audioBlob, setAudioBlob] = useState<Blob | null>(null);
  const [audioFileName, setAudioFileName] = useState('mensaje.webm');
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioDuration, setAudioDuration] = useState(0);
  const [isPlayingPreview, setIsPlayingPreview] = useState(false);

  const [callerName, setCallerName] = useState('');
  const [callerEmail, setCallerEmail] = useState('');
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

      const barCount = 30;
      const gap = 5;
      const barWidth = Math.max(3, (width - gap * (barCount - 1)) / barCount);
      const step = Math.max(1, Math.floor(bufferLength / barCount));

      for (let i = 0; i < barCount; i++) {
        const value = dataArray[i * step] ?? 0;
        const normalized = Math.max(0.12, value / 255);
        const barHeight = normalized * (height - 8);
        const x = i * (barWidth + gap);
        const y = (height - barHeight) / 2;

        if (i % 4 === 0) {
          ctx.fillStyle = '#f6d976';
        } else if (i % 2 === 0) {
          ctx.fillStyle = '#f598b5';
        } else {
          ctx.fillStyle = '#fff0f5';
        }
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

        const finalType =
          recorder.mimeType || mimeType || chunksRef.current[0]?.type || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: finalType });
        const finalSec = Math.max(1, Math.round((Date.now() - startTimeRef.current) / 1000));

        if (blob.size < 64) {
          setErrorMsg('Audio muy corto. Intenta de nuevo.');
          setStage('idle');
          setElapsedSec(0);
          return;
        }

        const base = finalType.split(';')[0].trim().toLowerCase();
        const ext = base.includes('mp4')
          ? 'm4a'
          : base.includes('ogg')
            ? 'ogg'
            : base.includes('wav')
              ? 'wav'
              : 'webm';

        clearPreviewUrl();
        const url = URL.createObjectURL(blob);
        setAudioBlob(blob);
        setAudioFileName(`mensaje.${ext}`);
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

    if (!file.type.startsWith('audio/') && !/\.(m4a|mp3|ogg|wav|webm|aac|flac|3gp)$/i.test(file.name)) {
      setErrorMsg('Elige un archivo de audio válido.');
      return;
    }

    const maxBytes = settings.maxAudioBytes || 3 * 1024 * 1024;
    if (file.size > maxBytes) {
      const maxMb = Math.round(maxBytes / (1024 * 1024));
      setErrorMsg(`El audio supera ${maxMb} MB.`);
      return;
    }

    clearPreviewUrl();
    setAudioBlob(file);
    setAudioFileName(file.name || 'mensaje.m4a');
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

    const cleanName = callerName.trim();
    const cleanEmail = callerEmail.trim().toLowerCase();

    if (!cleanName) {
      setErrorMsg('Escribe tu nombre para enviar el mensaje.');
      return;
    }
    if (!cleanEmail || !EMAIL_REGEX.test(cleanEmail)) {
      setErrorMsg('Escribe un correo electrónico válido para enviar el mensaje.');
      return;
    }

    setErrorMsg(null);
    setStage('uploading');

    try {
      const audioBase64 = await blobToBase64(audioBlob);
      const response = await fetch('/api/messages', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          audioBase64,
          mimeType: audioBlob.type || 'audio/webm',
          fileName: audioFileName,
          callerName: cleanName,
          callerEmail: cleanEmail,
          topic: 'Desahogo',
          durationSec: Math.round(audioDuration || elapsedSec),
        }),
      });

      const contentType = response.headers.get('content-type') || '';
      const payload = contentType.includes('application/json')
        ? ((await response.json().catch(() => ({}))) as { error?: string })
        : {};
      if (!response.ok) {
        if (response.status === 404 && !payload.error) {
          setErrorMsg(
            'El servidor de mensajes (/api/messages) no está activo en esta vista (404). Abre la vista de desarrollo o vuelve a publicar la app.'
          );
        } else {
          setErrorMsg(
            payload.error || `No se pudo enviar (${response.status}). Intenta de nuevo.`
          );
        }
        setStage('preview');
        return;
      }

      setCallerName('');
      setCallerEmail('');
      setStage('sent');
    } catch {
      setErrorMsg('Error de conexión. Intenta de nuevo.');
      setStage('preview');
    }
  };

  const whatsappUrl = buildWhatsAppUrl(
    settings.whatsappNumber,
    settings.whatsappMessage || 'Hola, vengo de Menopause Hotline.'
  );

  return (
    <div className="relative w-full max-w-md rounded-3xl glass-hotline-card p-5 sm:p-8 text-[#fff6f8]">
      {/* Playful sticky-note accent echoed from the studio wall */}
      <div
        aria-hidden="true"
        className="hidden sm:block absolute -top-4 -right-3 rotate-6 bg-[#f4d572] text-[#3c2e14] px-3 py-2 rounded-[3px] shadow-[0_8px_18px_-6px_rgba(18,10,8,0.55)] text-[11px] font-bold leading-tight text-center select-none"
      >
        Aquí te
        <br />
        escucho
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="audio/*"
        onChange={handleFileUpload}
        className="hidden"
      />

      {/* Hotline Header */}
      <div className="text-center space-y-1 mb-5 sm:mb-6 drop-shadow-[0_2px_8px_rgba(18,6,11,0.8)]">
        <div className="inline-flex items-center justify-center gap-1.5 text-xs font-medium text-[#ffe0ec] tracking-wide">
          <PhoneCall className="w-3.5 h-3.5" />
          <span>Buzón de voz privado · 24/7</span>
        </div>
        <h2 className="font-display text-xl sm:text-[1.65rem] leading-snug font-semibold text-white tracking-tight text-balance">
          Deja tu mensaje de desahogo, te escuchamos
        </h2>
      </div>

      {stage === 'idle' && (
        <div className="flex flex-col items-center gap-4 py-2">
          <button
            type="button"
            onClick={startRecording}
            aria-label="Grabar mensaje de voz"
            className="mic-hotline-pulse w-28 h-28 rounded-full bg-gradient-to-b from-[#d93652] to-[#9e1a2e] hover:from-[#e3405c] hover:to-[#ad1e34] border-2 border-[#ffd4e2]/65 text-white flex items-center justify-center transition-transform hover:scale-105 active:scale-95"
          >
            <Mic className="w-11 h-11" />
          </button>
          <div className="text-center space-y-1 pt-1 drop-shadow-[0_2px_6px_rgba(18,6,11,0.8)]">
            <p className="text-sm font-semibold text-white">Toca para grabar tu mensaje</p>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="text-xs text-[#ffe0ec] hover:text-white underline underline-offset-4 transition-colors"
            >
              o subir una nota de audio
            </button>
          </div>
        </div>
      )}

      {stage === 'recording' && (
        <div className="flex flex-col items-center gap-4 py-2">
          <div className="flex items-center gap-2 text-[#f6d976] drop-shadow-[0_2px_6px_rgba(18,6,11,0.8)]">
            <span className="w-2.5 h-2.5 rounded-full bg-[#ff5d77] animate-pulse" aria-hidden="true" />
            <span className="font-mono-timer text-2xl font-medium text-white">
              {formatDuration(elapsedSec)}
            </span>
          </div>
          <canvas
            ref={canvasRef}
            width={340}
            height={52}
            className="w-full h-13 rounded-xl bg-black/25 border border-white/15"
            aria-hidden="true"
          />
          <button
            type="button"
            onClick={stopRecording}
            className="inline-flex items-center gap-2 rounded-full bg-gradient-to-b from-[#d93652] to-[#9e1a2e] hover:from-[#e3405c] border border-[#ffd4e2]/50 text-white text-sm font-semibold px-8 py-3 transition-colors shadow-lg"
          >
            <Square className="w-4 h-4 fill-current" />
            Detener
          </button>
        </div>
      )}

      {(stage === 'preview' || stage === 'uploading') && audioUrl && (
        <form onSubmit={handleSubmit} className="space-y-3.5" noValidate>
          <div className="flex items-center gap-3 rounded-2xl bg-black/25 border border-[#ffd0df]/30 px-3.5 py-2.5">
            <button
              type="button"
              onClick={togglePreviewPlay}
              aria-label={isPlayingPreview ? 'Pausar' : 'Escuchar'}
              className="w-10 h-10 shrink-0 rounded-full bg-[#c92843] hover:bg-[#d93652] text-white flex items-center justify-center transition-colors"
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
              <span className="font-mono-timer text-sm text-white">
                {formatDuration(audioDuration || elapsedSec)}
              </span>
            </div>
            <button
              type="button"
              onClick={resetRecording}
              disabled={stage === 'uploading'}
              aria-label="Grabar de nuevo"
              className="p-2 text-[#f6ceda] hover:text-white disabled:opacity-40"
            >
              <RotateCcw className="w-4 h-4" />
            </button>
          </div>

          <input
            type="text"
            required
            maxLength={80}
            value={callerName}
            onChange={(e) => setCallerName(e.target.value)}
            placeholder="Tu nombre"
            aria-label="Tu nombre"
            autoComplete="name"
            className="w-full rounded-xl bg-black/28 border border-[#ffd0df]/38 px-4 py-3 text-sm text-white placeholder:text-[#f6dbe3]/85 focus:border-[#f6d976] focus:outline-none"
          />

          <input
            type="email"
            required
            maxLength={120}
            value={callerEmail}
            onChange={(e) => setCallerEmail(e.target.value)}
            placeholder="Tu correo electrónico"
            aria-label="Tu correo electrónico"
            autoComplete="email"
            className="w-full rounded-xl bg-black/28 border border-[#ffd0df]/38 px-4 py-3 text-sm text-white placeholder:text-[#f6dbe3]/85 focus:border-[#f6d976] focus:outline-none"
          />

          <button
            type="submit"
            disabled={stage === 'uploading'}
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#c92843] to-[#a91e30] hover:from-[#da3350] hover:to-[#b82235] disabled:opacity-55 text-white text-sm font-semibold py-3.5 px-5 transition-colors shadow-lg border border-[#ffd4e2]/35"
          >
            <Send className="w-4 h-4" />
            {stage === 'uploading' ? 'Enviando…' : 'Enviar mensaje'}
          </button>
        </form>
      )}

      {stage === 'sent' && (
        <div className="text-center py-4 space-y-4 drop-shadow-[0_2px_8px_rgba(18,6,11,0.8)]">
          <div className="mx-auto w-14 h-14 rounded-full bg-[#178a57]/35 border border-[#72e0ac]/55 text-[#aef5d3] flex items-center justify-center">
            <Check className="w-7 h-7" />
          </div>
          <p className="font-display text-2xl font-semibold text-white">
            ¡Listo! Mensaje recibido
          </p>
          <button
            type="button"
            onClick={resetRecording}
            className="text-xs font-semibold text-[#f6d976] hover:text-white underline underline-offset-4"
          >
            Grabar otro mensaje
          </button>
        </div>
      )}

      {errorMsg && (
        <p
          role="alert"
          className="mt-4 text-center text-xs font-medium text-[#fff0f4] bg-[#8d1827]/75 border border-[#ffb8c8]/40 rounded-lg px-3 py-2"
        >
          {errorMsg}
        </p>
      )}

      {/* Direct WhatsApp Business button */}
      <div className="mt-6 pt-5 border-t border-white/20 space-y-2">
        {whatsappUrl ? (
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#167a4e] hover:bg-[#126641] border border-[#9ce8c5]/30 text-white text-sm font-semibold py-3.5 px-5 transition-colors shadow-lg"
          >
            <WhatsAppIcon className="w-5 h-5" />
            Hablar por WhatsApp Business
          </a>
        ) : (
          <button
            type="button"
            onClick={() => setWhatsappNotice(true)}
            className="w-full inline-flex items-center justify-center gap-2.5 rounded-xl bg-[#167a4e] hover:bg-[#126641] border border-[#9ce8c5]/30 text-white text-sm font-semibold py-3.5 px-5 transition-colors shadow-lg"
          >
            <WhatsAppIcon className="w-5 h-5" />
            Hablar por WhatsApp Business
          </button>
        )}
        {whatsappNotice && !whatsappUrl && (
          <p className="text-center text-xs text-[#ffe0ec] drop-shadow-[0_1px_4px_rgba(18,6,11,0.8)]">
            Configura tu número en{' '}
            <button
              type="button"
              onClick={onOpenAdmin}
              className="font-semibold text-[#f6d976] underline"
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
