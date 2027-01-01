import { useEffect, useState } from "react";
import { isIdentity } from "../lib/placement";
import { channelAt, clearKeys, hasKeys, keysOf, PLACEMENT_CHANNELS, setChannel } from "../lib/keyframes";
import { CurveFields, KeyButton, timeInClip, type EditClip } from "./KeyframeFields";
import { appSettings } from "../lib/settings";
import { makeTransition, MAX_TRANSITION_DURATION, MIN_TRANSITION_DURATION, TRANSITION_TYPES } from "../lib/transitions";
import { Clapperboard, Crop, Move, Palette, Shuffle, Sparkles } from "lucide-react";
import { cleanColor, COLOR_FIELDS, COLOR_PRESETS, isNeutralColor, matchingColorPreset, NEUTRAL_COLOR } from "../lib/color";
import type { BlendMode, ClipChroma, ClipCrop, ClipLoop, ClipLut, LoopType } from "../types";
import { cleanStrength } from "../lib/lut";
import { BLEND_MODES, validBlend } from "../lib/blend";
import { cleanAmount, DEFAULT_BACKDROP } from "../lib/blur";
import { forgetLut, loadLut, pickLut, recentLuts } from "../lib/lutStore";
import { CHROMA_SWATCHES, cleanChroma, DEFAULT_CHROMA } from "../lib/chroma";
import { detectFromPixels, framePixels, mediaFrame, pickColor } from "../lib/chromaSource";
import type { ClipMatte, MediaItem } from "../types";
import { cleanMatte, DEFAULT_MATTE } from "../lib/matteCore";
import { analyzeMatte, cancelMatte, matteBlocked, matteOf, useMattes } from "../lib/matteStore";
import type { MouseEvent as ReactMouseEvent } from "react";
import { LOOP_TYPES, makeLoop } from "../lib/loops";
import type { AnimationType, ClipAnimation, ClipColor, ClipFit, ClipMotion, MotionPreset, TimelineClip, KeyChannel, ClipTransition, TransitionType } from "../types";
import { ANIMATION_TYPES, DEFAULT_ANIMATION_DURATION, effectiveAnimations, makeAnimation, MAX_ANIMATION_DURATION, MIN_ANIMATION_DURATION } from "../lib/animations";
import { DEFAULT_FIT, DEFAULT_INTENSITY, makeMotion, MOTION_PRESETS } from "../lib/effects";

export type EffectsChange = { blend?: BlendMode | null; blur?: number | null; backdrop?: number | null; lut?: ClipLut | null; crop?: ClipCrop | null; matte?: ClipMatte | null; chroma?: ClipChroma | null; loop?: ClipLoop | null; motion?: ClipMotion | null; fit?: ClipFit; animIn?: ClipAnimation | null; animOut?: ClipAnimation | null; transition?: ClipTransition | null; color?: ClipColor | null };
export type ApplyAllOptions = { choice: MotionPreset | "alternate"; intensity: number; smooth: boolean; fit: ClipFit | null };
/** Qual parte do clipe o painel mostra (cada uma é uma mini-aba em Propriedades). */
export type EffectsSection = "frame" | "color" | "animation" | "transition";

type Props = {
  section: EffectsSection;
  clip: TimelineClip;
  locked: boolean;
  imageClipCount: number;
  onChange: (clipId: string, change: EffectsChange) => void;
  playhead: number;
  /** Muda o clipe no instante do playhead (posição, tamanho, rotação e opacidade podem ter keyframes). */
  onEditClip: EditClip;
  onSeek: (seconds: number) => void;
  onApplyAll: (options: ApplyAllOptions) => void;
  onCopyAnimations: (clipId: string) => void;
  /** Há um clipe colado antes deste na mesma trilha (dá para ter transição). */
  hasPrevious: boolean;
  /** Quantos cortes (clipes colados) existem nas trilhas destravadas. */
  cutCount: number;
  onApplyTransitionAll: (transition: ClipTransition | null) => void;
  /** Sorteia entre os tipos escolhidos em todos os cortes. */
  onMixTransitions: (types: TransitionType[], duration: number) => void;
  /** Quantos clipes de imagem/vídeo há nas trilhas destravadas. */
  visualClipCount: number;
  onApplyColorAll: (color: ClipColor | null) => void;
  onApplyLutAll: (lut: ClipLut | null) => void;
  onApplyBackdropAll: (backdrop: number | null) => void;
  /** Mídia do clipe (para achar a cor do fundo do chroma key). */
  media: MediaItem | null;
  onNotice: (message: string) => void;
  /** Abre o editor de corte deste clipe. */
  onOpenCrop: (clipId: string) => void;
};

const percent = (value: number) => `${Math.round(value * 100)}%`;
const seconds = (value: number) => `${value.toFixed(1).replace(".", ",")} s`;

/** Seletor de uma animação (entrada ou saída) e sua duração. */
function AnimationField({ which, clip, onChange }: { which: "animIn" | "animOut"; clip: TimelineClip; onChange: (clipId: string, change: EffectsChange) => void }) {
  const current = clip[which];
  const label = which === "animIn" ? "Entrada" : "Saída";
  const effective = effectiveAnimations(clip)[which === "animIn" ? "inDur" : "outDur"];
  const set = (type: AnimationType | "none", duration = current?.duration ?? DEFAULT_ANIMATION_DURATION) =>
    onChange(clip.id, { [which]: type === "none" ? null : makeAnimation(type, duration) });
  return <>
    <label className="caption-setting"><span>{label}</span>
      <select value={current?.type ?? "none"} onChange={(event) => set(event.target.value as AnimationType | "none")}>
        <option value="none">Nenhuma</option>
        {ANIMATION_TYPES.map((entry) => <option key={entry.id} value={entry.id}>{which === "animIn" ? entry.in : entry.out}</option>)}
      </select></label>
    {current && <label className="caption-setting"><span>Duração</span>
      <input type="range" min={MIN_ANIMATION_DURATION} max={MAX_ANIMATION_DURATION} step={0.1} value={current.duration}
        aria-label={`Duração da ${label.toLowerCase()}`} onChange={(event) => set(current.type, Number(event.target.value))} />
      <b title={effective < current.duration - 1e-6 ? "Encurtada para caber no clipe" : undefined}>{seconds(effective)}</b></label>}
  </>;
}

/** Efeito contínuo: repete enquanto o clipe está na tela. */
function LoopField({ clip, onChange }: { clip: TimelineClip; onChange: (clipId: string, change: EffectsChange) => void }) {
  const loop = clip.loop;
  const set = (type: LoopType | "none", speed = loop?.speed ?? 1, strength = loop?.strength ?? 1) =>
    onChange(clip.id, { loop: type === "none" ? null : makeLoop(type, speed, strength) });
  return <>
    <label className="caption-setting"><span>Contínuo</span>
      <select value={loop?.type ?? "none"} aria-label="Efeito contínuo" title="Repete enquanto o clipe está na tela"
        onChange={(event) => set(event.target.value as LoopType | "none")}>
        <option value="none">Nenhum</option>
        {LOOP_TYPES.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
      </select></label>
    {loop && <>
      <label className="caption-setting"><span>Ritmo</span>
        <input type="range" min={0.25} max={4} step={0.05} value={loop.speed} aria-label="Ritmo do efeito contínuo"
          onChange={(event) => set(loop.type, Number(event.target.value))} />
        <b>{percent(loop.speed)}</b></label>
      <label className="caption-setting"><span>Força</span>
        <input type="range" min={0.1} max={2} step={0.05} value={loop.strength} aria-label="Força do efeito contínuo"
          onChange={(event) => set(loop.type, loop.speed, Number(event.target.value))} />
        <b>{percent(loop.strength)}</b></label>
    </>}
  </>;
}

/** Ajustes do clipe selecionado: uma parte por mini-aba (enquadrar, animação ou transição). */
export default function EffectsPanel(props: Props) {
  const { section, clip, locked, imageClipCount, onChange, onApplyAll, onCopyAnimations } = props;
  const motion = clip.motion;
  const preset: MotionPreset = motion?.preset ?? "none";
  const intensity = motion?.intensity ?? DEFAULT_INTENSITY;
  const smooth = motion?.smooth ?? true;
  const fit = clip.fit ?? DEFAULT_FIT;
  const [batchChoice, setBatchChoice] = useState<MotionPreset | "alternate">("alternate");

  const setMotion = (nextPreset: MotionPreset, nextIntensity = intensity, nextSmooth = smooth) =>
    onChange(clip.id, { motion: makeMotion(nextPreset, nextIntensity, nextSmooth) });

  if (section === "transition") return <div className="tools-card effects-card">
    <div className="tools-title"><Clapperboard size={15} /> Transição</div>
    <fieldset disabled={locked} className="effects-fields">
      <TransitionField {...props} />
    </fieldset>
  </div>;

  if (section === "color") return <div className="tools-card effects-card">
    <div className="tools-title"><Palette size={15} /> Cor</div>
    <fieldset disabled={locked} className="effects-fields">
      <ColorFields {...props} />
    </fieldset>
    <div className="tools-title chroma-title">LUT (.cube)</div>
    <fieldset disabled={locked || !props.media} className="effects-fields">
      <LutFields {...props} />
    </fieldset>
    <div className="tools-title chroma-title">Remover fundo (IA)</div>
    <fieldset disabled={locked || !props.media} className="effects-fields">
      <MatteFields {...props} />
    </fieldset>
    <div className="tools-title chroma-title">Fundo verde</div>
    <fieldset disabled={locked} className="effects-fields">
      <ChromaFields {...props} />
    </fieldset>
  </div>;

  if (section === "animation") return <div className="tools-card effects-card">
    <div className="tools-title"><Sparkles size={15} /> Animação</div>
    <fieldset disabled={locked} className="effects-fields">
      <AnimationField which="animIn" clip={clip} onChange={onChange} />
      <AnimationField which="animOut" clip={clip} onChange={onChange} />
      <LoopField clip={clip} onChange={onChange} />
    </fieldset>
    {imageClipCount > 1 && <div className="effects-batch">
      <button className="button secondary compact full-width" onClick={() => onCopyAnimations(clip.id)}
        title="Copia a entrada e a saída deste clipe para todas as imagens de trilhas destravadas. Ctrl+Z desfaz.">
        Copiar entrada e saída para todas as imagens</button>
    </div>}
  </div>;

  return <div className="tools-card effects-card">
    <div className="tools-title"><Move size={15} /> Enquadramento e movimento</div>
    <fieldset disabled={locked} className="effects-fields">
      <div className="caption-setting"><span>Enquadrar</span>
        <div className="segmented small" role="radiogroup" aria-label="Enquadramento">
          <button role="radio" aria-checked={fit === "contain"} className={fit === "contain" ? "active" : ""}
            title="Mostra a mídia inteira (pode sobrar barra)" onClick={() => onChange(clip.id, { fit: "contain" })}>Encaixar</button>
          <button role="radio" aria-checked={fit === "cover"} className={fit === "cover" ? "active" : ""}
            title="Preenche o quadro todo (corta as sobras)" onClick={() => onChange(clip.id, { fit: "cover" })}>Preencher</button>
        </div>
      </div>
      <div className="caption-setting"><span>Esticar</span>
        <div className="segmented small" role="radiogroup" aria-label="Esticar até as bordas do quadro">
          {([["stretch-x", "Largura", "Estica na horizontal até as bordas do quadro (a altura fica como no encaixar)"],
            ["stretch-y", "Altura", "Estica na vertical até as bordas do quadro (a largura fica como no encaixar)"],
            ["stretch", "Tudo", "Estica nas duas direções e ocupa o quadro inteiro (deforma a imagem)"]] as [ClipFit, string, string][]).map(([value, label, hint]) =>
            <button key={value} role="radio" aria-checked={fit === value} className={fit === value ? "active" : ""} title={hint}
              onClick={() => onChange(clip.id, { fit: fit === value ? "contain" : value })}>{label}</button>)}
        </div>
      </div>
      <PlacementFields {...props} />
      {props.media && <div className="caption-setting"><span>Corte</span>
        <button className="button secondary compact" onClick={() => props.onOpenCrop(clip.id)} title="Escolher o pedaço da imagem/vídeo que aparece (abre o editor de corte)">
          <Crop size={12} /> {clip.crop ? "Editar corte…" : "Cortar…"}</button>
        {clip.crop && <button className="link-button" onClick={() => onChange(clip.id, { crop: null })}>Tirar</button>}
      </div>}
      <BlurFields {...props} />
      <label className="caption-setting"><span>Mesclagem</span>
        <select value={clip.blend ?? ""} title="Como este clipe se mistura com as trilhas de baixo" onChange={(event) => onChange(clip.id, { blend: validBlend(event.target.value) })}>
          <option value="">Normal</option>
          {BLEND_MODES.map((mode) => <option key={mode.id} value={mode.id}>{mode.label}</option>)}
        </select></label>
      {clip.blend && <p className="captions-hint">Mistura com o que está nas trilhas de baixo. Sem nada embaixo, mistura com o preto.</p>}
      <label className="caption-setting"><span>Movimento</span>
        <select value={preset} onChange={(event) => setMotion(event.target.value as MotionPreset)}>
          {MOTION_PRESETS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
          {preset === "custom" && <option value="custom" disabled>Parte de um movimento (clipe dividido)</option>}
        </select></label>
      {motion && motion.preset !== "custom" && <>
        <label className="caption-setting"><span>Intensidade</span>
          <input type="range" min={0.05} max={0.5} step={0.01} value={intensity}
            onChange={(event) => setMotion(preset, Number(event.target.value))} />
          <b>{percent(intensity)}</b></label>
        <label className="caption-setting check"><input type="checkbox" checked={smooth} onChange={(event) => setMotion(preset, intensity, event.target.checked)} /> Suavizar início e fim</label>
      </>}
      {motion && fit === "contain" && <p className="captions-hint">Dica: com “Preencher” o movimento não mostra as bordas da imagem.</p>}
    </fieldset>

    {imageClipCount > 1 && <div className="effects-batch">
      <div className="tools-title small"><Sparkles size={13} /> Todas as imagens da timeline ({imageClipCount})</div>
      <label className="caption-setting"><span>Movimento</span>
        <select value={batchChoice} onChange={(event) => setBatchChoice(event.target.value as MotionPreset | "alternate")}>
          <option value="alternate">Alternar movimentos</option>
          {MOTION_PRESETS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select></label>
      <button className="button secondary compact full-width" onClick={() => onApplyAll({ choice: batchChoice, intensity, smooth, fit: batchChoice === "none" ? null : "cover" })}
        title="Aplica em todas as imagens de trilhas destravadas (e usa “Preencher”). Ctrl+Z desfaz.">
        Aplicar em todas as imagens</button>
    </div>}
  </div>;
}

/** Desfoque da mídia e fundo desfocado (preenche as sobras do quadro com a própria mídia). */
function BlurFields({ clip, media, onChange, visualClipCount, onApplyBackdropAll }: Props) {
  const blur = clip.blur ?? 0, backdrop = clip.backdrop ?? 0;
  return <>
    <label className="caption-setting"><span>Desfoque</span>
      <input type="range" min={0} max={1} step={0.01} value={blur} aria-label="Desfoque"
        onChange={(event) => onChange(clip.id, { blur: cleanAmount(Number(event.target.value)) || null })} />
      <b>{percent(blur)}</b></label>
    {media && <>
      <label className="caption-setting check" title="Preenche as sobras do quadro com a própria mídia, ampliada e desfocada">
        <input type="checkbox" checked={backdrop > 0}
          // “Preencher” não deixa sobras: ligar o fundo passa para “Encaixar”.
          onChange={(event) => onChange(clip.id, event.target.checked
            ? { backdrop: DEFAULT_BACKDROP, ...(clip.fit === "cover" ? { fit: "contain" as const } : {}) } : { backdrop: null })} /> Fundo desfocado</label>
      {backdrop > 0 && <label className="caption-setting"><span>Força do fundo</span>
        <input type="range" min={0.05} max={1} step={0.01} value={backdrop} aria-label="Força do fundo desfocado"
          onChange={(event) => onChange(clip.id, { backdrop: cleanAmount(Number(event.target.value)) })} />
        <b>{percent(backdrop)}</b></label>}
      {backdrop > 0 && visualClipCount > 1 && <button type="button" className="button secondary compact full-width" onClick={() => onApplyBackdropAll(backdrop)}
        title="Liga o fundo desfocado (e “Encaixar”, onde estava “Preencher”) em todas as imagens e vídeos das trilhas destravadas. Ctrl+Z desfaz.">
        Usar este fundo em todos os clipes</button>}
    </>}
  </>;
}

/** Posição, tamanho e rotação em números (o mesmo que arrastar as alças no preview). */
function PlacementFields({ clip, playhead, onEditClip, onSeek }: Props) {
  const inside = timeInClip(clip, playhead), at = Math.min(clip.duration, Math.max(0, playhead - clip.start));
  const [x, y] = channelAt(clip, "position", at), scale = channelAt(clip, "scale", at)[0], rotation = channelAt(clip, "rotation", at)[0], opacity = channelAt(clip, "opacity", at)[0];
  const keyed = (channel: KeyChannel) => keysOf(clip, channel).length > 0;
  /** Com keyframes, o valor é do instante do playhead: fora do clipe não há o que mudar. */
  const blocked = (channel: KeyChannel) => keyed(channel) && inside === null;
  const set = (channel: KeyChannel, values: number[]) => onEditClip(clip.id, (current, t) => setChannel(current, channel, t, values), `place-field:${clip.id}:${channel}:${keyed(channel) ? at.toFixed(2) : ""}`);
  const button = (channel: KeyChannel) => <KeyButton clip={clip} channel={channel} playhead={playhead} onEditClip={onEditClip} onSeek={onSeek} />;
  const field = (label: string, channel: KeyChannel, value: number, values: (value: number) => number[], unit: string, step: number) =>
    <label className={`placement-field ${keyed(channel) ? "keyed" : ""}`}><span>{label}</span>
      <input type="number" step={step} disabled={blocked(channel)} value={Math.round(value * 10) / 10}
        onChange={(event) => { const number = Number(event.target.value); if (event.target.value !== "" && Number.isFinite(number)) set(channel, values(number)); }} />
      <em>{unit}</em></label>;
  const channels: KeyChannel[] = [...PLACEMENT_CHANNELS, "opacity"];
  return <><div className="placement-grid">
    <div className="placement-head"><span>Posição no quadro</span>
      {(!isIdentity(clip.placement) || hasKeys(clip, PLACEMENT_CHANNELS)) && <button className="link-button" title="Volta ao centro, tamanho normal e sem rotação (tira os keyframes). Ctrl+Z desfaz."
        onClick={() => onEditClip(clip.id, (current) => { const { placement: _placement, ...rest } = clearKeys(current, PLACEMENT_CHANNELS, 0); return rest; })}>Restaurar</button>}
      {button("position")}
    </div>
    {field("X", "position", x * 100, (value) => [value / 100, y], "%", 1)}
    {field("Y", "position", y * 100, (value) => [x, value / 100], "%", 1)}
    <div className="placement-head"><span>Tamanho</span>{button("scale")}</div>
    <div className="placement-head"><span>Rotação</span>{button("rotation")}</div>
    {field("", "scale", scale * 100, (value) => [value / 100], "%", 5)}
    {field("", "rotation", rotation, (value) => [value], "°", 5)}
    <small>Ou arraste no preview: o meio move, os cantos mudam o tamanho e a bolinha gira (Shift: de 15 em 15°).</small>
  </div>
    <div className="opacity-setting"><div className="placement-head"><span>Opacidade</span><b>{percent(opacity)}</b>{button("opacity")}</div>
      <input type="range" min={0} max={1} step={0.01} value={opacity} disabled={blocked("opacity")} aria-label="Opacidade" title="Duplo clique volta a 100%"
        onChange={(event) => set("opacity", [Number(event.target.value)])} onDoubleClick={() => set("opacity", [1])} /></div>
    {!hasKeys(clip, channels) ? <p className="captions-hint">Para animar: clique no losango ◇ do ajuste, mova o playhead e mude o valor.</p>
      : inside === null ? <p className="captions-hint">O playhead está fora deste clipe. Ponha em cima dele para mexer nos keyframes.</p> : null}
    <CurveFields clip={clip} playhead={playhead} onEditClip={onEditClip} onSeek={onSeek} channels={channels} />
  </>;
}

/** Transição do clipe anterior (colado na mesma trilha) para este, e o sorteio em todos os cortes. */
function TransitionField({ clip, hasPrevious, cutCount, onChange, onApplyTransitionAll, onMixTransitions }: Props) {
  const current = clip.transition;
  const duration = current?.duration ?? appSettings().transitionDuration;
  const [picks, setPicks] = useState<TransitionType[]>(["dissolve", "push-left", "zoom-in", "circle-open"]);
  const set = (type: TransitionType | "none", nextDuration = duration) =>
    onChange(clip.id, { transition: type === "none" ? null : makeTransition(type, nextDuration) });
  const toggle = (type: TransitionType) => setPicks((list) => list.includes(type) ? list.filter((entry) => entry !== type) : [...list, type]);
  return <>
    {!hasPrevious ? <p className="captions-hint">Para ter transição, este clipe precisa começar colado no fim de outro, na mesma trilha.
      Use o “+” que aparece no corte da timeline.</p> : <>
      <label className="caption-setting"><span>Tipo</span>
        <select value={current?.type ?? "none"} onChange={(event) => set(event.target.value as TransitionType | "none")}>
          <option value="none">Corte seco</option>
          {TRANSITION_TYPES.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select></label>
      {current && <label className="caption-setting"><span>Duração</span>
        <input type="range" min={MIN_TRANSITION_DURATION} max={MAX_TRANSITION_DURATION} step={0.1} value={duration}
          aria-label="Duração da transição" onChange={(event) => set(current.type, Number(event.target.value))} />
        <b>{String(duration).replace(".", ",")}s</b></label>}
    </>}
    {cutCount > 1 && <>
      <button className="button secondary compact full-width" onClick={() => onApplyTransitionAll(current ?? null)}
        title="Usa a mesma transição (ou o corte seco) em todos os cortes das trilhas destravadas. Ctrl+Z desfaz.">
        {current ? "Usar esta transição em todos os cortes" : "Tirar a transição de todos os cortes"} ({cutCount})</button>
      <div className="transition-mix">
        <div className="tools-title small"><Shuffle size={13} /> Sortear nos cortes</div>
        <div className="mix-chips">
          {TRANSITION_TYPES.map((entry) => <button key={entry.id} type="button" className={`mix-chip ${picks.includes(entry.id) ? "on" : ""}`}
            aria-pressed={picks.includes(entry.id)} onClick={() => toggle(entry.id)}>{entry.label.replace(/ \(.*\)$/, "")}</button>)}
        </div>
        <button className="button secondary compact full-width" disabled={!picks.length} onClick={() => onMixTransitions(picks, duration)}
          title="Cada corte ganha uma das escolhidas, sem repetir a mesma em cortes seguidos. Ctrl+Z desfaz.">
          Sortear em todos os cortes ({cutCount})</button>
      </div>
    </>}
  </>;
}

/** Correção de cor: filtros prontos e ajustes finos (o mesmo resultado no preview e na exportação). */
/** Chroma key: some a cor do fundo (verde/azul) e mostra as trilhas de baixo. */
/** Chroma key: some a cor do fundo (verde/azul) e mostra as trilhas de baixo. */
function ChromaFields({ clip, onChange, media, onNotice }: Props) {
  const [busy, setBusy] = useState(false);
  /** Quadro da mídia para escolher a cor com um clique (conta-gotas). */
  const [frame, setFrame] = useState<{ url: string; pixels: ImageData } | null>(null);
  const chroma = clip.chroma;
  const set = (change: Partial<ClipChroma>) => onChange(clip.id, { chroma: cleanChroma({ ...(chroma ?? DEFAULT_CHROMA), ...change }) });

  async function loadFrame() {
    if (!media) return null;
    const url = await mediaFrame(media, clip.inPoint + 0.1);
    const next = { url, pixels: await framePixels(url) };
    setFrame(next);
    return next;
  }
  async function detect() {
    setBusy(true);
    try {
      const current = frame ?? await loadFrame();
      const found = current ? detectFromPixels(current.pixels) : null;
      if (found) { set({ color: found }); onNotice(`Cor do fundo encontrada: ${found}.`); }
      else onNotice("Não achei um fundo verde ou azul nas bordas da imagem. Use o conta-gotas e clique no fundo.");
    } catch (error) { onNotice(`Não foi possível ler um quadro da mídia: ${error}`); }
    setBusy(false);
  }
  async function openPicker() {
    setBusy(true);
    try { await loadFrame(); } catch (error) { onNotice(`Não foi possível ler um quadro da mídia: ${error}`); }
    setBusy(false);
  }
  function pick(event: ReactMouseEvent<HTMLImageElement>) {
    if (!frame) return;
    const box = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - box.left) / box.width * frame.pixels.width;
    const y = (event.clientY - box.top) / box.height * frame.pixels.height;
    const color = pickColor(frame.pixels, x, y);
    set({ color });
    onNotice(`Cor escolhida: ${color}.`);
  }

  return <>
    <label className="caption-setting check" title="Some a cor do fundo (tela verde ou azul) e mostra o que está nas trilhas de baixo">
      <input type="checkbox" checked={Boolean(chroma)} disabled={!media}
        onChange={(event) => onChange(clip.id, { chroma: event.target.checked ? DEFAULT_CHROMA : null })} /> Remover fundo verde/azul (chroma key)</label>
    {chroma && <>
      <div className="caption-setting"><span>Cor</span>
        <div className="swatches">
          {CHROMA_SWATCHES.map((swatch) => <button key={swatch.color} type="button" title={swatch.label}
            className={`swatch ${chroma.color === swatch.color ? "active" : ""}`} style={{ background: swatch.color }} onClick={() => set({ color: swatch.color })} />)}
          <span className="swatch chroma-current" title={`Cor atual: ${chroma.color}`} style={{ background: chroma.color }} />
        </div>
      </div>
      <div className="chroma-buttons">
        <button className="button secondary compact" disabled={busy || !media} onClick={() => void detect()}
          title="Olha as bordas do quadro e pega a cor do fundo">{busy ? "Lendo…" : "Detectar"}</button>
        <button className={`button secondary compact ${frame ? "on" : ""}`} disabled={busy || !media} onClick={() => frame ? setFrame(null) : void openPicker()}
          title="Mostra um quadro do clipe: clique no fundo para pegar a cor">{frame ? "Fechar conta-gotas" : "Conta-gotas"}</button>
      </div>
      {frame && <div className="chroma-picker">
        <img src={frame.url} alt="Quadro do clipe: clique no fundo para escolher a cor" onClick={pick} draggable={false} />
        <small>Clique no fundo verde/azul para pegar a cor.</small>
      </div>}
      <label className="caption-setting"><span>Alcance</span>
        <input type="range" min={0.01} max={0.8} step={0.005} value={chroma.similarity} aria-label="Alcance do chroma key"
          title="Quanto de cores parecidas com o fundo também some" onChange={(event) => set({ similarity: Number(event.target.value) })} />
        <b>{Math.round(chroma.similarity * 100)}</b></label>
      <label className="caption-setting"><span>Suavidade</span>
        <input type="range" min={0} max={0.5} step={0.005} value={chroma.blend} aria-label="Suavidade da borda"
          title="Borda suave (fios de cabelo) em vez de corte seco" onChange={(event) => set({ blend: Number(event.target.value) })} />
        <b>{Math.round(chroma.blend * 100)}</b></label>
      <label className="caption-setting"><span>Reflexo</span>
        <input type="range" min={0} max={1} step={0.01} value={chroma.spill} aria-label="Tirar o reflexo verde/azul"
          title="Tira o tom verde/azul que o fundo deixa na pessoa e nas bordas" onChange={(event) => set({ spill: Number(event.target.value) })} />
        <b>{Math.round(chroma.spill * 100)}</b></label>
    </>}
  </>;
}

const waitTime = (value: number) => value < 90 ? `${Math.max(1, Math.round(value))} s` : `${Math.round(value / 60)} min`;

/** Remover o fundo com IA: analisa o trecho uma vez (demora) e guarda o recorte; os ajustes depois são na hora. */
function MatteFields({ clip, onChange, media, onNotice }: Props) {
  const { list, job } = useMattes();
  const matte = clip.matte;
  const ready = Boolean(matteOf(list, clip, media));
  const blocked = matteBlocked(media);
  const mine = job && media && job.path === media.path;
  const set = (change: Partial<ClipMatte>) => onChange(clip.id, { matte: cleanMatte({ ...(matte ?? DEFAULT_MATTE), ...change }) });

  async function analyze() {
    if (!media) return;
    try {
      if (await analyzeMatte(clip, media)) { if (!matte) set({}); onNotice("Fundo removido."); }
      else onNotice("Remoção de fundo cancelada.");
    } catch (error) { onNotice(`Não foi possível remover o fundo: ${error instanceof Error ? error.message : error}`); }
  }
  if (blocked && !matte) return <p className="matte-note">{blocked}</p>;

  if (job) {
    const elapsed = job.startedAt ? (Date.now() - job.startedAt) / 1000 : 0;
    return <div className="matte-job">
      <progress max={job.total} value={job.done} aria-label="Andamento da remoção de fundo" />
      <span>{!mine ? `Ocupado com "${job.name}": ` : ""}{job.startedAt ? `quadro ${job.done} de ${job.total}${job.done > 2 ? ` · falta ${waitTime(elapsed / job.done * (job.total - job.done))}` : ""}` : "Preparando a IA…"}</span>
      <button type="button" className="button secondary compact" onClick={cancelMatte}>Cancelar</button>
    </div>;
  }
  return <>
    {(matte || ready) && <label className="caption-setting check" title="Mostra só o personagem ou objeto em destaque; o resto deixa ver as trilhas de baixo">
      <input type="checkbox" checked={Boolean(matte)} onChange={(event) => onChange(clip.id, { matte: event.target.checked ? DEFAULT_MATTE : null })} /> Mostrar sem o fundo</label>}
    {!ready && <>
      <p className="matte-note">{matte ? "Este trecho ainda não foi analisado: o fundo continua aparecendo."
        : "A IA separa o personagem ou objeto em destaque, neste computador. Vídeos demoram: a análise vai quadro a quadro."}</p>
      <button type="button" className="button secondary compact full-width" disabled={Boolean(blocked)} title={blocked ?? undefined} onClick={() => void analyze()}>{matte ? "Analisar" : "Remover fundo"}</button>
    </>}
    {matte && ready && <>
      <label className="caption-setting check" title="Olhos e dentes brancos às vezes somem junto com o fundo. Desligue se um vão de verdade (como o de uma alça) ficar tapado">
        <input type="checkbox" checked={matte.fill} onChange={(event) => set({ fill: event.target.checked })} /> Preencher falhas internas</label>
      <label className="caption-setting"><span>Borda</span>
        <input type="range" min={-1} max={1} step={0.05} value={matte.edge} aria-label="Borda do recorte" onDoubleClick={() => set({ edge: 0 })}
          title="Para a direita aperta o recorte (tira sobras do fundo); para a esquerda afrouxa. Duplo clique volta ao normal" onChange={(event) => set({ edge: Number(event.target.value) })} />
        <b>{Math.round(matte.edge * 100)}</b></label>
    </>}
  </>;
}

/** LUT de cor: um arquivo .cube (os usados antes ficam na lista), com intensidade. */
function LutFields({ clip, onChange, onNotice, visualClipCount, onApplyLutAll }: Props) {
  const lut = clip.lut;
  const [busy, setBusy] = useState(false);
  const [recent, setRecent] = useState(recentLuts);
  const [broken, setBroken] = useState(false);
  // Arquivo movido ou apagado: avisa aqui (o preview mostra a mídia sem o LUT).
  useEffect(() => {
    let alive = true;
    setBroken(false);
    if (lut) loadLut(lut.path).catch(() => { if (alive) setBroken(true); });
    return () => { alive = false; };
  }, [lut?.path]); // eslint-disable-line react-hooks/exhaustive-deps

  async function choose(path: string) {
    if (!path) { onChange(clip.id, { lut: null }); return; }
    const entry = recent.find((item) => item.path === path);
    if (!entry) return;
    try {
      await loadLut(path);
      onChange(clip.id, { lut: { ...entry, strength: lut?.strength ?? 1 } });
    } catch {
      forgetLut(path);
      setRecent(recentLuts());
      onNotice(`O LUT “${entry.name}” não abriu e saiu da lista. Importe o arquivo de novo.`);
    }
  }
  async function importFile() {
    setBusy(true);
    try {
      const picked = await pickLut();
      if (!picked) return;
      setRecent(recentLuts());
      setBroken(false);
      onChange(clip.id, { lut: { ...picked, strength: lut?.strength ?? 1 } });
      onNotice(`LUT “${picked.name}” aplicado.`);
    } catch (error) {
      onNotice(`Não foi possível usar este LUT: ${error instanceof Error ? error.message : String(error)}`);
    } finally { setBusy(false); }
  }
  const options = lut && !recent.some((entry) => entry.path === lut.path) ? [lut, ...recent] : recent;

  return <>
    <label className="caption-setting"><span>LUT</span>
      <select value={lut?.path ?? ""} aria-label="LUT de cor" title={lut?.path ?? "Visual de cor pronto, de um arquivo .cube"} onChange={(event) => void choose(event.target.value)}>
        <option value="">Nenhum</option>
        {options.map((entry) => <option key={entry.path} value={entry.path} title={entry.path}>{entry.name}</option>)}
      </select></label>
    {broken && <p className="lut-broken">O arquivo deste LUT não foi encontrado. Importe de novo ou escolha “Nenhum”.</p>}
    {lut && <label className="caption-setting"><span>Intensidade</span>
      <input type="range" min={0} max={1} step={0.01} value={lut.strength} aria-label="Intensidade do LUT"
        onChange={(event) => onChange(clip.id, { lut: { ...lut, strength: cleanStrength(Number(event.target.value)) } })} />
      <b>{percent(lut.strength)}</b></label>}
    <button type="button" className="button secondary compact full-width" disabled={busy} onClick={() => void importFile()}
      title="Escolhe um arquivo .cube do computador">{busy ? "Lendo…" : "Importar .cube…"}</button>
    {visualClipCount > 1 && <button type="button" className="button secondary compact full-width" onClick={() => onApplyLutAll(lut ?? null)}
      title="Usa este LUT em todas as imagens e vídeos das trilhas destravadas. Ctrl+Z desfaz.">
      {lut ? "Usar este LUT em todos os clipes" : "Tirar o LUT de todos os clipes"}</button>}
  </>;
}

function ColorFields({ clip, onChange, visualClipCount, onApplyColorAll }: Props) {
  const color = clip.color ?? NEUTRAL_COLOR;
  const preset = matchingColorPreset(clip.color);
  const set = (next: ClipColor) => { const clean = cleanColor(next); onChange(clip.id, { color: isNeutralColor(clean) ? null : clean }); };
  return <>
    <div className="color-presets">
      <button type="button" className={`mix-chip ${isNeutralColor(clip.color) ? "on" : ""}`} onClick={() => onChange(clip.id, { color: null })}>Original</button>
      {COLOR_PRESETS.map((entry) => <button key={entry.id} type="button" className={`mix-chip ${preset === entry.id ? "on" : ""}`}
        onClick={() => set(entry.color)}>{entry.label}</button>)}
    </div>
    {COLOR_FIELDS.map((field) => <label key={field.key} className="caption-setting color-field"><span>{field.label}</span>
      <input type="range" min={field.min} max={field.max} step={0.01} value={color[field.key]} aria-label={field.label}
        onChange={(event) => set({ ...color, [field.key]: Number(event.target.value) })}
        onDoubleClick={() => set({ ...color, [field.key]: 0 })} title="Duplo clique volta ao normal" />
      <b>{color[field.key] > 0 && field.key !== "sepia" ? "+" : ""}{Math.round(color[field.key] * 100)}</b></label>)}
    {!isNeutralColor(clip.color) && <button className="link-button" onClick={() => onChange(clip.id, { color: null })}>Restaurar cores originais</button>}
    {visualClipCount > 1 && <button className="button secondary compact full-width" onClick={() => onApplyColorAll(clip.color ?? null)}
      title="Usa estes ajustes de cor em todas as imagens e vídeos das trilhas destravadas. Ctrl+Z desfaz.">
      {isNeutralColor(clip.color) ? "Tirar a cor de todos os clipes" : "Usar esta cor em todos os clipes"} ({visualClipCount})</button>}
  </>;
}
