//! Temporary probe: run the in-app separation pipeline headlessly (shifts/OLA/normalization)
//! and report timing + output paths, so accuracy passes can be verified without the UI.
use std::path::PathBuf;

fn main() {
    let audio = std::env::args().nth(1).expect("audio path");
    let shifts: usize = std::env::args().nth(2).map(|v| v.parse().unwrap()).unwrap_or(1);
    let model = std::env::args().nth(3).expect("model onnx path");
    let out = std::env::args().nth(4).expect("out dir");
    let builtin_norm = std::env::args().nth(5).map(|v| v == "builtin").unwrap_or(false);
    let t0 = std::time::Instant::now();
    println!("stage: start shifts={shifts} norm={builtin_norm}");
    let res = daci_studio_lib::separation::run_separation(
        None,
        PathBuf::from(model).as_path(),
        PathBuf::from(audio).as_path(),
        PathBuf::from(out).as_path(),
        shifts,
        0.75,
        builtin_norm,
    )
    .expect("run_separation");
    println!(
        "done in {:?} drums={} mix={} duration={:.1}s",
        t0.elapsed(),
        res.drums_path,
        res.mix_path,
        res.duration
    );
}
