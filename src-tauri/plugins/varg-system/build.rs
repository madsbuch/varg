const COMMANDS: &[&str] = &["system_bars", "answer_service"];

fn main() {
    tauri_plugin::Builder::new(COMMANDS)
        .android_path("android")
        .build();
}
