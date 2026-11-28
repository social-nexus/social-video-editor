/**
 * Gravação de narração pelo microfone: amostras cruas (sem compressão) gravadas em WAV,
 * com duração exata e que qualquer player e o ffmpeg abrem.
 */

/** Arquivo WAV (PCM 16 bits, mono) a partir das amostras (−1 a 1). */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(bytes.buffer);
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) bytes[at + i] = value.charCodeAt(i); };
  text(0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);        // tamanho do bloco fmt
  view.setUint16(20, 1, true);         // PCM
  view.setUint16(22, 1, true);         // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // bytes por segundo
  view.setUint16(32, 2, true);         // bytes por amostra
  view.setUint16(34, 16, true);        // bits
  text(36, "data");
  view.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(44 + i * 2, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
  }
  return bytes;
}

const pad = (value: number) => String(value).padStart(2, "0");

/** Nome do arquivo da gravação: narracao-2026-11-28_14-05-09.wav */
export const recordingFileName = (date = new Date()) =>
  `narracao-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}.wav`;

/** Nível em dB (0 = máximo) de um pico de 0 a 1, para o medidor (−60 dB = silêncio). */
export const peakDb = (peak: number) => peak <= 0.001 ? -60 : Math.max(-60, 20 * Math.log10(peak));

export type MicOptions = { deviceId?: string; noiseSuppression: boolean };

/** Microfones disponíveis (os nomes só aparecem depois da primeira permissão). */
export async function listMicrophones(): Promise<MediaDeviceInfo[]> {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  return (await navigator.mediaDevices.enumerateDevices()).filter((device) => device.kind === "audioinput");
}

/**
 * Microfone aberto: mostra o nível o tempo todo e grava entre `start()` e `stop()`.
 * Sem ganho automático nem cancelamento de eco (a voz sai como foi falada).
 */
export class Microphone {
  private context: AudioContext;
  private stream: MediaStream;
  private processor: ScriptProcessorNode;
  private chunks: Float32Array[] = [];
  private recording = false;
  /** Pico mais alto desde a última leitura (0–1). */
  private peak = 0;

  private constructor(context: AudioContext, stream: MediaStream) {
    this.context = context;
    this.stream = stream;
    const source = context.createMediaStreamSource(stream);
    this.processor = context.createScriptProcessor(4096, 1, 1);
    this.processor.onaudioprocess = (event) => {
      const input = event.inputBuffer.getChannelData(0);
      let peak = 0;
      for (let i = 0; i < input.length; i++) { const v = Math.abs(input[i]); if (v > peak) peak = v; }
      this.peak = Math.max(this.peak, peak);
      if (this.recording) this.chunks.push(new Float32Array(input));
    };
    source.connect(this.processor);
    // Precisa estar ligado à saída para rodar; a saída fica muda (não volta o som da voz).
    const mute = context.createGain();
    mute.gain.value = 0;
    this.processor.connect(mute).connect(context.destination);
  }

  static async open(options: MicOptions): Promise<Microphone> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        ...(options.deviceId ? { deviceId: { exact: options.deviceId } } : {}),
        channelCount: 1, echoCancellation: false, autoGainControl: false, noiseSuppression: options.noiseSuppression,
      },
    });
    const context = new AudioContext();
    if (context.state === "suspended") await context.resume();
    return new Microphone(context, stream);
  }

  get sampleRate() { return this.context.sampleRate; }
  get label() { return this.stream.getAudioTracks()[0]?.label ?? ""; }

  /** Lê e zera o pico (para o medidor). */
  takePeak() { const peak = this.peak; this.peak = 0; return peak; }

  start() { this.chunks = []; this.recording = true; }

  /** Segundos gravados até agora. */
  get recorded() { return this.chunks.reduce((sum, chunk) => sum + chunk.length, 0) / this.context.sampleRate; }

  /** Para de gravar e devolve as amostras. */
  stop(): Float32Array {
    this.recording = false;
    const total = this.chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    const samples = new Float32Array(total);
    let at = 0;
    for (const chunk of this.chunks) { samples.set(chunk, at); at += chunk.length; }
    this.chunks = [];
    return samples;
  }

  close() {
    this.recording = false;
    this.processor.onaudioprocess = null;
    this.stream.getTracks().forEach((track) => track.stop());
    void this.context.close().catch(() => undefined);
  }
}
