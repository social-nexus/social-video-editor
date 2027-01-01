export type MediaKind = "video" | "image" | "audio" | "other";

export type MediaItem = {
  id: string;
  file: File | null;
  path: string | null;
  url: string;
  name: string;
  kind: MediaKind;
  size: number;
  missing?: boolean;
  /** Duração real em segundos (vídeo/áudio). null/undefined = desconhecida ou imagem. */
  duration?: number | null;
};

/** Trilhas de vídeo recebem vídeos e imagens; trilhas de áudio recebem áudios. */
export type TrackKind = "video" | "audio";

export type Track = {
  id: string;
  kind: TrackKind;
  /** Trilha de vídeo oculta não aparece no preview. */
  hidden: boolean;
  /** Sem som no preview (em trilha de vídeo, silencia o áudio dos vídeos). */
  muted: boolean;
  /** Trilha travada não aceita edições. */
  locked: boolean;
  /** Volume da trilha (0–1). Ausente = 100%. */
  volume?: number;
  /** Solo: com alguma trilha em solo, só as trilhas em solo tocam som. */
  solo?: boolean;
  /** Trilha de voz: enquanto ela fala, as outras abaixam (ducking). */
  ducking?: TrackDucking;
  /** Altura da trilha na timeline, em px. Ausente = normal. */
  height?: number;
};

/** Quanto as outras trilhas abaixam (ganho 0–1 durante a fala) e em quantos segundos descem/sobem. */
export type TrackDucking = { amount: number; fade: number };

export type TimelineClip = {
  id: string;
  mediaId: string;
  trackId: string;
  /** Posição do clipe na timeline, em segundos. */
  start: number;
  /** Duração do clipe na timeline, em segundos. */
  duration: number;
  /** Ponto de entrada na mídia de origem, em segundos (quanto foi aparado do início). */
  inPoint: number;
  /** Velocidade de reprodução (1 = normal, 0,5 = metade). Ausente = 1. */
  speed?: number;
  /** Volume do clipe (0–1). Ausente = 100%. */
  volume?: number;
  /** Fade de entrada / saída do som, em segundos. Ausente = sem fade. */
  fadeIn?: number;
  fadeOut?: number;
  /** Melhorar voz: menos ruído, voz mais clara e volume parelho (cópia do som na pasta do app). Ausente = som original. */
  voice?: VoiceLevel;
  /** Encaixar (mídia inteira) ou preencher o quadro. Ausente = encaixar. */
  fit?: ClipFit;
  /** Movimento de câmera (Ken Burns). Ausente = parado. */
  motion?: ClipMotion;
  /** Animação de entrada / saída da imagem. Ausente = sem animação. */
  animIn?: ClipAnimation;
  animOut?: ClipAnimation;
  /** Posição, tamanho e rotação no quadro (edição direta no preview). Ausente = centralizado, sem rotação. */
  placement?: ClipPlacement;
  /** Transição de entrada: do clipe anterior colado (mesma trilha) para este. Ausente = corte seco. */
  transition?: ClipTransition;
  /** Correção de cor. Ausente = cores originais. */
  color?: ClipColor;
  /** LUT de cor (.cube), aplicado antes da correção de cor. Ausente = nenhum. */
  lut?: ClipLut;
  /** Desfoque da mídia (0–1). Ausente = nítida. */
  blur?: number;
  /** Fundo desfocado: a própria mídia ampliada preenche as sobras do quadro (0–1 = força). Ausente = desligado. */
  backdrop?: number;
  /** Modo de mesclagem com o que está embaixo. Ausente = normal. */
  blend?: BlendMode;
  /** Efeito contínuo (repete enquanto o clipe está na tela). Ausente = nenhum. */
  loop?: ClipLoop;
  /** Corte: o pedaço da mídia que aparece (frações da mídia). Ausente = inteira. */
  crop?: ClipCrop;
  /** Chroma key: some a cor do fundo (verde/azul). Ausente = desligado. */
  chroma?: ClipChroma;
  /** Remover o fundo com IA (o recorte fica guardado na pasta do app, por mídia). */
  matte?: ClipMatte;
  /** Grupo: clipes com o mesmo valor são selecionados e movidos juntos. Ausente (ou sem outro igual) = solto. */
  group?: string;
  /** Opacidade da imagem (0–1). Ausente = 100%. */
  opacity?: number;
  /** Keyframes: posição, tamanho, rotação, opacidade e volume mudando ao longo do clipe. Valem no lugar do valor fixo. */
  keys?: ClipKeys;
  /** Clipe de texto (título, chamada…): desenhado pelo editor, sem arquivo de mídia (mediaId vazio). */
  text?: ClipText;
};

export type KeyChannel = "position" | "scale" | "rotation" | "opacity" | "volume";
/** Curva de um keyframe até o próximo: pontos de controle de uma Bézier (x1, y1, x2, y2), ou parado até ele. */
export type KeyCurve = "hold" | [number, number, number, number];
/** Keyframe: segundos desde o começo do clipe, valor (posição tem dois: x e y) e curva até o próximo. */
export type Keyframe = { t: number; v: number[]; c: KeyCurve };
export type ClipKeys = Partial<Record<KeyChannel, Keyframe[]>>;

export type VoiceLevel = "light" | "medium" | "strong";

/** Corte de um clipe: canto de cima à esquerda (x, y) e tamanho (w, h), em frações da mídia original. */
export type ClipCrop = { x: number; y: number; w: number; h: number };

export type BlendMode = "multiply" | "darken" | "color-burn" | "screen" | "lighten" | "color-dodge" | "add"
  | "overlay" | "soft-light" | "hard-light" | "difference";

/** LUT: arquivo .cube (o projeto guarda o caminho), nome mostrado e intensidade (0–1). */
export type ClipLut = { path: string; name: string; strength: number };

/** Chroma key: cor-chave, alcance (0–1), suavidade da borda (0–1) e quanto tirar do reflexo (0–1). */
export type ClipChroma = { color: string; similarity: number; blend: number; spill: number };

export type LoopType = "pulse" | "float" | "shake" | "blink" | "heartbeat";
/** Efeito contínuo: `speed` multiplica o ritmo (1 = normal), `strength` a amplitude (1 = normal). */
export type ClipLoop = { type: LoopType; speed: number; strength: number };

export type TextAlign = "left" | "center" | "right";
export type TextBackground = "none" | "box" | "pill" | "bar";

/** Aparência de um texto. Tamanhos em fração da altura do quadro / da letra. */
export type TextStyle = {
  font: string;
  /** Altura da letra em % da altura do vídeo. */
  size: number;
  /** Peso da fonte (100–900). */
  weight: number;
  italic: boolean;
  uppercase: boolean;
  color: string;
  /** Segunda cor: degradê de cima (color) para baixo (gradient). Vazio = cor única. */
  gradient: string;
  align: TextAlign;
  /** Espaço entre letras, em fração da letra. */
  letterSpacing: number;
  /** Altura da linha (1,2 = 120% da letra). */
  lineHeight: number;
  /** Contorno, em fração da letra (0 = sem). */
  outline: number;
  outlineColor: string;
  /** Sombra / brilho: desfoque em fração da letra (0 = sem) e deslocamento (0 = brilho em volta). */
  shadow: number;
  shadowOffset: number;
  shadowColor: string;
  background: TextBackground;
  backgroundColor: string;
  /** Opacidade do fundo (0–1). */
  backgroundOpacity: number;
};

export type ClipText = {
  content: string;
  style: TextStyle;
  /** Máquina de escrever: as letras aparecem uma a uma em N segundos (0 = desligado). */
  typewriter: number;
};

/** Ajustes de cor: 0 = sem mudança (frações, ex.: contraste 0,2 = +20%). */
export type ClipColor = { brightness: number; contrast: number; saturation: number; temperature: number; sepia: number };

export type TransitionType = "dissolve" | "fade-black" | "wipe-left" | "wipe-right" | "wipe-up" | "wipe-down"
  | "push-left" | "push-right" | "push-up" | "push-down" | "circle-open" | "circle-close"
  | "zoom-in" | "zoom-out" | "flip-x" | "flip-y" | "pixelate";
export type ClipTransition = { type: TransitionType; duration: number };

export type ClipPlacement = { x: number; y: number; scale: number; rotation: number };

export type AnimationType = "fade" | "zoom-in" | "zoom-out" | "pop" | "slide-left" | "slide-right" | "slide-up" | "slide-down";

export type ClipAnimation = { type: AnimationType; duration: number };

/** Encaixar (inteira), preencher (corta as sobras) ou esticar até as bordas: na largura, na altura ou nas duas (deforma). */
export type ClipFit = "contain" | "cover" | "stretch" | "stretch-x" | "stretch-y";

export type MotionPreset = "none" | "zoom-in" | "zoom-out" | "pan-right" | "pan-left" | "pan-down" | "pan-up" | "custom";

/** Um quadro do movimento: zoom (1 = sem zoom) e deslocamento do centro em fração do quadro. */
export type MotionFrame = { scale: number; x: number; y: number };

export type ClipMotion = {
  preset: MotionPreset;
  /** Quanto de zoom o preset usa (0,15 = 15%). */
  intensity: number;
  /** Curva suave no começo e no fim. */
  smooth: boolean;
  from: MotionFrame;
  to: MotionFrame;
};

/** Ajustes de som de um clipe. */
export type ClipAudio = Pick<TimelineClip, "volume" | "fadeIn" | "fadeOut">;

/** Parte do clipe que muda ao mover ou aparar. */
export type ClipGeometry = Pick<TimelineClip, "start" | "duration" | "inPoint">;

/** Uma legenda: texto puro (pode ter quebras de linha) entre `start` e `end`, em segundos da timeline. */
export type Caption = {
  id: string; start: number; end: number; text: string;
  /** Posição própria (arrastada só esta): centro do bloco em frações do quadro. Ausente = a do estilo. */
  x?: number; y?: number;
  /** Quando cada palavra começa, em segundos a partir do início da legenda (medido na transcrição). Ausente = estimado. */
  words?: number[];
};

/** Aparência das legendas no preview (e, no futuro, na exportação). */
export type CaptionStyle = {
  visible: boolean;
  /** Altura da letra em % da altura do vídeo. */
  size: number;
  /** "custom" = arrastada no preview: centro do bloco em (x, y), frações do quadro. */
  position: "bottom" | "middle" | "top" | "custom";
  x?: number;
  y?: number;
  background: boolean;
  /** "full" = a legenda inteira; "words" = poucas palavras por vez, no ritmo da fala. */
  mode: CaptionMode;
  /** Quantas palavras aparecem juntas no modo "words" (1–5). */
  wordsPerGroup: number;
  /** Destaque da palavra que está sendo falada. */
  highlight: CaptionHighlight;
  highlightColor: string;
  textColor: string;
  /** Contorno preto em volta das letras. */
  outline: boolean;
  uppercase: boolean;
  weight: "bold" | "black";
  /** Fonte (Segoe UI = a padrão; as do editor com peso fixo, ou uma instalada no computador). */
  font: string;
  /** Como o bloco de texto aparece. */
  animation: CaptionAnimation;
};

export type CaptionMode = "full" | "words";
export type CaptionHighlight = "none" | "color" | "box";
export type CaptionAnimation = "none" | "pop" | "fade" | "rise";

export const DEFAULT_CAPTION_STYLE: CaptionStyle = {
  visible: true, size: 5, position: "bottom", background: false,
  mode: "full", wordsPerGroup: 3, highlight: "none", highlightColor: "#facc15", textColor: "#ffffff",
  outline: true, uppercase: false, weight: "bold", font: "Segoe UI", animation: "none",
};

/** Tudo o que o desfazer/refazer guarda. */
/** Marcador da timeline: um instante com nome e cor. Só ajuda a editar; não entra no vídeo. */
export type Marker = { id: string; time: number; name: string; color: string };

export type TimelineState = { tracks: Track[]; clips: TimelineClip[]; captions: Caption[]; markers?: Marker[] };

/** Ajuste do recorte da IA: borda −1 (mais folgada) a 1 (mais apertada); fill = preencher falhas internas (olhos). */
export type ClipMatte = { edge: number; fill: boolean };
