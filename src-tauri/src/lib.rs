mod ai;
mod analysis;
mod assets;
mod audio;
mod commands;
mod courses;
mod drumscript;
pub mod db;
mod library;
mod midi;
mod practice;
mod repo_io;
pub mod score;
pub mod separation;
mod tempo;
mod training;

use log::error;
use tauri::Manager;

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let log_dir = app.path().app_log_dir().expect("log dir");
            std::fs::create_dir_all(&log_dir).ok();
            let log_file = log_dir.join("daci-studio.log");
            if let Err(e) = fern::Dispatch::new()
                .format(|out, message, record| {
                    out.finish(format_args!(
                        "{} [{}] {}",
                        chrono::Local::now().format("%Y-%m-%d %H:%M:%S"),
                        record.level(),
                        message
                    ))
                })
                .level(log::LevelFilter::Info)
                .chain(fern::log_file(&log_file).map_err(|e| e.to_string())?)
                .chain(std::io::stdout())
                .apply()
            {
                eprintln!("logging init failed: {e}");
            }

            let data_dir = app.path().app_data_dir().expect("data dir");
            std::fs::create_dir_all(&data_dir).ok();
            // one-time migration from the legacy identifier directory (com.daci.studio)
            if let Some(parent) = data_dir.parent() {
                let legacy = parent.join("com.daci.studio");
                let target = data_dir.join("daci.db");
                let source = legacy.join("daci.db");
                if !target.exists() && source.exists() {
                    for f in ["daci.db", "daci.db-wal", "daci.db-shm"] {
                        let s = legacy.join(f);
                        if s.exists() {
                            let _ = std::fs::copy(&s, data_dir.join(f));
                        }
                    }
                    log::info!("migrated legacy data dir: {}", legacy.display());
                }
            }
            let db_path = data_dir.join("daci.db");
            let conn = db::open_and_migrate(&db_path).map_err(|e| e.to_string())?;
            log::info!("database ready at {}", db_path.display());
            app.manage(db::Db(std::sync::Mutex::new(conn)));

            let asset_root = assets::resolve_root(app.handle());
            log::info!("asset root: {}", asset_root.display());
            app.manage(assets::AssetRoot(asset_root.clone()));

            let engine = match audio::AudioEngine::init(&asset_root) {
                Ok(e) => Some(std::sync::Arc::new(e)),
                Err(err) => {
                    log::error!("audio engine init failed: {err:#}");
                    None
                }
            };
            app.manage(audio::commands::EngineSlot(
                parking_lot::Mutex::new(engine),
            ));
            app.manage(midi::MidiState::new());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_setting,
            commands::set_setting,
            commands::load_course_catalog,
            commands::asset_path,
            commands::app_info,
            commands::fs_read_file,
            commands::default_separation_export_dir,
            commands::fs_copy_file,
            commands::fs_delete_path,
            commands::recent_add,
            commands::recent_list,
            audio::commands::audio_status,
            audio::commands::audio_set_gain,
            audio::commands::audio_get_gain,
            audio::commands::audio_set_accomp_gain,
            audio::commands::audio_trigger,
            audio::commands::metro_start,
            audio::commands::metro_stop,
            audio::commands::metro_set_bpm,
            audio::commands::metro_update,
            audio::commands::metro_set_program,
            audio::commands::score_set_program,
            audio::commands::score_set_ab,
            audio::commands::score_set_training,
            audio::commands::score_play,
            audio::commands::score_stop,
            score::commands::score_parse,
            score::commands::score_to_query,
            score::commands::score_save,
            score::commands::score_list,
            score::commands::score_load,
            score::commands::score_delete,
            score::commands::score_import_midi,
            score::commands::score_export_midi,
            score::commands::score_rename,
            score::commands::score_export_midi_to_file,
            score::commands::default_midi_export_dir,
            library::score_set_meta,
            library::lib_folder_list,
            library::lib_folder_create,
            library::lib_folder_rename,
            library::lib_folder_delete,
            library::lib_item_list,
            library::lib_item_add,
            library::lib_item_delete,
            library::lib_item_move,
            library::recent_score_add,
            library::recent_score_list,
            library::recent_score_delete,
            library::recent_file_delete,
            library::file_exists,
            practice::practice_log,
            practice::practice_list,
            practice::practice_stats,
            practice::practice_clear,
            practice::practice_update,
            practice::practice_delete,
            practice::progress_set,
            practice::progress_list,
            practice::backup_export,
            practice::backup_import,
            analysis::analysis_run,
            analysis::analysis_list,
            analysis::analysis_sync,
            courses::course_cat_list,
            courses::course_cat_create,
            courses::course_cat_rename,
            courses::course_cat_delete,
            courses::course_item_list,
            courses::course_item_add,
            courses::course_item_delete,
            courses::course_item_move,
            courses::course_item_rename,
            ai::ai_chat_list,
            ai::ai_chat_load,
            ai::ai_chat_save,
            ai::ai_chat_delete,
            midi::midi_list_inputs,
            midi::midi_open,
            midi::midi_close,
            midi::midi_capture_start,
            midi::midi_capture_stop,
            midi::midi_capture_status,
            separation::separation_model_import,
            separation::separation_model_status,
            separation::separation_run,
            drumscript::drumscript_status,
            drumscript::drumscript_separate,
            drumscript::drumscript_transcribe,
            drumscript::dettato::dettato_status,
            drumscript::dettato::dettato_transcribe,
            separation::transcribe_run,
            tempo::tempo_task_list,
            tempo::tempo_task_save,
            tempo::tempo_task_rename,
            tempo::tempo_task_delete,
            repo_io::repo_export,
            repo_io::repo_import_scan,
            repo_io::repo_import,
            training::plan_list,
            training::plan_get,
            training::plan_save,
            training::plan_duplicate,
            training::plan_delete,
            training::plan_set_status,
            training::plan_item_add,
            training::plan_item_update,
            training::plan_item_remove,
            training::plan_item_reorder,
            training::task_list,
            training::task_add,
            training::task_update,
            training::task_set_status,
            training::task_move,
            training::task_duplicate,
            training::task_delete,
            training::task_reorder,
            training::task_report,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| error!("tauri run failed: {e}"));
}
