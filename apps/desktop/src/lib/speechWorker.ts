/// <reference lib="webworker" />
import * as ort from "onnxruntime-web/webgpu";
import runtimeModule from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import runtimeWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import {
  alignTokens, closeWindow, FRAME_SECONDS, logMel, loopStart, melFilters, nextToken, SPEECH_RATE, splitWords, tokenBytes, trimToSound,
  WINDOW_FRAMES, WINDOW_SECONDS, type SpeechTokens, type SpeechWord,
} from "./speechCore";
import { suggestThreshold } from "./silence";

/** Transcrição com IA (Whisper), fora da tela principal. Tudo roda neste computador, na placa de vídeo (WebGPU). */
export type SpeechModel = { encoder: ArrayBuffer; decoder: ArrayBuffer; config: any; generation: any; vocab: Record<string, number> };
export type SpeechRequest = { type: "start"; model: SpeechModel } | { type: "transcribe"; samples: Float32Array; language: string | null };
export type SpeechReply = { type: "ready" } | { type: "progress"; seconds: number } | { type: "words"; words: SpeechWord[]; language: string } | { type: "error"; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
ort.env.wasm.wasmPaths = { mjs: new URL(runtimeModule, scope.location.href).href, wasm: new URL(runtimeWasm, scope.location.href).href };
ort.env.wasm.numThreads = 1;
ort.env.logLevel = "error";
ort.env.webgpu.powerPreference = "high-performance";

type Tensor = ort.Tensor;
const floats = new Float32Array(1), bits = new Uint32Array(floats.buffer);
function half(value: number) {
  floats[0] = value;
  const raw = bits[0], sign = raw >>> 16 & 0x8000, exponent = (raw >>> 23 & 255) - 112, fraction = raw & 0x7fffff;
  if (exponent <= 0) return exponent < -10 ? sign : sign | (fraction | 0x800000) >> 14 - exponent;
  return exponent >= 31 ? sign | 0x7c00 : sign | exponent << 10 | fraction >> 13;
}
function unhalf(value: number) {
  const exponent = value >> 10 & 31, fraction = value & 1023, sign = value & 0x8000 ? -1 : 1;
  return exponent === 0 ? sign * fraction * 2 ** -24 : exponent === 31 ? (fraction ? NaN : sign * Infinity) : sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}
/** Dados de um resultado em números comuns, seja qual for a precisão do modelo. */
const numbers = (tensor: Tensor): Float32Array => {
  const data = tensor.data as any;
  if (tensor.type === "float32") return data;
  return data instanceof Uint16Array ? Float32Array.from(data, unhalf) : Float32Array.from(data);
};

let encoder: ort.InferenceSession, decoder: ort.InferenceSession, model: SpeechModel, bytes: Uint8Array[];
let filters: ReturnType<typeof melFilters>;
const typeOf = (session: ort.InferenceSession, name: string) => (session.inputMetadata.find((entry) => entry.name === name) as any)?.type ?? "float32";

async function start(next: SpeechModel) {
  if (!await (scope.navigator as any).gpu?.requestAdapter?.()) throw new Error("Este computador não tem uma placa de vídeo compatível (WebGPU) para transcrever.");
  model = next;
  bytes = tokenBytes(model.vocab);
  filters = melFilters(model.config.num_mel_bins);
  encoder = await ort.InferenceSession.create(new Uint8Array(model.encoder), { executionProviders: ["webgpu"], preferredOutputLocation: "gpu-buffer" });
  const cached = Object.fromEntries(Array.from({ length: model.config.decoder_layers }, (_, layer) => ["decoder", "encoder"].flatMap((side) =>
    ["key", "value"].map((kind) => [`present.${layer}.${side}.${kind}`, "gpu-buffer"]))).flat());
  decoder = await ort.InferenceSession.create(new Uint8Array(model.decoder), { executionProviders: ["webgpu"], preferredOutputLocation: cached as any });
}

async function encode(samples: Float32Array): Promise<Tensor> {
  const mel = logMel(samples, filters), name = encoder.inputNames[0];
  const shape = [1, filters.length, WINDOW_FRAMES];
  const input = typeOf(encoder, name) === "float16" ? new ort.Tensor("float16", Uint16Array.from(mel, half) as any, shape) : new ort.Tensor("float32", mel, shape);
  return (await encoder.run({ [name]: input }))[encoder.outputNames[0]];
}

/** Memória do decodificador entre um token e o próximo. */
type Memory = Record<string, Tensor>;
const release = (memory: Memory | null) => { if (memory) for (const tensor of Object.values(memory)) if (tensor.location === "gpu-buffer") tensor.dispose(); };

async function decode(ids: number[], audio: Tensor, memory: Memory | null, outputs: string[], keep: boolean): Promise<{ results: Record<string, Tensor>; memory: Memory | null }> {
  const { decoder_layers: layers, decoder_attention_heads: heads, d_model: size } = model.config;
  const feeds: Record<string, Tensor> = {
    input_ids: new ort.Tensor("int64", BigInt64Array.from(ids, BigInt), [1, ids.length]),
    encoder_hidden_states: audio,
    use_cache_branch: new ort.Tensor("bool", [Boolean(memory)], [1]),
  };
  for (let layer = 0; layer < layers; layer++) for (const side of ["decoder", "encoder"]) for (const kind of ["key", "value"]) {
    const name = `past_key_values.${layer}.${side}.${kind}`;
    feeds[name] = memory?.[name] ?? (typeOf(decoder, name) === "float16"
      ? new ort.Tensor("float16", new Uint16Array(0) as any, [1, heads, 0, size / heads]) : new ort.Tensor("float32", new Float32Array(0), [1, heads, 0, size / heads]));
  }
  // Na continuação, a parte do som não muda: só a do texto é refeita.
  const present = keep ? decoder.outputNames.filter((name) => name.startsWith("present.") && (!memory || name.includes(".decoder."))) : [];
  const results = await decoder.run(feeds, [...outputs, ...present]);
  let next: Memory | null = null;
  if (keep) {
    next = memory ? { ...memory } : {};
    for (const name of present) {
      const slot = name.replace("present.", "past_key_values.");
      memory?.[slot]?.dispose();
      next[slot] = results[name];
    }
  }
  return { results: results as Record<string, Tensor>, memory: next };
}

const rowOf = (tensor: Tensor, row: number) => { const width = tensor.dims[2] as number; return numbers(tensor).slice(row * width, (row + 1) * width); };

async function transcribe(samples: Float32Array, wanted: string | null, progress: (seconds: number) => void): Promise<{ words: SpeechWord[]; language: string }> {
  const { config, generation } = model;
  const sot: number = config.decoder_start_token_id, eot: number = config.eos_token_id, noTimestamps: number = generation.no_timestamps_token_id;
  const tokens: SpeechTokens = { eot, noTimestamps, firstTime: noTimestamps + 1, suppress: generation.suppress_tokens ?? [], suppressFirst: generation.begin_suppress_tokens ?? [] };
  const task: number = generation.task_to_id.transcribe;
  // Tudo que não é palavra (idiomas, tarefas…) nunca entra no meio do texto.
  for (let id = eot + 1; id < noTimestamps; id++) tokens.suppress = [...tokens.suppress, id];
  const attention = [...new Set((generation.alignment_heads as [number, number][]).map(([layer]) => layer))].map((layer) => `cross_attentions.${layer}`);
  const total = samples.length / SPEECH_RATE;

  const levels = Float32Array.from({ length: Math.ceil(samples.length / 160) }, (_, index) => {
    let sum = 0;
    const part = samples.subarray(index * 160, (index + 1) * 160);
    for (const value of part) sum += value * value;
    return Math.max(-90, 10 * Math.log10(Math.max(1e-12, sum / part.length)));
  });
  const threshold = suggestThreshold(levels);
  const words: SpeechWord[] = [];
  let language = wanted;

  for (let at = 0; at < total - 0.1;) {
    progress(at);
    const length = Math.min(WINDOW_SECONDS, total - at);
    let quiet = true;
    for (let index = Math.round(at * 100); quiet && index < (at + length) * 100; index++) quiet = !(levels[index] > -55);
    if (quiet) { at += length; continue; }
    const audio = await encode(samples.subarray(Math.round(at * SPEECH_RATE), Math.round((at + length) * SPEECH_RATE)));
    if (!language) {
      const { results } = await decode([sot], audio, null, ["logits"], false);
      const scores = rowOf(results.logits, 0);
      language = (Object.entries(generation.lang_to_id) as [string, number][]).reduce((best, entry) => scores[entry[1]] > scores[best[1]] ? entry : best)[0].replace(/[<|>]/g, "");
    }
    const prompt = [sot, generation.lang_to_id[`<|${language}|>`], task];

    // 1. O texto, uma palavra de cada vez.
    const sure: number[] = [];
    let sampled: number[] = [], memory: Memory | null = null, feed = prompt, score = 0, silent = 0;
    while (sampled.length < 220) {
      const step: Awaited<ReturnType<typeof decode>> = await decode(feed, audio, memory, ["logits"], true);
      memory = step.memory;
      const last = step.results.logits.dims[1] as number - 1;
      const scores = rowOf(step.results.logits, last);
      if (!sampled.length) {
        // Chance de "não há fala": é o token antes do "sem marcas de tempo", medido logo no começo.
        const first = rowOf(step.results.logits, 0);
        let sum = 0;
        for (const value of first) sum += Math.exp(value);
        silent = Math.exp(first[noTimestamps - 1]) / sum;
      }
      const raw = scores.slice();
      const id = nextToken(scores, sampled, tokens);
      let sum = 0;
      for (const value of raw) sum += Math.exp(value);
      score += raw[id] - Math.log(sum);
      if (id === eot) break;
      sampled.push(id);
      sure.push(Math.exp(raw[id]) / sum);
      feed = [id];
      const loop = loopStart(sampled);
      if (loop !== null) { sampled = sampled.slice(0, loop); break; }
    }
    release(memory);
    const { keep, advance } = closeWindow(sampled, tokens.firstTime, length);
    const text = silent > 0.6 && score / (sampled.length + 1) < -1 ? [] : keep.map((index) => sampled[index]);

    // 2. O tempo de cada palavra, pela atenção do modelo ao som.
    if (text.length) {
      const ids = [...prompt, noTimestamps, ...text, eot];
      const { results } = await decode(ids, audio, null, attention, false);
      const stride = results[attention[0]].dims[3] as number;
      const rows = text.length + 1, columns = Math.min(stride, Math.ceil(advance / FRAME_SECONDS));
      const heads = (generation.alignment_heads as [number, number][]).map(([layer, head]) => {
        const map = numbers(results[`cross_attentions.${layer}`]), skip = (head * ids.length + prompt.length) * stride;
        return map.subarray(skip, skip + rows * stride);
      });
      const starts = alignTokens(heads, rows, stride, columns);
      let index = 0;
      const heard = splitWords(text, bytes).map((word) => {
        const from = starts[index];
        index += word.tokens;
        return { text: word.text, start: at + from * FRAME_SECONDS, end: at + starts[index] * FRAME_SECONDS,
          sure: Math.min(...keep.slice(index - word.tokens, index).map((token) => sure[token])) };
      }).filter((word) => word.text);
      words.push(...trimToSound(heard, levels, threshold));
    }
    audio.dispose();
    at += advance;
  }
  progress(total);
  return { words, language: language ?? "" };
}

let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event: MessageEvent<SpeechRequest>) => {
  const send = (reply: SpeechReply) => scope.postMessage(reply);
  queue = queue.then(async () => {
    const message = event.data;
    if (message.type === "start") { await start(message.model); send({ type: "ready" }); }
    else send({ type: "words", ...await transcribe(message.samples, message.language, (seconds) => send({ type: "progress", seconds })) });
  }).catch((error) => send({ type: "error", message: error instanceof Error ? error.message : String(error) }));
};
