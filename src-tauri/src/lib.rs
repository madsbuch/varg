mod storage;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Spec: DIA-2 (startup time and every panic go in the diagnostics log)
    varg_store::diagnostics::started();
    varg_store::diagnostics::note_panics();
    tauri::Builder::default()
        .manage(storage::Storage::default())
        .invoke_handler(storage::commands())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_varg_gps::init())
        .plugin(tauri_plugin_varg_voice::init())
        .plugin(tauri_plugin_varg_bike::init())
        .plugin(tauri_plugin_varg_hr::init())
        .plugin(tauri_plugin_varg_system::init())
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
