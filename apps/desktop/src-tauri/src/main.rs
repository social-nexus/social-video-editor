#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // O agente de IA abre o programa com --mcp: só a ponte com o editor, sem janela.
    if std::env::args().any(|arg| arg == "--mcp") { social_video_editor_lib::run_mcp() } else { social_video_editor_lib::run() }
}
