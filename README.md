# Social Video Editor

Editor de vídeo para computador, feito para Shorts, Reels, TikTok e YouTube. Tudo roda no seu computador: suas mídias não são enviadas para nenhum servidor, e os arquivos originais nunca são alterados.

Versão atual: **0.3.0**, testada no Windows 11.

## Instalar no Windows

### 1. Instale o editor

Baixe o arquivo que termina em `-setup.exe` na página de [Releases](https://github.com/social-nexus/social-video-editor/releases) e abra.

O instalador ainda não tem assinatura digital, então o Windows pode mostrar o aviso "O Windows protegeu o computador". Baixe somente da página acima.

### 2. Instale o FFmpeg

O editor usa o [FFmpeg](https://ffmpeg.org) para exportar o vídeo e fazer miniaturas. Ele é gratuito e **não vem no instalador**. No PowerShell, rode:

```powershell
winget install Gyan.FFmpeg
```

Depois feche e abra o editor de novo. Para conferir, vá em **Configurações → FFmpeg**: a tela diz se a versão instalada serve. Se ela disser que sim, você não precisa atualizar o FFmpeg, mesmo que saia uma versão mais nova.

Se preferir baixar à mão, pegue a versão *essentials* ou *full* em [gyan.dev](https://www.gyan.dev/ffmpeg/builds/), extraia a pasta e escolha o `ffmpeg.exe` em **Configurações → FFmpeg**. Deixe o `ffprobe.exe` na mesma pasta.

## O que dá para fazer

- **Timeline:** várias trilhas, seleção de vários clipes, grupos, marcadores, dividir, aparar, duplicar, edição em cascata (ímã), desfazer e refazer.
- **Corte de silêncio:** acha as pausas da fala e mostra a prévia antes de cortar.
- **Montagem automática:** imagens e vídeos entram no tempo certo da narração pelo nome do arquivo (por exemplo, `00-00-05-500.jpg` entra em 5,5 s).
- **Áudio:** melhorar voz em um clique, mixagem por trilha, fades, música que abaixa com a voz, gravação de narração e separação do áudio do vídeo.
- **Legendas:** cria legendas a partir da fala com IA, no seu computador, para você revisar. Também importa SRT e VTT, com estilos prontos e destaque palavra por palavra.
- **Textos:** modelos prontos, 17 fontes incluídas e efeitos contínuos.
- **Imagem:** corte, esticar, velocidade, correção de cor, LUT `.cube`, desfoque, modos de mesclagem, fundo verde (chroma key), remoção de fundo com IA e sobreposições com PNG, GIF ou logo.
- **Movimento:** keyframes com curvas de movimento, transições, animações de entrada e saída, zoom e panorâmica em imagens.
- **Preview:** edição direta na tela, guias, zoom, tela cheia e janela separada.
- **Exportação:** MP4 (H.264 + AAC) pela placa de vídeo ou pelo processador, com resolução, quadros por segundo e qualidade à escolha, legendas gravadas no vídeo e volume normalizado em −14 LUFS. Também exporta a timeline em XML e EDL, para continuar em outro editor.
- **Assistente de IA:** um agente como o Claude Code edita o projeto a partir dos seus pedidos. Veja [abaixo](#assistente-de-ia).
- **Segurança:** salvamento automático com recuperação do projeto.

Formatos de vídeo: 9:16, 16:9, 1:1, 4:5 e 3:4.

## Limitações desta versão

- A exportação pela placa de vídeo foi testada só em NVIDIA. Se a placa falhar, a exportação recomeça no processador.
- As legendas da fala precisam de placa de vídeo e baixam um modelo de IA de 565 MB na primeira vez, se você aprovar. Depois funcionam sem internet.
- O projeto `.sveproj` guarda a lista das mídias, não os arquivos. Não apague os originais.
- macOS e Linux ainda não foram testados e não têm instalador.

O que vem a seguir está no [roadmap](docs/ROADMAP.md).

## Assistente de IA

Um agente como o Claude Code pode editar o projeto aberto a partir dos seus pedidos, seguir o estilo de um vídeo de referência, cortar silêncios e criar legendas da fala. Vem desligado, e salvar e exportar pedem a sua aprovação. Como ligar, usar e desfazer a ligação: [manual do Assistente](docs/ASSISTENTE.md).

## Comunidade

Dúvidas, ideias e problemas: [Discord da Social Nexus](https://discord.gg/nEjHQzgz3d).

## Para desenvolvedores

Feito com Tauri 2, React, TypeScript, Rust e FFmpeg. As instruções para rodar e gerar o instalador estão em [apps/desktop](apps/desktop/README.md), e a visão geral do código, em [Arquitetura](docs/ARCHITECTURE.md).

## Licença

Copyright © 2026 Social Nexus. Todos os direitos reservados. O aplicativo é gratuito para uso pessoal e comercial, e os vídeos que você criar são seus. Copiar, modificar ou redistribuir o código ou o aplicativo precisa de autorização. Veja a [licença completa](LICENSE.md).

As licenças das fontes e bibliotecas usadas estão em [THIRD_PARTY.md](THIRD_PARTY.md).
