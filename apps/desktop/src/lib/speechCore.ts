/** Contas da transcrição (Whisper): som → espectro mel, regras de decodificação, texto dos tokens e tempo de cada palavra. */
export const SPEECH_RATE = 16000;
export const WINDOW_SECONDS = 30;
const FFT = 400, HOP = 160, BINS = FFT / 2 + 1;
export const WINDOW_FRAMES = (WINDOW_SECONDS * SPEECH_RATE) / HOP;
/** Cada posição do modelo de som vale 20 ms (e cada marca de tempo também). */
export const FRAME_SECONDS = 0.02;

/** `sure`: certeza do modelo (0–1) no pedaço mais duvidoso da palavra. */
export type SpeechWord = { text: string; start: number; end: number; sure?: number };

// ---- Espectro mel ---------------------------------------------------------------
const hzToMel = (hz: number) => hz < 1000 ? hz * 3 / 200 : 15 + Math.log(hz / 1000) * 27 / Math.log(6.4);
const melToHz = (mel: number) => mel < 15 ? mel * 200 / 3 : 1000 * Math.exp((mel - 15) * Math.log(6.4) / 27);

/** Filtros mel na escala Slaney (a mesma do treino do modelo): por faixa, o primeiro bin e os pesos. */
export function melFilters(bands: number): { first: number; weights: Float32Array }[] {
  const top = hzToMel(SPEECH_RATE / 2);
  const edges = Array.from({ length: bands + 2 }, (_, index) => melToHz(top * index / (bands + 1)));
  return Array.from({ length: bands }, (_, band) => {
    const [low, middle, high] = edges.slice(band, band + 3);
    const all = Array.from({ length: BINS }, (_, bin) => {
      const hz = bin * SPEECH_RATE / FFT;
      return Math.max(0, Math.min((hz - low) / (middle - low), (high - hz) / (high - middle))) * 2 / (high - low);
    });
    const first = Math.max(0, all.findIndex((weight) => weight > 0));
    let last = all.length - 1;
    while (last > first && !all[last]) last--;
    return { first, weights: Float32Array.from(all.slice(first, last + 1)) };
  });
}

const SIDE = 20; // 400 = 20 × 20: a transformada vira duas voltas de 20
const COS = Float64Array.from({ length: FFT }, (_, index) => Math.cos(2 * Math.PI * index / FFT));
const SIN = Float64Array.from({ length: FFT }, (_, index) => -Math.sin(2 * Math.PI * index / FFT));
const HANN = Float64Array.from({ length: FFT }, (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / FFT));
const partRe = new Float64Array(FFT), partIm = new Float64Array(FFT);

/** Energia de cada frequência de 400 amostras. */
export function powerSpectrum(frame: Float64Array, power: Float64Array) {
  for (let column = 0; column < SIDE; column++) for (let k = 0; k < SIDE; k++) {
    let re = 0, im = 0;
    for (let row = 0; row < SIDE; row++) {
      const value = frame[row * SIDE + column], turn = (row * k * SIDE) % FFT;
      re += value * COS[turn]; im += value * SIN[turn];
    }
    const turn = column * k;
    partRe[column * SIDE + k] = re * COS[turn] - im * SIN[turn];
    partIm[column * SIDE + k] = re * SIN[turn] + im * COS[turn];
  }
  for (let bin = 0; bin < BINS; bin++) {
    let re = 0, im = 0;
    for (let column = 0; column < SIDE; column++) {
      const at = column * SIDE + bin % SIDE, turn = (column * Math.floor(bin / SIDE) * SIDE) % FFT;
      re += partRe[at] * COS[turn] - partIm[at] * SIN[turn];
      im += partRe[at] * SIN[turn] + partIm[at] * COS[turn];
    }
    power[bin] = re * re + im * im;
  }
}

/** Uma janela de 30 s (completada com silêncio) no formato que o modelo espera: [faixas][3000]. */
export function logMel(samples: Float32Array, filters: ReturnType<typeof melFilters>): Float32Array {
  const total = WINDOW_SECONDS * SPEECH_RATE;
  const out = new Float32Array(filters.length * WINDOW_FRAMES).fill(-10);
  const frame = new Float64Array(FFT), power = new Float64Array(BINS);
  let max = -10;
  for (let index = 0; index < WINDOW_FRAMES; index++) {
    const from = index * HOP - FFT / 2;
    if (from >= samples.length) break;
    for (let offset = 0; offset < FFT; offset++) {
      let at = from + offset;
      if (at < 0) at = -at; else if (at >= total) at = 2 * total - 2 - at;
      frame[offset] = at < samples.length ? samples[at] * HANN[offset] : 0;
    }
    powerSpectrum(frame, power);
    filters.forEach(({ first, weights }, band) => {
      let sum = 0;
      for (let bin = 0; bin < weights.length; bin++) sum += weights[bin] * power[first + bin];
      const value = Math.log10(Math.max(1e-10, sum));
      out[band * WINDOW_FRAMES + index] = value;
      if (value > max) max = value;
    });
  }
  for (let index = 0; index < out.length; index++) out[index] = (Math.max(out[index], max - 8) + 4) / 4;
  return out;
}

// ---- Tokens ---------------------------------------------------------------------
/** O vocabulário guarda bytes como letras visíveis: aqui a volta (letra → byte). */
const BYTE_OF = (() => {
  const map = new Map<string, number>();
  let extra = 256;
  for (let byte = 0; byte < 256; byte++) {
    const visible = (byte >= 33 && byte <= 126) || (byte >= 161 && byte <= 172) || byte >= 174;
    map.set(String.fromCharCode(visible ? byte : extra++), byte);
  }
  return map;
})();

export const tokenBytes = (vocab: Record<string, number>): Uint8Array[] => {
  const list: Uint8Array[] = [];
  for (const [text, id] of Object.entries(vocab)) list[id] = Uint8Array.from(text, (letter) => BYTE_OF.get(letter) ?? 63);
  return list;
};

const joinBytes = (parts: Uint8Array[]) => {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
};

/** Junta os tokens em palavras (a palavra nova começa com espaço). `tokens` = quantos tokens cada uma usa. */
export function splitWords(ids: number[], bytes: Uint8Array[]): { text: string; tokens: number }[] {
  const words: { ids: number[] }[] = [];
  for (const id of ids) {
    // Pontuação solta fica com a palavra de antes.
    const text = new TextDecoder().decode(bytes[id] ?? new Uint8Array());
    const attached = /^\s*[.,!?;:…%)\]}”»]+$/u.test(text);
    if (words.length && (attached || !text.startsWith(" "))) words[words.length - 1].ids.push(id);
    else words.push({ ids: [id] });
  }
  return words.map((word) => ({ text: new TextDecoder().decode(joinBytes(word.ids.map((id) => bytes[id] ?? new Uint8Array()))).replace(/\s+/g, ""), tokens: word.ids.length }));
}

export type SpeechTokens = { eot: number; noTimestamps: number; firstTime: number; suppress: number[]; suppressFirst: number[] };

/** Escolhe o próximo token seguindo as regras das marcas de tempo do Whisper (vêm em pares e nunca voltam). */
export function nextToken(logits: Float32Array, sampled: number[], tokens: SpeechTokens): number {
  const { eot, firstTime, noTimestamps } = tokens;
  const block = (from: number, to: number) => logits.fill(-Infinity, from, to);
  for (const id of tokens.suppress) logits[id] = -Infinity;
  logits[noTimestamps] = -Infinity;
  if (!sampled.length) {
    for (const id of tokens.suppressFirst) logits[id] = -Infinity;
    block(0, firstTime);
    block(firstTime + 51, logits.length); // a primeira fala começa no primeiro segundo
  } else {
    const isTime = (id: number | undefined) => id !== undefined && id >= firstTime;
    const last = sampled[sampled.length - 1], before = sampled[sampled.length - 2];
    if (isTime(last)) {
      if (sampled.length < 2 || isTime(before)) block(firstTime, logits.length); // par fechado: agora texto
      else block(0, eot); // fim de frase: outra marca ou o fim
    }
    let latest = -1;
    for (const id of sampled) if (isTime(id)) latest = id;
    if (latest >= 0) block(firstTime, isTime(last) && !isTime(before) && sampled.length > 1 ? latest : latest + 1);
  }
  // Se as marcas juntas são mais prováveis que qualquer palavra, vem uma marca.
  let top = -Infinity;
  for (const value of logits) if (value > top) top = value;
  let times = 0, best = -Infinity;
  for (let id = 0; id < logits.length; id++) {
    if (id < firstTime) { if (logits[id] > best) best = logits[id]; } else times += Math.exp(logits[id] - top);
  }
  if (Math.log(times) + top > best) block(0, firstTime);
  let pick = 0;
  for (let id = 1; id < logits.length; id++) if (logits[id] > logits[pick]) pick = id;
  return pick;
}

/** O modelo às vezes entra em círculo ("obrigado obrigado obrigado…"). Devolve onde cortar, ou null. */
export function loopStart(ids: number[]): number | null {
  for (let period = 1; period <= 12; period++) {
    const needed = Math.max(3, Math.ceil(12 / period));
    const from = ids.length - period * needed;
    if (from < 0) continue;
    let same = true;
    for (let index = from + period; same && index < ids.length; index++) same = ids[index] === ids[index - period];
    if (same) return from + period;
  }
  return null;
}

/** Posições das palavras que a janela ouviu por completo, e até onde ela valeu (em segundos). */
export function closeWindow(sampled: number[], firstTime: number, windowSeconds: number): { keep: number[]; advance: number } {
  const isTime = (id: number | undefined) => id !== undefined && id >= firstTime;
  const words = (to = sampled.length) => sampled.flatMap((id, index) => index < to && !isTime(id) ? [index] : []);
  let pair = -1;
  for (let index = 1; index < sampled.length; index++) if (isTime(sampled[index]) && isTime(sampled[index - 1])) pair = index;
  const endsClosed = isTime(sampled[sampled.length - 1]) && !isTime(sampled[sampled.length - 2]);
  if (pair < 0 || endsClosed) return { keep: words(), advance: windowSeconds };
  const advance = (sampled[pair - 1] - firstTime) * FRAME_SECONDS;
  // A fala que ficou pela metade é ouvida de novo na próxima janela.
  return advance > 0.5 ? { keep: words(pair), advance: Math.min(windowSeconds, advance) } : { keep: words(), advance: windowSeconds };
}

// ---- Tempo das palavras ----------------------------------------------------------
/**
 * Alinha texto e som pela atenção do modelo. `heads`: um mapa [linhas × colunas] por cabeça.
 * Devolve quando começa cada linha, em posições de 20 ms.
 */
export function alignTokens(heads: Float32Array[], rows: number, stride: number, columns: number): number[] {
  const matrix = new Float32Array(rows * columns);
  const near = new Float32Array(7);
  for (const head of heads) {
    const smooth = new Float32Array(rows * columns);
    for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
      for (let offset = -3; offset <= 3; offset++) near[offset + 3] = head[row * stride + Math.min(columns - 1, Math.max(0, Math.abs(column + offset)))];
      smooth[row * columns + column] = near.sort()[3];
    }
    for (let column = 0; column < columns; column++) {
      let mean = 0, spread = 0;
      for (let row = 0; row < rows; row++) mean += smooth[row * columns + column] / rows;
      for (let row = 0; row < rows; row++) spread += (smooth[row * columns + column] - mean) ** 2 / rows;
      const scale = 1 / (Math.sqrt(spread) + 1e-9);
      for (let row = 0; row < rows; row++) matrix[row * columns + column] += (smooth[row * columns + column] - mean) * scale / heads.length;
    }
  }
  // Caminho de maior atenção que só anda para a frente (DTW).
  const cost = new Float64Array((rows + 1) * (columns + 1)).fill(Infinity);
  const from = new Uint8Array((rows + 1) * (columns + 1));
  const width = columns + 1;
  cost[0] = 0;
  for (let row = 1; row <= rows; row++) for (let column = 1; column <= columns; column++) {
    const at = row * width + column;
    const options = [cost[at - width - 1], cost[at - width], cost[at - 1]];
    const pick = options[0] < options[1] && options[0] < options[2] ? 0 : options[1] < options[2] ? 1 : 2;
    cost[at] = options[pick] - matrix[(row - 1) * columns + column - 1];
    from[at] = pick;
  }
  const starts = new Array<number>(rows).fill(0);
  let row = rows, column = columns;
  while (row > 0 && column > 0) {
    starts[row - 1] = column - 1;
    const step = from[row * width + column];
    if (step !== 2) row--;
    if (step !== 1) column--;
  }
  return starts;
}

/** Tira o silêncio das pontas das palavras: a de antes de uma pausa não dura a pausa inteira. `levels`: dB a cada 10 ms. */
export function trimToSound(words: SpeechWord[], levels: ArrayLike<number>, threshold: number): SpeechWord[] {
  const loud = (index: number) => index >= 0 && index < levels.length && levels[index] > threshold;
  return words.map((word) => {
    let first = Math.round(word.start * 100), last = Math.round(word.end * 100) - 1;
    while (first < last && !loud(first)) first++;
    while (last > first && !loud(last)) last--;
    if (first >= last) return word; // palavra toda baixinha: fica como o modelo disse
    return { ...word, start: Math.max(word.start, first / 100 - 0.03), end: Math.min(word.end, last / 100 + 0.08) };
  });
}
