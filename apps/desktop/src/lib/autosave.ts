/**
 * Cópia de segurança: o projeto aberto é gravado sozinho, alguns segundos depois de cada mudança,
 * numa pasta do app (o arquivo do projeto não é tocado). Se o editor fechar sem salvar, a tela
 * inicial oferece recuperar.
 */
export const AUTOSAVE_DELAY_MS = 3000;

/** Dados extras gravados junto com o projeto na cópia. */
export type AutosaveMeta = { originalPath: string | null; savedAt: number; projectName: string };

export type Recovery = { id: string; path: string; name: string; savedAt: number; originalPath: string | null; clips: number };

/** Projeto + informações da cópia (o arquivo continua abrindo como um projeto normal). */
export function withAutosaveMeta<T extends object>(snapshot: T, meta: AutosaveMeta): T & { autosave: AutosaveMeta } {
  return { ...snapshot, autosave: meta };
}

/** Lê o resumo de uma cópia (null se o arquivo estiver estragado). */
export function readRecovery(id: string, path: string, modifiedMs: number, contents: string): Recovery | null {
  try {
    const data = JSON.parse(contents);
    if (data?.format !== "sveproj") return null;
    const meta = data.autosave ?? {};
    return {
      id, path,
      name: [meta.projectName, data.projectName].find((name) => typeof name === "string" && name.trim()) ?? "Projeto sem título",
      savedAt: Number.isFinite(meta.savedAt) ? meta.savedAt : modifiedMs,
      originalPath: typeof meta.originalPath === "string" ? meta.originalPath : null,
      clips: Array.isArray(data.clips) ? data.clips.length : 0,
    };
  } catch { return null; }
}

/** Identificador novo de cópia (só letras, números e hífen, como o Rust exige). */
export const newAutosaveId = () => crypto.randomUUID();
