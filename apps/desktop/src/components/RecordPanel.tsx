import { useEffect, useRef, useState } from "react";
import { Circle, Loader2, Mic, Square, X } from "lucide-react";
import { listMicrophones, Microphone, peakDb } from "../lib/recorder";

export type RecordOptions = { muteProject: boolean; countdown: boolean; voiceTrack: boolean; noiseSuppression: boolean; deviceId: string };
const OPTIONS_KEY = "sve.recordOptions";
const DEFAULT_OPTIONS: RecordOptions = { muteProject: false, countdown: true, voiceTrack: true, noiseSuppression: true, deviceId: "" };

function loadOptions(): RecordOptions {
  try { return { ...DEFAULT_OPTIONS, ...JSON.parse(localStorage.getItem(OPTIONS_KEY) ?? "{}") }; } catch { return DEFAULT_OPTIONS; }
}

type Props = {
  /** Começa a reprodução no playhead (com ou sem o som do projeto). Devolve o instante da timeline. */
  onBegin: (muteProject: boolean) => number;
  /** Parou: salva o arquivo e coloca na timeline a partir de `start`. */
  onFinish: (samples: Float32Array, sampleRate: number, start: number, options: RecordOptions) => Promise<void>;
  /** Cancelou (nada é salvo). */
  onAbort: () => void;
  onClose: () => void;
};

type Phase = { kind: "idle" } | { kind: "countdown"; left: number } | { kind: "recording"; start: number } | { kind: "saving" };

const time = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/**
 * Gravar narração: escolhe o microfone, mostra o nível e grava enquanto a timeline toca a partir do playhead.
 * Ao parar, o áudio vira um WAV novo (nunca sobrescreve nada) e entra numa trilha de áudio livre.
 */
export default function RecordPanel({ onBegin, onFinish, onAbort, onClose }: Props) {
  const [options, setOptions] = useState<RecordOptions>(loadOptions);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [level, setLevel] = useState(-60);
  const [elapsed, setElapsed] = useState(0);
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const micRef = useRef<Microphone | null>(null);
  const phaseRef = useRef(phase);
  phaseRef.current = phase;

  const set = (change: Partial<RecordOptions>) => setOptions((current) => {
    const next = { ...current, ...change };
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(next));
    return next;
  });

  // Abre o microfone escolhido (de novo ao trocar de microfone ou a redução de ruído).
  useEffect(() => {
    let alive = true;
    let opened: Microphone | null = null;
    setError(null);
    Microphone.open({ deviceId: options.deviceId || undefined, noiseSuppression: options.noiseSuppression })
      .then(async (mic) => {
        if (!alive) { mic.close(); return; }
        opened = mic;
        micRef.current = mic;
        setDevices(await listMicrophones());
      })
      .catch((reason) => {
        if (!alive) return;
        const name = reason?.name ?? "";
        setError(name === "NotAllowedError" ? "O acesso ao microfone foi negado. Permita o microfone para o editor e tente de novo."
          : name === "NotFoundError" || name === "OverconstrainedError" ? "Nenhum microfone encontrado (ou o escolhido foi desconectado)."
          : `Não foi possível abrir o microfone: ${reason?.message ?? reason}`);
      });
    return () => { alive = false; opened?.close(); if (micRef.current === opened) micRef.current = null; };
  }, [options.deviceId, options.noiseSuppression]);

  // Medidor e cronômetro.
  useEffect(() => {
    const timer = setInterval(() => {
      const mic = micRef.current;
      if (!mic) return;
      const db = peakDb(mic.takePeak());
      setLevel((current) => db > current ? db : Math.max(db, current - 3));
      if (phaseRef.current.kind === "recording") setElapsed(mic.recorded);
    }, 60);
    return () => clearInterval(timer);
  }, []);

  // Contagem regressiva.
  useEffect(() => {
    if (phase.kind !== "countdown") return;
    if (phase.left <= 0) { begin(); return; }
    const timer = setTimeout(() => setPhase({ kind: "countdown", left: phase.left - 1 }), 1000);
    return () => clearTimeout(timer);
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  function begin() {
    const mic = micRef.current;
    if (!mic) { setPhase({ kind: "idle" }); return; }
    mic.start();
    setElapsed(0);
    setPhase({ kind: "recording", start: onBegin(options.muteProject) });
  }

  async function stop() {
    const mic = micRef.current;
    if (phase.kind !== "recording" || !mic) return;
    const samples = mic.stop();
    setPhase({ kind: "saving" });
    try {
      await onFinish(samples, mic.sampleRate, phase.start, options);
      setPhase({ kind: "idle" });
    } catch (reason) {
      setError(`Não foi possível salvar a gravação: ${reason}`);
      setPhase({ kind: "idle" });
    }
  }

  function cancel() {
    if (phase.kind === "recording") { micRef.current?.stop(); onAbort(); }
    setPhase({ kind: "idle" });
  }

  // Espaço/Enter param a gravação; Esc cancela (ou fecha).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); if (phaseRef.current.kind === "idle") onClose(); else cancel(); }
      if ((event.key === " " || event.key === "Enter") && phaseRef.current.kind === "recording") { event.preventDefault(); event.stopPropagation(); void stop(); }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  const busy = phase.kind !== "idle";
  const meter = Math.max(0, Math.min(1, (level + 60) / 60));
  return <div className="record-panel" role="dialog" aria-label="Gravar narração">
    <div className="record-head">
      <span><Mic size={14} /> Gravar narração</span>
      <button className="icon-button small" title="Fechar (Esc)" disabled={busy} onClick={onClose}><X size={14} /></button>
    </div>
    {error && <p className="record-error">{error}</p>}
    <label className="caption-setting"><span>Microfone</span>
      <select value={options.deviceId} disabled={busy} onChange={(event) => set({ deviceId: event.target.value })}>
        <option value="">Padrão do sistema</option>
        {devices.filter((device) => device.deviceId && device.deviceId !== "default").map((device, index) =>
          <option key={device.deviceId} value={device.deviceId}>{device.label || `Microfone ${index + 1}`}</option>)}
      </select></label>
    <div className="record-meter" title={`Nível: ${Math.round(level)} dB`}>
      <div style={{ width: `${meter * 100}%` }} className={level > -3 ? "hot" : level > -12 ? "good" : ""} />
    </div>
    <small className="record-hint">{level > -3 ? "Muito alto: afaste-se um pouco do microfone." : "Fale normalmente: o ideal é a barra chegar perto do fim sem ficar vermelha."}</small>
    <fieldset disabled={busy} className="record-options">
      <label><input type="checkbox" checked={options.countdown} onChange={(event) => set({ countdown: event.target.checked })} /> Contagem de 3 segundos antes</label>
      <label><input type="checkbox" checked={options.muteProject} onChange={(event) => set({ muteProject: event.target.checked })} /> Silenciar o projeto enquanto grava</label>
      <label><input type="checkbox" checked={options.voiceTrack} onChange={(event) => set({ voiceTrack: event.target.checked })} /> Trilha de voz (abaixa a música enquanto fala)</label>
      <label><input type="checkbox" checked={options.noiseSuppression} onChange={(event) => set({ noiseSuppression: event.target.checked })} /> Redução de ruído do microfone</label>
    </fieldset>
    {!options.muteProject && <small className="record-hint">Use fone de ouvido para o som do projeto não vazar na gravação.</small>}
    <div className="record-actions">
      {phase.kind === "idle" && <button className="button primary record-button" disabled={Boolean(error) && !micRef.current}
        onClick={() => options.countdown ? setPhase({ kind: "countdown", left: 3 }) : begin()}>
        <Circle size={13} fill="currentColor" /> Gravar a partir do playhead</button>}
      {phase.kind === "countdown" && <>
        <span className="record-countdown">{phase.left}</span>
        <button className="button secondary" onClick={cancel}>Cancelar</button>
      </>}
      {phase.kind === "recording" && <>
        <span className="record-live"><i /> {time(elapsed)}</span>
        <button className="button primary" onClick={() => void stop()} title="Parar e colocar na timeline (Espaço)"><Square size={12} fill="currentColor" /> Parar</button>
        <button className="button secondary" onClick={cancel} title="Descartar esta gravação (Esc)">Descartar</button>
      </>}
      {phase.kind === "saving" && <span className="record-live"><Loader2 size={14} className="spin" /> Salvando…</span>}
    </div>
  </div>;
}
