//! Assistente de IA (MCP). Duas pontas, no mesmo programa:
//! - `bridge`: o programa aberto com `--mcp` pelo agente (Claude Code, Claude Desktop, Codex…). Conversa com ele
//!   pela entrada e saída padrão e repassa cada pedido ao editor que está aberto.
//! - `agent_start`: o editor escuta só neste computador (127.0.0.1, porta sorteada) e só enquanto a pessoa deixar ligado.
//! A porta e a chave da vez ficam num arquivo da pasta do app; sem a chave, a conexão é fechada sem resposta
//! (um site aberto no navegador não consegue usar a porta).

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{Ipv4Addr, TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Value};
use tauri::{Emitter, Manager, State};

/// Ferramentas e instruções: o mesmo arquivo que os testes do frontend conferem.
const TOOLS: &str = include_str!("../../src/lib/agentTools.json");
const PROTOCOLS: &[&str] = &["2025-06-18", "2025-03-26", "2024-11-05"];
const ENDPOINT_FILE: &str = "agent.json";
/// Maior pedido aceito (legendas de um vídeo longo cabem com folga).
const MAX_REQUEST: u64 = 8 * 1024 * 1024;
const MAX_REPLY: u64 = 64 * 1024 * 1024;
/// Quanto o editor tem para responder a um pedido (as aprovações respondem antes disso).
const REPLY_TIMEOUT: Duration = Duration::from_secs(300);
const CLOSED: &str = "O Social Video Editor não está respondendo. Peça para a pessoa abrir o editor e ligar o Assistente (Configurações → Assistente).";

// ---- Editor: escuta os pedidos ------------------------------------------------------

type Pending = Arc<Mutex<HashMap<u64, mpsc::Sender<Value>>>>;

#[derive(Default)]
pub struct AgentState {
    server: Mutex<Option<Server>>,
    pending: Pending,
}

struct Server {
    port: u16,
    stop: Arc<AtomicBool>,
    file: PathBuf,
}

impl Server {
    fn close(self) {
        self.stop.store(true, Ordering::SeqCst);
        // Acorda o `accept` para ele ver que acabou.
        let _ = TcpStream::connect((Ipv4Addr::LOCALHOST, self.port));
        // Outro editor pode ter ligado depois: só apaga o arquivo se ainda for o desta porta.
        if read_endpoint(&self.file).is_some_and(|(port, _)| port == self.port) { let _ = std::fs::remove_file(&self.file); }
    }
}

fn read_endpoint(file: &Path) -> Option<(u16, String)> {
    let value: Value = serde_json::from_str(&std::fs::read_to_string(file).ok()?).ok()?;
    Some((u16::try_from(value["port"].as_u64()?).ok()?, value["token"].as_str()?.to_string()))
}

fn write_endpoint(file: &Path, port: u16, token: &str) -> std::io::Result<()> {
    if let Some(dir) = file.parent() { std::fs::create_dir_all(dir)?; }
    let _ = std::fs::remove_file(file);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(file)?.write_all(json!({ "port": port, "token": token }).to_string().as_bytes())
}

/// Compara sem parar na primeira diferença (o tempo não entrega a chave aos poucos).
fn same_token(a: &str, b: &str) -> bool {
    a.len() == b.len() && a.bytes().zip(b.bytes()).fold(0, |diff, (x, y)| diff | (x ^ y)) == 0
}

/// Lê uma linha sem passar do limite.
fn read_line(reader: &mut impl BufRead, limit: u64) -> Option<String> {
    let mut line = String::new();
    reader.take(limit).read_line(&mut line).ok()?;
    line.ends_with('\n').then(|| line.trim_end().to_string())
}

/// Um pedido por conexão: a chave numa linha, `{tool, args}` na outra; a resposta é uma linha.
fn serve(stream: TcpStream, token: &str, call: impl Fn(Value) -> Value) -> Option<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut reader = BufReader::new(stream.try_clone().ok()?);
    if !same_token(&read_line(&mut reader, 256)?, token) { return None; }
    let request: Value = serde_json::from_str(&read_line(&mut reader, MAX_REQUEST)?).ok()?;
    let mut stream = stream;
    stream.write_all(format!("{}\n", call(request)).as_bytes()).ok()
}

/// Escuta até `stop`; cada conexão na sua thread.
fn listen(listener: TcpListener, token: String, stop: Arc<AtomicBool>, call: impl Fn(Value) -> Value + Send + Sync + 'static) {
    let (token, call) = (Arc::new(token), Arc::new(call));
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            if stop.load(Ordering::SeqCst) { break; }
            let Ok(stream) = stream else { continue };
            let (token, call) = (token.clone(), call.clone());
            std::thread::spawn(move || serve(stream, &token, |request| call(request)));
        }
    });
}

fn failure(message: &str) -> Value {
    json!({ "content": [{ "type": "text", "text": message }], "isError": true })
}

/// Liga o Assistente. Cada pedido vira o evento "agent-call" na janela principal, que responde com `agent_reply`.
#[tauri::command]
pub fn agent_start(app: tauri::AppHandle, state: State<AgentState>, token: String) -> Result<(), String> {
    if token.len() < 32 || !token.bytes().all(|b| b.is_ascii_hexdigit()) { return Err("Chave do Assistente inválida.".into()); }
    let mut server = state.server.lock().unwrap();
    if let Some(old) = server.take() { old.close(); }
    let fail = |e: std::io::Error| format!("Não foi possível ligar o Assistente: {e}");
    let file = app.path().app_data_dir().map_err(|e| format!("Pasta do app indisponível: {e}"))?.join(ENDPOINT_FILE);
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(fail)?;
    let port = listener.local_addr().map_err(fail)?.port();
    write_endpoint(&file, port, &token).map_err(fail)?;
    let stop = Arc::new(AtomicBool::new(false));
    let pending = state.pending.clone();
    static NEXT: AtomicU64 = AtomicU64::new(1);
    listen(listener, token, stop.clone(), move |request| {
        let id = NEXT.fetch_add(1, Ordering::Relaxed);
        let (sender, receiver) = mpsc::channel();
        pending.lock().unwrap().insert(id, sender);
        let sent = app.emit_to("main", "agent-call", json!({ "id": id, "tool": request["tool"], "args": request["args"] }));
        let reply = if sent.is_ok() { receiver.recv_timeout(REPLY_TIMEOUT).ok() } else { None };
        pending.lock().unwrap().remove(&id);
        reply.unwrap_or_else(|| failure("O editor não respondeu a tempo."))
    });
    *server = Some(Server { port, stop, file });
    Ok(())
}

/// Desliga o Assistente: fecha a porta e apaga a chave.
#[tauri::command]
pub fn agent_stop(state: State<AgentState>) {
    stop(&state);
}

pub fn stop(state: &AgentState) {
    if let Some(server) = state.server.lock().unwrap().take() { server.close(); }
    // Quem ainda espera recebe uma resposta em vez de ficar parado.
    for (_, sender) in state.pending.lock().unwrap().drain() { let _ = sender.send(failure("A pessoa desligou o Assistente no editor.")); }
}

/// Resposta da janela principal a um pedido.
#[tauri::command]
pub fn agent_reply(state: State<AgentState>, id: u64, result: Value) {
    if let Some(sender) = state.pending.lock().unwrap().remove(&id) { let _ = sender.send(result); }
}

/// Caminho deste programa (para mostrar como ligar o agente).
#[tauri::command]
pub fn agent_program() -> Result<String, String> {
    std::env::current_exe().map(|path| path.to_string_lossy().into_owned()).map_err(|e| e.to_string())
}

// ---- Ponte: conversa com o agente -----------------------------------------------------

/// A mesma pasta de dados que o Tauri usa (aqui não há janela para perguntar).
fn data_dir(identifier: &str) -> Option<PathBuf> {
    let var = |name: &str| std::env::var_os(name).filter(|v| !v.is_empty()).map(PathBuf::from);
    let base = if cfg!(windows) { var("APPDATA")? }
        else if cfg!(target_os = "macos") { var("HOME")?.join("Library/Application Support") }
        else { var("XDG_DATA_HOME").or_else(|| Some(var("HOME")?.join(".local/share")))? };
    Some(base.join(identifier))
}

/// Manda um pedido ao editor aberto e espera a resposta.
fn ask_editor(file: &Path, tool: &str, args: &Value) -> Option<Value> {
    let (port, token) = read_endpoint(file)?;
    let mut stream = TcpStream::connect_timeout(&(Ipv4Addr::LOCALHOST, port).into(), Duration::from_secs(3)).ok()?;
    stream.set_read_timeout(Some(REPLY_TIMEOUT + Duration::from_secs(10))).ok()?;
    stream.write_all(format!("{token}\n{}\n", json!({ "tool": tool, "args": args })).as_bytes()).ok()?;
    let mut line = String::new();
    BufReader::new(stream).take(MAX_REPLY).read_line(&mut line).ok()?;
    serde_json::from_str(&line).ok()
}

/// Responde a uma mensagem do agente (None = não pede resposta).
fn answer(message: &Value, ask: impl Fn(&str, &Value) -> Option<Value>) -> Option<Value> {
    let id = message.get("id").filter(|id| !id.is_null())?;
    let method = message["method"].as_str()?;
    let catalog = || serde_json::from_str::<Value>(TOOLS).expect("agentTools.json inválido");
    let result = match method {
        "initialize" => {
            let wanted = message["params"]["protocolVersion"].as_str().unwrap_or("");
            json!({
                "protocolVersion": if PROTOCOLS.contains(&wanted) { wanted } else { PROTOCOLS[0] },
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "social-video-editor", "title": "Social Video Editor", "version": env!("CARGO_PKG_VERSION") },
                "instructions": catalog()["instructions"],
            })
        }
        "ping" => json!({}),
        "tools/list" => json!({ "tools": catalog()["tools"] }),
        "tools/call" => {
            let name = message["params"]["name"].as_str().unwrap_or("");
            if !catalog()["tools"].as_array().is_some_and(|tools| tools.iter().any(|tool| tool["name"] == name)) {
                return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32602, "message": format!("Ferramenta desconhecida: {name}") } }));
            }
            let empty = json!({});
            let args = message["params"].get("arguments").filter(|args| args.is_object()).unwrap_or(&empty);
            ask(name, args).unwrap_or_else(|| failure(CLOSED))
        }
        _ => return Some(json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32601, "message": format!("Método desconhecido: {method}") } })),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }))
}

/// `social-video-editor --mcp`: uma mensagem JSON por linha, até o agente fechar a entrada.
pub fn bridge(identifier: &str) {
    let file = Arc::new(data_dir(identifier).unwrap_or_default().join(ENDPOINT_FILE));
    let mut working = Vec::new();
    for line in std::io::stdin().lock().lines().map_while(Result::ok) {
        if line.trim().is_empty() { continue; }
        let file = file.clone();
        // Cada pedido na sua thread: um que espera a pessoa aprovar não segura os outros.
        working.push(std::thread::spawn(move || {
            let reply = match serde_json::from_str::<Value>(&line) {
                Ok(message) => answer(&message, |tool, args| ask_editor(&file, tool, args)),
                Err(_) => Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "JSON inválido" } })),
            };
            if let Some(reply) = reply {
                let mut out = std::io::stdout().lock();
                let _ = writeln!(out, "{reply}");
                let _ = out.flush();
            }
        }));
        working.retain(|thread| !thread.is_finished());
    }
    for thread in working { let _ = thread.join(); }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn start(name: &str, token: &str) -> (PathBuf, Arc<AtomicBool>, u16) {
        let file = std::env::temp_dir().join(format!("sve-agent-{name}-{}", std::process::id())).join(ENDPOINT_FILE);
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        write_endpoint(&file, port, token).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        listen(listener, token.into(), stop.clone(), |request| json!({ "echo": request }));
        (file, stop, port)
    }

    #[test]
    fn a_call_goes_to_the_editor_and_back() {
        let (file, stop, port) = start("ok", "abc123");
        let args = json!({ "texto": "ação\nduas linhas" });
        assert_eq!(ask_editor(&file, "ver_projeto", &args).unwrap(), json!({ "echo": { "tool": "ver_projeto", "args": args } }));
        // Desligar apaga a chave e fecha a porta.
        Server { port, stop, file: file.clone() }.close();
        assert!(!file.exists() && ask_editor(&file, "ver_projeto", &json!({})).is_none());
        std::thread::sleep(Duration::from_millis(50));
        assert!(TcpStream::connect((Ipv4Addr::LOCALHOST, port)).is_err());
    }

    #[test]
    fn without_the_token_nothing_answers() {
        let (file, stop, port) = start("bad", "segredo");
        for request in ["POST / HTTP/1.1\r\nHost: x\r\n\r\n{\"tool\":\"salvar_projeto\"}\n", "errado!\n{\"tool\":\"x\"}\n", "\n{}\n"] {
            let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).unwrap();
            stream.write_all(request.as_bytes()).unwrap();
            let mut reply = String::new();
            let _ = stream.read_to_string(&mut reply);
            assert_eq!(reply, "", "{request}");
        }
        // Outro editor ligou depois: fechar este não apaga a chave do outro.
        write_endpoint(&file, port.wrapping_add(1), "outro").unwrap();
        Server { port, stop, file: file.clone() }.close();
        assert!(file.exists());
        let _ = std::fs::remove_dir_all(file.parent().unwrap());
    }

    #[test]
    fn the_bridge_speaks_mcp() {
        let none = |_: &str, _: &Value| None;
        let call = |method: &str, params: Value| answer(&json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params }), none).unwrap();
        let hello = call("initialize", json!({ "protocolVersion": "2025-03-26" }));
        assert_eq!((hello["id"].as_u64(), hello["result"]["protocolVersion"].as_str()), (Some(7), Some("2025-03-26")));
        assert!(hello["result"]["instructions"].as_str().unwrap().len() > 100);
        assert_eq!(call("initialize", json!({ "protocolVersion": "1999-01-01" }))["result"]["protocolVersion"], PROTOCOLS[0]);
        let tools = call("tools/list", json!({}));
        assert!(tools["result"]["tools"].as_array().unwrap().iter().all(|tool| tool["inputSchema"]["type"] == "object"));
        // Editor fechado: o agente recebe o que fazer, não um erro seco.
        let closed = call("tools/call", json!({ "name": "ver_projeto" }));
        assert_eq!(closed["result"]["isError"], true);
        assert!(closed["result"]["content"][0]["text"].as_str().unwrap().contains("ligar o Assistente"));
        assert_eq!(call("tools/call", json!({ "name": "apagar_tudo" }))["error"]["code"], -32602);
        assert_eq!(call("resources/list", json!({}))["error"]["code"], -32601);
        // Avisos não têm resposta.
        assert!(answer(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }), none).is_none());
    }
}
