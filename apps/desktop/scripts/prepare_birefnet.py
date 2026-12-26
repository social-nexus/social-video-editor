"""
Adapta o BiRefNet lite (ONNX) para rodar na placa de vídeo pelo navegador (WebGPU).

Duas partes do modelo original não rodam assim (o resultado de cada troca é o mesmo, e os pesos não mudam):
- Cortar a imagem em até 1024 ladrilhos com Split + Unsqueeze + Concat passa do limite de 16 blocos de memória por
  passo da WebGPU. Vira Reshape + Transpose + Reshape.
- As 20 convoluções deformáveis montam tabelas de quase 1 GB no processador (GatherND) e estouram a memória.
  Viram GridSample (leitura bilinear com zero fora da imagem), uma linha do kernel por vez.

Origem: https://huggingface.co/onnx-community/BiRefNet_lite-ONNX (licença MIT)
        revisão de15b22ba131738a16dff04aab8bdf8dc32e3ac1, arquivo onnx/model_fp16.onnx
Uso:    python scripts/prepare_birefnet.py model_fp16.onnx public/models/birefnet-lite.onnx
"""
import hashlib
import struct
import sys

SOURCE_SHA256 = "d39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402"
IMAGE = "/decoder/Gather_output_0"  # a imagem de entrada, sem o lote: [3, 1024, 1024]
TILES = {"/decoder/Concat": 32, "/decoder/Concat_7": 16, "/decoder/Concat_14": 8, "/decoder/Concat_21": 4}


def read_varint(data, i):
    result = shift = 0
    while True:
        byte = data[i]
        i += 1
        result |= (byte & 127) << shift
        shift += 7
        if byte < 128:
            return result, i


def varint(value):
    out = bytearray()
    while value > 127:
        out.append(value & 127 | 128)
        value >>= 7
    out.append(value)
    return bytes(out)


def fields(data):
    """Campos de uma mensagem protobuf: (número, valor, bytes inteiros do campo)."""
    i = 0
    while i < len(data):
        start = i
        key, i = read_varint(data, i)
        kind = key & 7
        if kind == 0:
            value, i = read_varint(data, i)
        else:
            size = {1: 8, 5: 4}.get(kind)
            if size is None:
                size, i = read_varint(data, i)
            value = data[i:i + size]
            i += size
        yield key >> 3, value, data[start:i]


def field(number, value):
    if isinstance(value, int):
        return varint(number << 3) + varint(value)
    value = value.encode() if isinstance(value, str) else bytes(value)
    return varint(number << 3 | 2) + varint(len(value)) + value


def node(op, name, inputs, output, attributes=b""):
    body = b"".join(field(1, x) for x in inputs) + field(2, output) + field(3, name) + field(4, op) + attributes
    return field(1, body)


def shape(name, values):
    return field(5, field(1, len(values)) + field(2, 7) + field(8, name) + field(9, struct.pack(f"<{len(values)}q", *values)))


def describe(body):
    text = {1: [], 2: [], 3: [], 4: []}
    for number, value, _ in fields(body):
        if number in text:
            text[number].append(bytes(value).decode())
    return text[1], text[2], "".join(text[3]), "".join(text[4])


def tensor(data):
    """(nome, tipo, dimensões, bytes) de um tensor."""
    name, kind, dims, raw = "", 0, [], b""
    for number, value, _ in fields(data):
        if number == 1:
            i = 0
            if isinstance(value, int):
                dims.append(value)
            else:
                while i < len(value):
                    dim, i = read_varint(value, i)
                    dims.append(dim)
        elif number == 2:
            kind = value
        elif number == 8:
            name = bytes(value).decode()
        elif number == 9:
            raw = value
    return name, kind, dims, raw


def constant(name, kind, dims, raw):
    return field(5, field(1, b"".join(varint(d) for d in dims)) + field(2, kind) + field(8, name) + field(9, raw))


def floats(name, dims, values):
    return constant(name, 1, dims, struct.pack(f"<{len(values)}f", *values))


def attribute(name, value):
    if isinstance(value, int):
        return field(5, field(1, name) + field(3, value) + field(20, 2))
    if isinstance(value, str):
        return field(5, field(1, name) + field(4, value) + field(20, 3))
    return field(5, field(1, name) + b"".join(field(8, v) for v in value) + field(20, 7))


FLOAT, FLOAT16 = 1, 10


def deformable(prefix, image, offsets, mask, weight, base, pad, output):
    """Nós que fazem a convolução deformável [prefix] com GridSample, uma linha do kernel por vez."""
    (_, kind, (out, channels, k, k2), weights), (_, base_kind, base_dims, base_raw) = weight, base
    side = base_dims[-1]
    assert kind == base_kind == FLOAT16 and k == k2 and base_dims == [1, 1, k * k, 2, side, side], prefix
    # Posições de partida: ponto da saída + lugar no kernel (com a borda de zeros), primeiro y e depois x.
    grid = memoryview(bytes(base_raw)).cast("H")
    half = lambda i: struct.unpack("<e", struct.pack("<H", grid[i]))[0]
    for n in range(k * k):
        for h, w in ((0, 0), (0, side - 1), (side - 1, 0), (side // 2, 3)):
            at = (n * 2 * side + h) * side + w
            assert half(at) - pad == h + n // k - k // 2 and half(at + side * side) - pad == w + n % k - k // 2, prefix
    scale = 2 / (side - 1)
    shifts = [(n % k if axis == 0 else n // k) - k // 2 for n in range(k * k) for axis in (0, 1)]
    p = lambda text: f"{prefix}/{text}"
    parts = [
        constant(p("swap"), 7, [2 * k * k], struct.pack(f"<{2 * k * k}q", *[i ^ 1 for i in range(2 * k * k)])),
        floats(p("scale"), [1], [scale]), floats(p("shift"), [1, 2 * k * k, 1, 1], [v * scale for v in shifts]),
        shape(p("axis"), [1]), shape(p("s_offset"), [k, 2, side, side]), shape(p("s_grid"), [1, side, k * side, 2]),
        shape(p("s_tiles"), [channels, side, k, side]), shape(p("s_flat"), [1, channels * k, side, side]),
        node("Gather", p("n_swap"), [offsets, p("swap")], p("xy"), attribute("axis", 1)),
        node("Cast", p("n_xy32"), [p("xy")], p("xy32"), attribute("to", FLOAT)),
        node("Mul", p("n_scaled"), [p("xy32"), p("scale")], p("scaled")),
        node("Add", p("n_moved"), [p("scaled"), p("shift")], p("moved")),
        node("Cast", p("n_image"), [image], p("image32"), attribute("to", FLOAT)),
    ]
    size = 2 * k
    for row in range(k):
        r = lambda text: f"{prefix}/{text}_{row}"
        row_weights = b"".join(bytes(weights[(o * channels + c) * k * k * 2 + row * size:][:size]) for o in range(out) for c in range(channels))
        parts += [
            constant(r("w"), FLOAT16, [out, channels * k, 1, 1], row_weights),
            shape(r("from2"), [2 * k * row]), shape(r("to2"), [2 * k * (row + 1)]), shape(r("from"), [k * row]), shape(r("to"), [k * (row + 1)]),
            node("Slice", r("n_o"), [p("moved"), r("from2"), r("to2"), p("axis")], r("o")),
            node("Reshape", r("n_o4"), [r("o"), p("s_offset")], r("o4")),
            node("Transpose", r("n_ot"), [r("o4")], r("ot"), attribute("perm", [2, 0, 3, 1])),
            node("Add", r("n_at"), [r("ot"), f"tiles/grid_{side}"], r("at")),
            node("Reshape", r("n_grid"), [r("at"), p("s_grid")], r("grid")),
            node("GridSample", r("n_read"), [p("image32"), r("grid")], r("read"),
                 attribute("align_corners", 1) + attribute("mode", "bilinear") + attribute("padding_mode", "zeros")),
            node("Cast", r("n_read16"), [r("read")], r("read16"), attribute("to", FLOAT16)),
            node("Reshape", r("n_tiles"), [r("read16"), p("s_tiles")], r("tiles")),
            node("Transpose", r("n_tt"), [r("tiles")], r("tt"), attribute("perm", [0, 2, 1, 3])),
            node("Slice", r("n_m"), [mask, r("from"), r("to"), p("axis")], r("m")),
            node("Mul", r("n_tm"), [r("tt"), r("m")], r("tm")),
            node("Reshape", r("n_flat"), [r("tm"), p("s_flat")], r("flat")),
            node("Conv", r("n_conv"), [r("flat"), r("w")], output if k == 1 else r("conv"), attribute("kernel_shape", [1, 1])),
        ]
        if row:
            parts.append(node("Add", r("n_sum"), [r("conv"), p("conv_0") if row == 1 else p(f"sum_{row - 1}")], output if row == k - 1 else r("sum")))
    return parts


def convert_graph(graph):
    items = [(number, raw, describe(value) if number == 1 else None, value) for number, value, raw in fields(graph)]
    by_name = {info[2]: (i, info) for i, (_, _, info, _) in enumerate(items) if info}
    producer = {out: i for i, (_, _, info, _) in enumerate(items) if info for out in info[1]}
    constants = {}
    for number, _, info, value in items:
        if number == 5:
            found = tensor(value)
            constants[found[0]] = found
        elif info and info[3] == "Constant":
            attr = next(v for n, v, _ in fields(value) if n == 5)
            constants[info[1][0]] = tensor(next(v for n, v, _ in fields(attr) if n == 5))

    replaced, grids = {}, set()
    for name, grid in TILES.items():
        i, (inputs, outputs, _, _) = by_name[name]
        side = 1024 // grid
        assert len(inputs) == grid * grid, name
        for n, tile in enumerate(inputs):
            _, _, unsqueeze, _ = items[producer[tile]]
            _, _, rows, _ = items[producer[unsqueeze[0][0]]]
            _, _, columns, _ = items[producer[rows[0][0]]]
            assert columns[0][0] == IMAGE and columns[3] == rows[3] == "Split", name
            assert columns[1].index(rows[0][0]) == n // grid and rows[1].index(unsqueeze[0][0]) == n % grid, name
        replaced[i] = [
            shape(f"{name}/tiles_a", [3, grid, side, grid, side]), shape(f"{name}/tiles_b", [1, 3 * grid * grid, side, side]),
            node("Reshape", f"{name}/a", [IMAGE, f"{name}/tiles_a"], f"{name}/a_out"),
            node("Transpose", f"{name}/t", [f"{name}/a_out"], f"{name}/t_out", attribute("perm", [3, 1, 0, 2, 4])),
            node("Reshape", f"{name}/b", [f"{name}/t_out", f"{name}/tiles_b"], outputs[0]),
        ]

    for name, (i, (inputs, outputs, _, _)) in by_name.items():
        if not name.endswith("/atrous_conv/Conv"):
            continue
        prefix = name[:-len("/Conv")]
        info = lambda suffix: by_name[f"{prefix}/{suffix}"][1]
        offsets, mask = info("Reshape")[0][0], info("Mul")[1][0]
        assert offsets == info("offset_conv/Conv")[1][0], prefix
        base = next(constants[x] for x in info("Add")[0] if x in constants)
        pads = struct.unpack("<8q", constants[info("Pad")[0][1]][3])
        side = base[2][-1]
        replaced[i] = deformable(prefix, info("Pad")[0][0], offsets, mask, constants[inputs[1]], base, pads[2], outputs[0])
        if side not in grids:
            grids.add(side)
            axis = [2 * v / (side - 1) - 1 for v in range(side)]
            replaced[i].insert(0, floats(f"tiles/grid_{side}", [side, 1, side, 2], [v for y in axis for x in axis for v in (x, y)]))
    assert len(replaced) == len(TILES) + 20

    # Campos na ordem original, com os trechos novos no lugar; depois sai tudo o que ninguém mais usa.
    parts = [part for i, (_, raw, _, _) in enumerate(items) for part in replaced.get(i, [raw])]
    entries = []
    for part in parts:
        number, value, _ = next(fields(memoryview(bytes(part)) if isinstance(part, bytes) else part))
        info = describe(value) if number == 1 else None
        name = tensor(value)[0] if number == 5 else bytes(next(v for n, v, _ in fields(value) if n == 1)).decode() if number == 12 else ""
        entries.append((number, part, info, name))
    needed = {name for number, _, _, name in entries if number == 12}
    kept = []
    for number, part, info, name in reversed(entries):
        if number == 1:
            if not needed & set(info[1]):
                continue
            needed |= set(info[0])
        kept.append((number, part, name))
    return b"".join(bytes(part) for number, part, name in reversed(kept) if (number != 5 or name in needed) and number != 13)


def main(source, target):
    with open(source, "rb") as file:
        data = file.read()
    assert hashlib.sha256(data).hexdigest() == SOURCE_SHA256, "arquivo de origem diferente do esperado"
    model = b"".join(field(7, convert_graph(value)) if number == 7 else bytes(raw) for number, value, raw in fields(memoryview(data)))
    with open(target, "wb") as file:
        file.write(model)
    print(len(model), hashlib.sha256(model).hexdigest())


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
