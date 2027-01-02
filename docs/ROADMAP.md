# Roadmap

Cada etapa deverá produzir algo testável antes de avançar.

## Próximas versões

A ordem pode mudar conforme o uso. Cada item é testado sozinho antes do próximo, e todo efeito precisa sair igual no preview e na exportação.

### 0.3 — Edição rápida

- [x] Selecionar vários clipes: mover, apagar, copiar e duplicar juntos.
- [x] Agrupar e desagrupar clipes.
- [x] Marcadores na timeline, com nome e cor.
- [x] Corte automático de silêncio, com ajuste e prévia antes de aplicar.
- [x] Melhorar voz em um clique: redução de ruído, equalizador e compressor.
- [x] Exportação pela placa de vídeo, com volta automática para o processador.

### 0.4 — Legendas automáticas

- [x] Transcrever a narração com IA, no próprio computador.
- [x] Tempo exato de cada palavra nas legendas palavra por palavra.
- [x] Revisar e corrigir o texto antes de usar.

### 0.5 — Keyframes

- [x] Keyframes de posição, tamanho, rotação e opacidade.
- [x] Keyframes de volume.
- [x] Curvas de movimento prontas e ajustáveis.

### 0.6 — Assistente de IA

- [x] Controle do editor por agentes de IA (MCP), desligado por padrão.
- [x] Cada mudança do agente pode ser desfeita; salvar e exportar pedem aprovação.
- [x] Montagem de um vídeo a partir de instruções, usando a montagem automática.
- [x] Análise de um vídeo de referência pelo agente (cortes, ritmo e imagens), para editar no mesmo estilo.
- [x] Corte de silêncio pelo agente, com prévia das pausas antes de cortar.
- [x] Legendas da fala pelo agente, com a lista de palavras duvidosas para conferir.

### Em avaliação

- Máscaras e estabilização de vídeo.
- Curvas de cor e controle de sombras e realces.
- Detecção de batidas da música.
- Rastreamento de movimento, câmera lenta por optical flow e multicâmera, se houver pedidos.

### Fora dos planos por enquanto

- Plugins OpenFX e VST3, cor ACES e som 5.1: muito trabalho para pouco ganho em vídeos curtos.

## Etapa 0 — Fundação

- [x] Criar repositório independente.
- [x] Registrar princípios e arquitetura inicial.
- [x] Definir módulos e escopo de alto nível.
- [x] Listar as licenças de terceiros ([THIRD_PARTY.md](../THIRD_PARTY.md)).
- [x] Definir a licença do aplicativo ([LICENSE.md](../LICENSE.md)).

## Etapa 1 — Aplicação desktop

- [x] Aplicação Tauri 2 + React + TypeScript.
- [x] Tema Social Nexus, painéis redimensionáveis e tela inicial.
- [x] Criar, abrir e salvar projetos `.sveproj`.
- [x] Importar arquivos e pastas.
- [x] Testar no Windows.
- [ ] Testar no macOS e no Linux.

## Etapa 2 — Timeline

- [x] Várias trilhas e clipes, com altura ajustável.
- [x] Miniaturas e forma de onda.
- [x] Mover, aparar, dividir, duplicar, copiar e colar.
- [x] Edição em cascata (ímã).
- [x] Desfazer e refazer.
- [x] Preview sincronizado, tela cheia e em janela separada.

## Etapa 3 — Montagem automática

- [x] Importação em lote.
- [x] Ler o tempo no nome dos arquivos, inclusive milissegundos.
- [x] Avisos sobre arquivos ignorados e tempos com problema.
- [x] Ajustes manuais.

## Etapa 4 — Áudio e legendas

- [x] Várias trilhas de áudio, mixagem, solo e mudo.
- [x] Volume, fades e música que abaixa com a voz.
- [x] Gravar narração pelo microfone.
- [x] Separar o áudio do vídeo.
- [x] Importar SRT e VTT.
- [x] Estilos, posição e legenda palavra por palavra.

## Etapa 5 — Efeitos e composição

- [x] Escala, posição e rotação no preview.
- [x] Movimento em imagens (Ken Burns).
- [x] Transições e animações de entrada e saída.
- [x] Sobreposições (PNG, GIF, logo) e textos.
- [x] Correção de cor e fundo verde (chroma key).
- [x] Corte, esticar e velocidade.
- [x] LUT `.cube`.
- [x] Desfoque do clipe e fundo desfocado.
- [x] Modos de mesclagem.
- [x] Remoção de fundo com IA (roda no computador, na placa de vídeo).

## Etapa 6 — Renderização

- [x] Exportação com FFmpeg em MP4 (H.264 + AAC).
- [x] Resolução, quadros por segundo e qualidade configuráveis.
- [x] Progresso e cancelamento.
- [x] Exportação XML/EDL.

## Etapa 7 — Desempenho e distribuição

- [x] Salvamento automático e recuperação.
- [x] Instalador para Windows.
- [ ] Proxies para mídias pesadas.
- [ ] Modelos de projeto.
- [ ] Formato personalizado.
- [ ] Atualização automática.

## Proporções de saída

| Proporção | Dimensão de referência |
|---|---:|
| 16:9 | 1920 × 1080 |
| 9:16 | 1080 × 1920 |
| 1:1 | 1080 × 1080 |
| 3:4 | 1080 × 1440 |
| 4:5 | 1080 × 1350 |
| Personalizada (planejada) | Definida pelo usuário |

As dimensões são referências iniciais. A exportação deverá permitir outras resoluções respeitando limites de codec e hardware.