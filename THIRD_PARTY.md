# Componentes de terceiros

O Social Video Editor usa os componentes abaixo. Cada um continua sob a própria licença.

## FFmpeg

O FFmpeg **não é distribuído com o editor**: a pessoa instala por conta própria, e o editor o executa como um programa separado. A licença depende da versão instalada; as que têm o codificador libx264, necessário para exportar, são GPL. Veja [ffmpeg.org/legal](https://ffmpeg.org/legal.html).

## Fontes incluídas

| Fonte | Licença |
|---|---|
| Anton | [SIL OFL 1.1](apps/desktop/public/fonts/anton/OFL.txt) |
| Bangers | [SIL OFL 1.1](apps/desktop/public/fonts/bangers/OFL.txt) |
| Bebas Neue | [SIL OFL 1.1](apps/desktop/public/fonts/bebasneue/OFL.txt) |
| Caveat | [SIL OFL 1.1](apps/desktop/public/fonts/caveat/OFL.txt) |
| Dancing Script | [SIL OFL 1.1](apps/desktop/public/fonts/dancingscript/OFL.txt) |
| Inter | [SIL OFL 1.1](apps/desktop/public/fonts/inter/OFL.txt) |
| Lobster | [SIL OFL 1.1](apps/desktop/public/fonts/lobster/OFL.txt) |
| Luckiest Guy | [Apache 2.0](apps/desktop/public/fonts/luckiestguy/LICENSE.txt) |
| Montserrat | [SIL OFL 1.1](apps/desktop/public/fonts/montserrat/OFL.txt) |
| Oswald | [SIL OFL 1.1](apps/desktop/public/fonts/oswald/OFL.txt) |
| Pacifico | [SIL OFL 1.1](apps/desktop/public/fonts/pacifico/OFL.txt) |
| Permanent Marker | [Apache 2.0](apps/desktop/public/fonts/permanentmarker/LICENSE.txt) |
| Playfair Display | [SIL OFL 1.1](apps/desktop/public/fonts/playfairdisplay/OFL.txt) |
| Poppins | [SIL OFL 1.1](apps/desktop/public/fonts/poppins/OFL.txt) |
| Press Start 2P | [SIL OFL 1.1](apps/desktop/public/fonts/pressstart2p/OFL.txt) |
| Righteous | [SIL OFL 1.1](apps/desktop/public/fonts/righteous/OFL.txt) |
| Roboto | [SIL OFL 1.1](apps/desktop/public/fonts/roboto/OFL.txt) |

## Bibliotecas da interface

| Biblioteca | Licença |
|---|---|
| React e React DOM | MIT |
| Lucide (ícones) | ISC |
| Tauri API e plugin de diálogos | MIT ou Apache 2.0 |
| ONNX Runtime Web (motor da IA) | MIT |

## Modelo de IA incluído

A remoção de fundo usa o [BiRefNet lite](https://huggingface.co/ZhengPeng7/BiRefNet_lite) (licença MIT, de ZhengPeng7), na versão ONNX publicada por [onnx-community](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX). O arquivo foi adaptado para rodar em WebGPU pelo script [prepare_birefnet.py](apps/desktop/scripts/prepare_birefnet.py), sem alterar os pesos do modelo.

## Modelo de IA baixado a pedido

As legendas automáticas usam o [Whisper large-v3-turbo](https://huggingface.co/openai/whisper-large-v3-turbo) (licença MIT, da OpenAI), na versão ONNX publicada por [onnx-community](https://huggingface.co/onnx-community/whisper-large-v3-turbo_timestamped). Ele não vem no instalador: o aplicativo baixa uma vez, quando a pessoa pede.

## Bibliotecas Rust

As principais são Tauri, tauri-plugin-dialog, serde e serde_json, todas sob MIT ou Apache 2.0. A lista completa, com versões, está em [Cargo.lock](apps/desktop/src-tauri/Cargo.lock).

As demais dependências da versão para Windows usam licenças permissivas (MIT, Apache 2.0, BSD, Zlib, Unicode e semelhantes), exceto estas, sob MPL 2.0 e usadas sem modificação:

| Biblioteca | Código-fonte |
|---|---|
| cssparser e cssparser-macros | <https://github.com/servo/rust-cssparser> |
| dtoa-short | <https://github.com/upsuper/dtoa-short> |
| option-ext | <https://github.com/soc/option-ext> |
| selectors | <https://github.com/servo/stylo> |
