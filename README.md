# Social Video Editor

Editor de vídeo para computador, feito para Shorts, Reels, TikTok e YouTube. Tudo roda no seu computador: suas mídias não são enviadas para nenhum servidor, e os arquivos originais nunca são alterados.

Versão atual: **0.2.0**, testada no Windows 11.

## Instalar no Windows

### 1. Instale o editor

Baixe o arquivo que termina em `-setup.exe` na página de [Releases](https://github.com/social-nexus/social-video-editor/releases) e abra.

O instalador ainda não tem assinatura digital, então o Windows pode mostrar o aviso "O Windows protegeu o computador". Baixe somente da página acima.

### 2. Instale o FFmpeg

O editor usa o [FFmpeg](https://ffmpeg.org) para exportar o vídeo e fazer miniaturas. Ele é gratuito e **não vem no instalador**. No PowerShell, rode:

```powershell
winget install Gyan.FFmpeg
```

Depois feche e abra o editor de novo. Para conferir, vá em **Configurações → FFmpeg → Testar**.

Se preferir baixar à mão, pegue a versão *essentials* ou *full* em [gyan.dev](https://www.gyan.dev/ffmpeg/builds/), extraia a pasta e escolha o `ffmpeg.exe` em **Configurações → FFmpeg**. Deixe o `ffprobe.exe` na mesma pasta.

## O que dá para fazer

- **Timeline:** várias trilhas, dividir, aparar, duplicar, edição em cascata (ímã), desfazer e refazer.
- **Montagem automática:** imagens e vídeos entram no tempo certo da narração pelo nome do arquivo (por exemplo, `00-00-05-500.jpg` entra em 5,5 s).
- **Áudio:** mixagem por trilha, fades, música que abaixa com a voz, gravação de narração e separação do áudio do vídeo.
- **Legendas:** importa SRT e VTT, com estilos prontos e destaque palavra por palavra.
- **Textos:** modelos prontos, 17 fontes incluídas e efeitos contínuos.
- **Imagem:** corte, esticar, velocidade, correção de cor, fundo verde (chroma key), remoção de fundo com IA e sobreposições com PNG, GIF ou logo.
- **Movimento:** transições, animações de entrada e saída, zoom e panorâmica em imagens.
- **Preview:** edição direta na tela, guias, zoom, tela cheia e janela separada.
- **Exportação:** MP4 (H.264 + AAC), com resolução, quadros por segundo e qualidade à escolha, legendas gravadas no vídeo e volume normalizado em −14 LUFS.
- **Segurança:** salvamento automático com recuperação do projeto.

Formatos de vídeo: 9:16, 16:9, 1:1, 4:5 e 3:4.

## Limitações desta versão

- A exportação usa só o processador; a placa de vídeo ainda não é usada.
- O projeto `.sveproj` guarda a lista das mídias, não os arquivos. Não apague os originais.
- macOS e Linux ainda não foram testados e não têm instalador.

O que vem a seguir está no [roadmap](docs/ROADMAP.md).

## Assistente de IA (próxima versão)

Um agente como o Claude Code pode editar o projeto aberto a partir dos seus pedidos, seguir o estilo de um vídeo de referência e cortar silêncios. Vem desligado, e salvar e exportar pedem a sua aprovação. Como ligar, usar e desfazer a ligação: [manual do Assistente](docs/ASSISTENTE.md).

## Comunidade

Dúvidas, ideias e problemas: [Discord da Social Nexus](https://discord.gg/nEjHQzgz3d).

## Para desenvolvedores

Feito com Tauri 2, React, TypeScript, Rust e FFmpeg. As instruções para rodar e gerar o instalador estão em [apps/desktop](apps/desktop/README.md), e a visão geral do código, em [Arquitetura](docs/ARCHITECTURE.md).

## Licença

Copyright © 2026 Social Nexus. Todos os direitos reservados. O aplicativo é gratuito para uso pessoal e comercial, e os vídeos que você criar são seus. Copiar, modificar ou redistribuir o código ou o aplicativo precisa de autorização. Veja a [licença completa](LICENSE.md).

As licenças das fontes e bibliotecas usadas estão em [THIRD_PARTY.md](THIRD_PARTY.md).
