import { useEffect, useState, useSyncExternalStore } from "react";
import { invoke } from "@tauri-apps/api/core";
import { AlertTriangle, Bot, CheckCircle2, Copy, Loader2 } from "lucide-react";
import type { AgentHost, Approval } from "../lib/agentHost";

export const useAgent = (host: AgentHost) => useSyncExternalStore(host.subscribe, host.getSnapshot);

const inTauri = () => "__TAURI_INTERNALS__" in window;
const clock = (at: number) => new Date(at).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

/** Aviso na barra de cima enquanto o Assistente está ligado, com o que ele fez. */
export function AgentBadge({ host, onTurnOff, onSettings }: { host: AgentHost; onTurnOff: () => void; onSettings: () => void }) {
  const { on, log, task } = useAgent(host);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => { if (event instanceof KeyboardEvent ? event.key === "Escape" : !(event.target instanceof Element && event.target.closest(".agent-badge"))) setOpen(false); };
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", close);
    return () => { window.removeEventListener("pointerdown", close); window.removeEventListener("keydown", close); };
  }, [open]);
  if (!on) return null;
  return <div className="agent-badge">
    <button className="button secondary agent-on" aria-expanded={open} title="Um agente de IA pode editar este projeto. Clique para ver o que ele fez ou desligar." onClick={() => setOpen(!open)}>{task ? <><Loader2 size={16} className="spin" /> Assistente trabalhando</> : <><Bot size={16} /> Assistente ligado</>}</button>
    {open && <div className="agent-popover" role="dialog" aria-label="Assistente">
      {task && <div className="agent-task"><span>{task.text}</span><button className="button secondary compact" onClick={task.cancel}>Cancelar</button></div>}
      <b>O que o Assistente fez</b>
      {log.length ? <ul>{log.map((entry) => <li key={entry.id} className={entry.ok ? "" : "bad"}><time>{clock(entry.at)}</time> <span>{entry.text}</span></li>)}</ul>
        : <p>Nada ainda. Peça algo ao seu agente de IA, por exemplo: “monte um vídeo com as fotos desta pasta”.</p>}
      <small>Ctrl+Z desfaz as mudanças dele, uma por vez.</small>
      <div className="agent-popover-foot">
        <button className="button secondary compact" onClick={() => { setOpen(false); onSettings(); }}>Como ligar um agente</button>
        <button className="button primary compact" onClick={() => { setOpen(false); onTurnOff(); }}>Desligar</button>
      </div>
    </div>}
  </div>;
}

/** Pedido do agente que só vale se a pessoa aprovar. */
export function AgentApproval({ approval }: { approval: Approval }) {
  return <div className="modal-backdrop agent-backdrop">
    <div className="modal unsaved-modal" role="alertdialog" aria-modal="true" aria-labelledby="agent-title">
      <div className="unsaved-body">
        <Bot size={22} />
        <div>
          <span className="eyebrow">PEDIDO DO ASSISTENTE</span>
          <h2 id="agent-title">{approval.title}?</h2>
          {approval.lines.map((line) => <p key={line} className="agent-line">{line}</p>)}
          {approval.warning && <p className="export-note warn"><AlertTriangle size={13} /> {approval.warning}</p>}
        </div>
      </div>
      <div className="modal-foot">
        <span />
        <div>
          <button className="button secondary" autoFocus onClick={() => approval.answer(false)}>Não</button>
          <button className="button primary" onClick={() => approval.answer(true)}>{approval.confirm}</button>
        </div>
      </div>
    </div>
  </div>;
}

function Snippet({ label, text, onNotice }: { label: string; text: string; onNotice: (message: string) => void }) {
  return <div className="agent-snippet">
    <span>{label}</span>
    <pre>{text}</pre>
    <button className="button secondary compact" onClick={() => void navigator.clipboard.writeText(text).then(() => onNotice("Copiado."), () => onNotice("Não foi possível copiar. Selecione o texto e use Ctrl+C."))}><Copy size={13} /> Copiar</button>
  </div>;
}

/** Configurações → Assistente. */
export function AgentSettings({ host, wanted, onToggle, onNotice }: { host: AgentHost; wanted: boolean; onToggle: (on: boolean) => void; onNotice: (message: string) => void }) {
  const { on, error } = useAgent(host);
  const [program, setProgram] = useState("social-video-editor.exe");
  useEffect(() => { if (inTauri()) void invoke<string>("agent_program").then(setProgram).catch(() => undefined); }, []);
  const config = JSON.stringify({ mcpServers: { "social-video-editor": { command: program, args: ["--mcp"] } } }, null, 2);
  return <>
    <h3>Assistente de IA</h3>
    <p className="settings-hint">Deixa um agente de IA que você já usa (Claude Code, Claude Desktop, Codex, Cursor…) editar o projeto aberto: montar, cortar, tirar silêncios, criar legendas da fala, pôr textos, ajustar o som.
      Você vê tudo acontecer e o Ctrl+Z desfaz. Salvar e exportar sempre pedem a sua aprovação.</p>
    <label className="settings-row check"><input type="checkbox" checked={wanted} onChange={(event) => onToggle(event.target.checked)} /><span>Deixar um agente de IA editar</span></label>
    {wanted && <div className={`export-ffmpeg ${error ? "bad" : ""}`}>
      {error ? <><AlertTriangle size={14} /> <span>{error}</span></> : on ? <><CheckCircle2 size={14} /> <span>Ligado. Só programas deste computador conseguem usar.</span></> : <><Loader2 size={14} className="spin" /> <span>Ligando…</span></>}
    </div>}
    <h3>Editar com um vídeo de referência</h3>
    <p className="settings-hint">Salve o vídeo de referência no computador e diga ao agente onde ele está, junto com as suas mídias. Por exemplo: “use D:\Videos\referencia.mp4 como referência e monte um vídeo nesse estilo com as mídias da pasta D:\Videos\minhas”.
      Ele vê os cortes, o ritmo e as imagens (não ouve o som), faz a primeira versão e você revisa aqui.</p>
    <h3>Como ligar o seu agente</h3>
    <p className="settings-hint">Só precisa fazer uma vez. Depois, com o editor aberto e a opção acima ligada, peça ao agente o que você quer.</p>
    <Snippet label="Claude Code: rode no terminal" text={`claude mcp add --scope user social-video-editor "--" "${program}" --mcp`} onNotice={onNotice} />
    <Snippet label="Claude Desktop, Cursor e outros: ponha no arquivo de configuração de MCP" text={config} onNotice={onNotice} />
    <p className="settings-hint">O editor não manda nada para a internet. Mas o que o agente lê daqui (nomes dos arquivos, textos, legendas, a transcrição da fala e as imagens que ele pedir para conferir) vai para a empresa dele, como tudo o que você conversa com ele.</p>
  </>;
}
