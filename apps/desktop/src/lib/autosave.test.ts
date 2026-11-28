import { describe, expect, it } from "vitest";
import { newAutosaveId, readRecovery, withAutosaveMeta } from "./autosave";

describe("cópia de segurança", () => {
  it("guarda de onde veio o projeto e lê de volta", () => {
    const snapshot = withAutosaveMeta({ format: "sveproj", schemaVersion: 1, projectName: "Vídeo", clips: [1, 2, 3] },
      { originalPath: "D:/p/Vídeo.sveproj", savedAt: 1000, projectName: "Vídeo" });
    expect(readRecovery("x", "C:/a/x.sveproj", 5, JSON.stringify(snapshot)))
      .toEqual({ id: "x", path: "C:/a/x.sveproj", name: "Vídeo", savedAt: 1000, originalPath: "D:/p/Vídeo.sveproj", clips: 3 });
  });
  it("projeto nunca salvo e arquivo estragado", () => {
    const snapshot = withAutosaveMeta({ format: "sveproj", projectName: "" }, { originalPath: null, savedAt: 7, projectName: "" });
    expect(readRecovery("y", "p", 9, JSON.stringify(snapshot))).toMatchObject({ name: "Projeto sem título", originalPath: null, clips: 0 });
    expect(readRecovery("z", "p", 9, "{quebrado")).toBeNull();
    expect(readRecovery("z", "p", 9, JSON.stringify({ format: "outro" }))).toBeNull();
  });
  it("id aceito pelo Rust", () => {
    expect(newAutosaveId()).toMatch(/^[A-Za-z0-9-]{1,64}$/);
  });
});
