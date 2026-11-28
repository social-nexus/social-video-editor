import { useEffect, useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Bold, CaseUpper, Italic, Plus, Type, WandSparkles } from "lucide-react";
import type { ClipText, TextAlign, TextBackground, TextStyle, TimelineClip } from "../types";
import { BUNDLED_FONTS, cssFontFamily, fontWeights, loadSystemFonts, WEIGHT_LABELS, type FontGroup } from "../lib/fonts";
import { TEXT_TEMPLATES, withFont, type TextTemplate } from "../lib/text";

type Props = {
  /** Clipe de texto selecionado (null = nenhum). */
  clip: TimelineClip | null;
  locked: boolean;
  onAdd: (template: TextTemplate | null) => void;
  /** `mergeKey`: mudanças seguidas no mesmo campo viram um só passo de desfazer. */
  onChange: (clipId: string, change: Partial<ClipText>, mergeKey?: string) => void;
  onApplyTemplate: (clipId: string, template: TextTemplate) => void;
  onOpenAnimation: () => void;
};

const GROUPS: FontGroup[] = ["Sem serifa", "Condensada", "Com serifa", "Decorativa", "Manuscrita"];
const BACKGROUNDS: { id: TextBackground; label: string }[] = [
  { id: "none", label: "Sem fundo" }, { id: "box", label: "Caixa" }, { id: "pill", label: "Arredondado" }, { id: "bar", label: "Faixa inteira" },
];
const pct = (value: number) => `${Math.round(value * 100)}%`;

/** Aba Texto: modelos prontos, texto novo e todos os ajustes do texto selecionado. */
export default function TextPanel({ clip, locked, onAdd, onChange, onApplyTemplate, onOpenAnimation }: Props) {
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  useEffect(() => { void loadSystemFonts().then(setSystemFonts); }, []);
  const text = clip?.text ?? null;
  const style = text?.style;
  const setStyle = (change: Partial<TextStyle>, key?: string) => {
    if (!clip || !text) return;
    onChange(clip.id, { style: { ...text.style, ...change } }, key ? `text-style:${clip.id}:${key}` : undefined);
  };

  const templates = <div className="text-templates">
    {(["Títulos", "Chamadas", "Apresentação", "Legenda"] as const).map((group) => <div key={group}>
      <span className="eyebrow">{group.toUpperCase()}</span>
      <div className="text-template-grid">
        {TEXT_TEMPLATES.filter((template) => template.group === group).map((template) => {
          const s = template.style;
          return <button key={template.id} className="text-template" disabled={locked && Boolean(text)}
            title={text ? `Aplicar “${template.name}” ao texto selecionado (mantém o que está escrito)` : `Novo texto “${template.name}” no playhead`}
            onClick={() => text && clip ? onApplyTemplate(clip.id, template) : onAdd(template)}>
            <span style={{
              fontFamily: cssFontFamily(s.font ?? "Montserrat"), fontWeight: s.weight ?? 700, fontStyle: s.italic ? "italic" : undefined,
              color: s.gradient ? undefined : s.color ?? "#fff",
              background: s.gradient ? `linear-gradient(${s.color}, ${s.gradient})` : s.background && s.background !== "none" ? s.backgroundColor : undefined,
              WebkitBackgroundClip: s.gradient ? "text" : undefined, WebkitTextFillColor: s.gradient ? "transparent" : undefined,
              WebkitTextStroke: s.outline ? `1px ${s.outlineColor ?? "#000"}` : undefined,
              textShadow: s.shadowOffset === 0 && (s.shadow ?? 0) > 0.2 ? `0 0 6px ${s.shadowColor}` : undefined,
              borderRadius: s.background === "pill" ? 99 : 3,
            }}>{template.name}</span>
          </button>;
        })}
      </div>
    </div>)}
  </div>;

  if (!clip || !text || !style) return <div className="tools-card effects-card text-panel">
    <div className="tools-title"><Type size={15} /> Textos e títulos</div>
    <button className="button primary full" onClick={() => onAdd(null)}><Plus size={15} /> Adicionar texto no playhead</button>
    <p className="text-hint">Ou comece por um modelo (entra no playhead, numa trilha por cima):</p>
    {templates}
  </div>;

  const weights = fontWeights(style.font);
  return <div className="tools-card effects-card text-panel">
    <div className="tools-title"><Type size={15} /> Texto selecionado</div>
    <fieldset disabled={locked} className="effects-fields">
      <textarea className="text-content" aria-label="Texto" rows={3} value={text.content}
        onChange={(event) => onChange(clip.id, { content: event.target.value }, `text-content:${clip.id}`)} />
      <label className="caption-setting"><span>Fonte</span>
        <select value={style.font} style={{ fontFamily: cssFontFamily(style.font) }}
          onChange={(event) => onChange(clip.id, { style: withFont(style, event.target.value) })}>
          {GROUPS.map((group) => <optgroup key={group} label={`Do editor · ${group}`}>
            {BUNDLED_FONTS.filter((font) => font.group === group).map((font) =>
              <option key={font.family} value={font.family} style={{ fontFamily: cssFontFamily(font.family) }}>{font.family}</option>)}
          </optgroup>)}
          {systemFonts.length > 0 && <optgroup label="Instaladas no computador">
            {systemFonts.map((family) => <option key={family} value={family} style={{ fontFamily: cssFontFamily(family) }}>{family}</option>)}
          </optgroup>}
          {!BUNDLED_FONTS.some((font) => font.family === style.font) && !systemFonts.includes(style.font) &&
            <option value={style.font}>{style.font} (não encontrada)</option>}
        </select></label>
      <label className="caption-setting"><span>Peso</span>
        <select value={style.weight} disabled={weights.length < 2} onChange={(event) => setStyle({ weight: Number(event.target.value) })}>
          {weights.map((weight) => <option key={weight} value={weight}>{WEIGHT_LABELS[weight] ?? weight}</option>)}
        </select></label>
      <label className="caption-setting"><span>Tamanho</span>
        <input type="range" min={1.5} max={25} step={0.1} value={style.size} onChange={(event) => setStyle({ size: Number(event.target.value) }, "size")} />
        <b>{style.size.toFixed(1).replace(".", ",")}</b></label>
      <div className="caption-setting"><span>Estilo</span>
        <div className="segmented small">
          <button className={style.weight >= 700 ? "active" : ""} title="Negrito" disabled={weights.length < 2}
            onClick={() => setStyle({ weight: style.weight >= 700 ? weights.reduce((a, b) => Math.abs(b - 400) < Math.abs(a - 400) ? b : a) : weights.reduce((a, b) => Math.abs(b - 700) < Math.abs(a - 700) ? b : a) })}><Bold size={12} /></button>
          <button className={style.italic ? "active" : ""} title="Itálico" onClick={() => setStyle({ italic: !style.italic })}><Italic size={12} /></button>
          <button className={style.uppercase ? "active" : ""} title="Tudo maiúsculo" onClick={() => setStyle({ uppercase: !style.uppercase })}><CaseUpper size={12} /></button>
        </div>
        <div className="segmented small" role="radiogroup" aria-label="Alinhamento">
          {([["left", AlignLeft], ["center", AlignCenter], ["right", AlignRight]] as [TextAlign, typeof AlignLeft][]).map(([align, Icon]) =>
            <button key={align} role="radio" aria-checked={style.align === align} className={style.align === align ? "active" : ""}
              title={align === "left" ? "Alinhar à esquerda" : align === "right" ? "Alinhar à direita" : "Centralizar"} onClick={() => setStyle({ align })}><Icon size={12} /></button>)}
        </div>
      </div>
      <label className="caption-setting"><span>Cor</span>
        <input type="color" value={style.color} aria-label="Cor do texto" onChange={(event) => setStyle({ color: event.target.value }, "color")} />
        <label className="text-inline-check"><input type="checkbox" checked={Boolean(style.gradient)}
          onChange={(event) => setStyle({ gradient: event.target.checked ? "#ec4899" : "" })} /> Degradê</label>
        {style.gradient && <input type="color" value={style.gradient} aria-label="Cor de baixo do degradê" onChange={(event) => setStyle({ gradient: event.target.value }, "gradient")} />}
      </label>
      <label className="caption-setting"><span>Letras</span>
        <input type="range" min={-0.1} max={0.5} step={0.01} value={style.letterSpacing} aria-label="Espaço entre letras"
          onChange={(event) => setStyle({ letterSpacing: Number(event.target.value) }, "spacing")} />
        <b>{pct(style.letterSpacing)}</b></label>
      <label className="caption-setting"><span>Linhas</span>
        <input type="range" min={0.7} max={2.5} step={0.05} value={style.lineHeight} aria-label="Altura da linha"
          onChange={(event) => setStyle({ lineHeight: Number(event.target.value) }, "line")} />
        <b>{pct(style.lineHeight)}</b></label>

      <span className="text-section">Contorno e sombra</span>
      <label className="caption-setting"><span>Contorno</span>
        <input type="range" min={0} max={0.2} step={0.005} value={style.outline} aria-label="Espessura do contorno"
          onChange={(event) => setStyle({ outline: Number(event.target.value) }, "outline")} />
        <input type="color" value={style.outlineColor} aria-label="Cor do contorno" onChange={(event) => setStyle({ outlineColor: event.target.value }, "outline-color")} /></label>
      <label className="caption-setting"><span>Sombra</span>
        <input type="range" min={0} max={1} step={0.01} value={style.shadow} aria-label="Desfoque da sombra"
          onChange={(event) => setStyle({ shadow: Number(event.target.value) }, "shadow")} />
        <input type="color" value={style.shadowColor} aria-label="Cor da sombra" onChange={(event) => setStyle({ shadowColor: event.target.value }, "shadow-color")} /></label>
      <label className="caption-setting"><span>Distância</span>
        <input type="range" min={0} max={0.3} step={0.005} value={style.shadowOffset} aria-label="Distância da sombra (0 = brilho em volta)"
          title="0 = brilho em volta das letras (neon)" onChange={(event) => setStyle({ shadowOffset: Number(event.target.value) }, "shadow-offset")} />
        <b>{pct(style.shadowOffset)}</b></label>

      <span className="text-section">Fundo</span>
      <label className="caption-setting"><span>Fundo</span>
        <select value={style.background} onChange={(event) => setStyle({ background: event.target.value as TextBackground })}>
          {BACKGROUNDS.map((entry) => <option key={entry.id} value={entry.id}>{entry.label}</option>)}
        </select>
        {style.background !== "none" && <input type="color" value={style.backgroundColor} aria-label="Cor do fundo"
          onChange={(event) => setStyle({ backgroundColor: event.target.value }, "bg-color")} />}
      </label>
      {style.background !== "none" && <label className="caption-setting"><span>Opacidade</span>
        <input type="range" min={0} max={1} step={0.01} value={style.backgroundOpacity} aria-label="Opacidade do fundo"
          onChange={(event) => setStyle({ backgroundOpacity: Number(event.target.value) }, "bg-opacity")} />
        <b>{pct(style.backgroundOpacity)}</b></label>}

      <span className="text-section">Efeitos</span>
      <label className="caption-setting"><span>Digitando</span>
        <input type="range" min={0} max={5} step={0.1} value={text.typewriter} aria-label="Máquina de escrever (segundos)"
          title="Máquina de escrever: as letras aparecem uma a uma (0 = desligado)"
          onChange={(event) => onChange(clip.id, { typewriter: Number(event.target.value) }, `text-typewriter:${clip.id}`)} />
        <b>{text.typewriter > 0 ? `${text.typewriter.toFixed(1).replace(".", ",")} s` : "não"}</b></label>
      <button className="button secondary compact full-width" onClick={onOpenAnimation}
        title="Entrada, saída e efeito contínuo (pulsar, flutuar, piscar…) ficam na aba Animar">
        <WandSparkles size={13} /> Entrada, saída e efeito contínuo…</button>
    </fieldset>

    <span className="text-section">Trocar o modelo</span>
    {templates}
    <button className="button secondary full" onClick={() => onAdd(null)}><Plus size={15} /> Novo texto no playhead</button>
  </div>;
}
