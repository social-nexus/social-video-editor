# Aplicação desktop — Social Video Editor

Para instalar e usar o editor, veja o [README principal](../../README.md). Esta página é para quem vai mexer no código.

## Requisitos

- Node.js 20 ou superior e npm.
- Rust estável.
- Os [pré-requisitos do Tauri 2](https://tauri.app/start/prerequisites/) do seu sistema.
- FFmpeg e FFprobe no PATH, para miniaturas e exportação.

## Rodar

Na raiz do repositório:

```bash
npm install
npm run dev
```

A primeira execução compila todo o Rust e leva alguns minutos.

## Testar

Testes da interface e das regras de edição, na raiz do repositório:

```bash
npm test
```

Testes do Rust, em `apps/desktop/src-tauri`:

```bash
cargo test
```

## Gerar o instalador

Em `apps/desktop`:

```bash
npx tauri build
```

No Windows, os arquivos saem em `src-tauri/target/release/bundle/nsis` (`.exe`) e `src-tauri/target/release/bundle/msi` (`.msi`).

## Onde fica cada coisa

- `src/App.tsx`: estado do projeto e ações.
- `src/components`: painéis, timeline, preview e janelas.
- `src/lib`: regras de edição, com testes ao lado. O `render.ts` monta o plano da exportação.
- `src-tauri/src`: arquivos, FFmpeg e fontes.

O preview e a exportação precisam dar o mesmo resultado: um efeito novo entra nos dois.
