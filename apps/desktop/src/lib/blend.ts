import type { BlendMode } from "../types";

/**
 * Modos de mesclagem: como um clipe se mistura com o que está embaixo dele.
 * Mesma conta do CSS (`mix-blend-mode`, W3C Compositing), em RGB. Na exportação vira uma tabela do `lut2`:
 * x = o que está embaixo, y = o clipe (0–255).
 */
export const BLEND_MODES: { id: BlendMode; label: string; css: string; expr: string }[] = [
  { id: "multiply", label: "Multiplicar (escurece, some o branco)", css: "multiply", expr: "x*y/255" },
  { id: "darken", label: "Só o mais escuro", css: "darken", expr: "min(x,y)" },
  { id: "color-burn", label: "Queimar cores", css: "color-burn", expr: "if(gte(x,255),255,if(lte(y,0),0,255-min(255,(255-x)*255/y)))" },
  { id: "screen", label: "Tela (clareia, some o preto)", css: "screen", expr: "x+y-x*y/255" },
  { id: "lighten", label: "Só o mais claro", css: "lighten", expr: "max(x,y)" },
  { id: "color-dodge", label: "Estourar cores", css: "color-dodge", expr: "if(lte(x,0),0,if(gte(y,255),255,min(255,x*255/(255-y))))" },
  { id: "add", label: "Somar (brilho, fogo, luzes)", css: "plus-lighter", expr: "min(255,x+y)" },
  { id: "overlay", label: "Sobrepor (mais contraste)", css: "overlay", expr: "if(lte(x,127.5),2*x*y/255,255-2*(255-x)*(255-y)/255)" },
  { id: "soft-light", label: "Luz suave", css: "soft-light",
    expr: "if(lte(y,127.5),x-(255-2*y)*x*(255-x)/65025,x+(2*y-255)/255*(if(lte(x,63.75),((16*x/255-12)*x/255+4)*x,255*sqrt(x/255))-x))" },
  { id: "hard-light", label: "Luz direta", css: "hard-light", expr: "if(lte(y,127.5),2*x*y/255,255-2*(255-x)*(255-y)/255)" },
  { id: "difference", label: "Diferença", css: "difference", expr: "abs(x-y)" },
];
const byId = new Map<string, (typeof BLEND_MODES)[number]>(BLEND_MODES.map((mode) => [mode.id, mode]));

/** Modo salvo no projeto, validado (null = normal). */
export const validBlend = (value: unknown): BlendMode | null => typeof value === "string" ? byId.get(value)?.id ?? null : null;

export const blendCss = (mode: BlendMode | undefined) => mode ? byId.get(mode)?.css : undefined;

/**
 * Troca as cores da camada pela mistura dela com o que está embaixo, no trecho [start, end], e mantém a
 * transparência: depois é só sobrepor como qualquer outra (fades e transições continuam valendo).
 * `under` e `layer` são consumidos; saem `[bu{id}]` (o de baixo, intacto) e `[bl{id}]` (a camada misturada).
 */
export function blendFilters(mode: BlendMode, under: string, layer: string, id: string, start: string, end: string): string[] {
  const expr = `round(${byId.get(mode)!.expr})`;
  const below = [
    `[${under}]split[bu${id}][bx${id}]`,
    `[bx${id}]trim=start=${start}:end=${end},format=gbrp[by${id}]`,
  ];
  // Somar: o CSS soma a cor já descontada da transparência (onde a camada é transparente, soma zero).
  // É a mesma coisa que a camada sobre um quadro preto.
  if (mode === "add") return [...below,
    `[${layer}]split[la${id}][lb${id}]`,
    `[la${id}]drawbox=c=black:t=fill:replace=1,format=yuv420p[lk${id}]`,
    `[lk${id}][lb${id}]overlay,format=gbrp[lc${id}]`,
    `[by${id}][lc${id}]lut2=c0='${expr}':c1='${expr}':c2='${expr}':shortest=1,format=yuva420p[bl${id}]`,
  ];
  return [...below,
    `[${layer}]split[la${id}][lb${id}]`,
    `[la${id}]format=gbrp[lc${id}]`,
    `[lb${id}]alphaextract[ld${id}]`,
    `[by${id}][lc${id}]lut2=c0='${expr}':c1='${expr}':c2='${expr}':shortest=1[le${id}]`,
    `[le${id}][ld${id}]alphamerge,format=yuva420p[bl${id}]`,
  ];
}
