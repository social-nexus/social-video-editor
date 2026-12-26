/// <reference lib="webworker" />
import * as ort from "onnxruntime-web/webgpu";
import runtimeModule from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import runtimeWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import { fillHoles, MATTE_SIDE, sameFrame, steady, toMatte, toModelInput } from "./matteCore";

/**
 * Remoção de fundo com IA (BiRefNet lite), fora da tela principal para o editor não travar.
 * Recebe quadros RGB de 1024×1024 e devolve o recorte de cada um, na ordem, em dois JPEGs: o do modelo e o
 * com as falhas internas preenchidas. Tudo roda neste computador, na placa de vídeo (WebGPU).
 */
export type MatteRequest = { type: "start"; model: ArrayBuffer } | { type: "frame"; data: ArrayBuffer } | { type: "end" };
export type MattePair = [ArrayBuffer, ArrayBuffer];
export type MatteReply = { type: "ready" } | { type: "mattes"; pairs: MattePair[] } | { type: "error"; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
ort.env.wasm.wasmPaths = { mjs: new URL(runtimeModule, scope.location.href).href, wasm: new URL(runtimeWasm, scope.location.href).href };
ort.env.wasm.numThreads = 1;
ort.env.logLevel = "error";
ort.env.webgpu.powerPreference = "high-performance";

let session: ort.InferenceSession | null = null;
const input = new Float32Array(MATTE_SIDE * MATTE_SIDE * 3);
/** Último quadro e o recorte dele (desenho parado repete). */
let lastFrame: Uint8Array | null = null, lastMatte: Uint8Array | null = null;
/** Último recorte já entregue e o que espera o próximo quadro (para tirar a piscada). */
let previous: Uint8Array | null = null, waiting: Uint8Array | null = null;

async function infer(frame: Uint8Array): Promise<Uint8Array> {
  toModelInput(frame, input);
  const tensor = new ort.Tensor("float32", input, [1, 3, MATTE_SIDE, MATTE_SIDE]);
  const output = (await session!.run({ [session!.inputNames[0]]: tensor }))[session!.outputNames[0]];
  const matte = toMatte(output.data as Float32Array);
  output.dispose();
  return matte;
}

async function jpeg(matte: Uint8Array): Promise<ArrayBuffer> {
  const canvas = new OffscreenCanvas(MATTE_SIDE, MATTE_SIDE);
  const pixels = new ImageData(MATTE_SIDE, MATTE_SIDE);
  new Uint32Array(pixels.data.buffer).set(Uint32Array.from(matte, (v) => 0xff000000 | v << 16 | v << 8 | v));
  canvas.getContext("2d")!.putImageData(pixels, 0, 0);
  return (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 })).arrayBuffer();
}
const encode = async (matte: Uint8Array): Promise<MattePair> =>
  Promise.all([jpeg(matte), jpeg(fillHoles(matte, MATTE_SIDE, MATTE_SIDE))]) as Promise<MattePair>;

async function handle(message: MatteRequest): Promise<void> {
  const send = (reply: MatteReply) => scope.postMessage(reply, reply.type === "mattes" ? reply.pairs.flat() : []);
  if (message.type === "start") {
    if (!await (scope.navigator as any).gpu?.requestAdapter?.()) throw new Error("Este computador não tem uma placa de vídeo compatível (WebGPU) para remover o fundo.");
    session = await ort.InferenceSession.create(new Uint8Array(message.model), { executionProviders: ["webgpu"] });
    send({ type: "ready" });
  } else if (message.type === "frame") {
    const frame = new Uint8Array(message.data);
    if (frame.length !== input.length) throw new Error("Quadro com tamanho inesperado.");
    const matte = lastFrame && lastMatte && sameFrame(lastFrame, frame) ? lastMatte : await infer(frame);
    // O quadro de referência só muda quando o recorte é refeito: mudanças lentas não se acumulam.
    if (matte !== lastMatte) { lastFrame = frame; lastMatte = matte; }
    const pairs: MattePair[] = [];
    if (waiting) {
      previous = previous ? steady(previous, waiting, matte) : waiting;
      pairs.push(await encode(previous));
    }
    waiting = matte;
    send({ type: "mattes", pairs });
  } else {
    send({ type: "mattes", pairs: waiting ? [await encode(waiting)] : [] });
    waiting = null;
  }
}

// Uma mensagem de cada vez, na ordem em que chegam.
let queue: Promise<void> = Promise.resolve();
scope.onmessage = (event: MessageEvent<MatteRequest>) => {
  queue = queue.then(() => handle(event.data)).catch((error) => {
    scope.postMessage({ type: "error", message: error instanceof Error ? error.message : String(error) } satisfies MatteReply);
  });
};
