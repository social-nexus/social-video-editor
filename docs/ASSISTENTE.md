# Assistente de IA: manual de uso

O Assistente deixa um agente de IA que você já usa (Claude Code, Claude Desktop, Codex, Cursor e outros que aceitam MCP) editar o projeto aberto no Social Video Editor. Você pede por conversa, vê as mudanças na tela e faz a revisão final.

> Disponível a partir da versão 0.3.0.

## Ligar

### 1. No editor

Abra **Configurações → Assistente** e marque **Deixar um agente de IA editar**. A opção vem desligada e o editor lembra a sua escolha.

### 2. No agente (só uma vez)

A mesma tela mostra o comando e a configuração já com o caminho do programa no seu computador. Copie de lá.

**Claude Code:** rode o comando no PowerShell. Com a instalação padrão, ele fica assim:

```powershell
claude mcp add --scope user social-video-editor "--" "$env:LOCALAPPDATA\Social Video Editor\social-video-editor.exe" --mcp
```

**Claude Desktop, Cursor e outros:** ponha no arquivo de configuração de MCP do agente o texto que aparece na tela.

Depois abra uma conversa nova no agente. Com o editor aberto, teste com um pedido simples: "veja o que está aberto no Social Video Editor".

## O que pedir

- **Montar:** "monte um vídeo com as mídias da pasta D:\Videos\viagem".
- **Seguir uma referência:** "use D:\Videos\referencia.mp4 como referência e monte um vídeo nesse estilo com as mídias da pasta D:\Videos\viagem". O vídeo de referência precisa estar salvo no computador. O agente vê os cortes, o ritmo e as imagens, mas não ouve o som.
- **Cortar silêncio:** "corte os silêncios da narração, mas mantenha a pausa antes do final". Confira o resultado ouvindo.
- **Legendar a fala:** "crie legendas curtas a partir da narração e corrija os nomes". A transcrição roda no seu computador. Na primeira vez, o editor pede a sua aprovação para baixar o modelo de IA (565 MB). Peça as legendas depois dos cortes e confira o texto: nomes próprios costumam sair errados.
- **Ajustar:** "coloque um título grande nos 3 primeiros segundos" ou "deixe a música mais baixa".

## O que fica sob o seu controle

- **Ctrl+Z** desfaz as mudanças do agente na timeline, uma por vez.
- Salvar, exportar e mudar o formato de um projeto com clipes só acontecem se você aprovar na tela.
- Trilhas travadas não são alteradas, e os arquivos originais nunca mudam.
- O botão **Assistente ligado**, na barra de cima, mostra o que o agente fez, permite cancelar uma transcrição e desligar.

## Privacidade

O editor não envia nada para a internet por causa do Assistente, e só programas deste computador conseguem usá-lo. Mas o que o agente lê (nomes de arquivos, textos, legendas, a transcrição da fala e as imagens que ele pedir para ver) vai para a empresa que faz o agente.

## Desligar ou desfazer a ligação

**Só desligar:** desmarque a opção em **Configurações → Assistente**, ou use **Assistente ligado → Desligar**. O agente deixa de ter acesso ao editor, e você pode ligar de novo quando quiser.

**Desfazer a ligação no Claude Code:**

```powershell
claude mcp remove social-video-editor -s user
```

**Claude Desktop, Cursor e outros:** apague o trecho `social-video-editor` do arquivo de configuração de MCP.

Para ligar de novo, repita o passo 2.

## Se não funcionar

- **O agente diz que o editor não está respondendo:** confira se o editor está aberto e se a opção está marcada.
- **O agente não conhece as ações do editor:** abra uma conversa nova. No Claude Code, `claude mcp get social-video-editor` mostra se a ligação está certa.
- **O agente diz que uma janela está aberta:** feche a janela do editor (Exportar, Cortar silêncio…) e peça de novo.
- **O editor mudou de pasta:** desfaça a ligação e ligue de novo com o caminho novo.
