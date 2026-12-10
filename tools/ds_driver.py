#!/usr/bin/env python
"""DrumCombo driver: two-stage DrumScript usage (separate / transcribe) with tempo injection.

Lives in our repo (survives drumscript reinstalls). Runs with the drumscript venv python.
Prints a single "JSON {...}" line to stdout for the Rust side to parse.
"""
import argparse
import json
import pathlib


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["separate", "transcribe"])
    ap.add_argument("audio")
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--ref-bpm", type=float, default=None, help="reference BPM for octave arbitration")
    ap.add_argument("--bpm", type=float, default=None, help="manual BPM override")
    ap.add_argument("--ts", default="4/4")
    ap.add_argument("--subdiv", type=int, default=16)
    a = ap.parse_args()
    out = pathlib.Path(a.out_dir)
    out.mkdir(parents=True, exist_ok=True)

    if a.mode == "separate":
        from drumscript.audio_processor.stem_splitter import separate_audio

        separate_audio(a.audio, output_format="wav", all_stems=True, output_dir=str(out))
        print("JSON " + json.dumps({"out_dir": str(out)}), flush=True)
        return

    from drumscript.audio_processor.audio_loader import load_audio, normalise_audio
    from drumscript.audio_processor.onset_detector import detect_onsets
    from drumscript.audio_processor.tempo_detector import estimate_tempo
    from drumscript.drum_classifier.classify import classify_events
    from drumscript.notation_generator import score_builder
    from drumscript.notation_generator.constants import SAMPLE_RATE

    y, sr = load_audio(a.audio, sr=SAMPLE_RATE)
    y = normalise_audio(y)
    ds_est = float(estimate_tempo(y, sr))
    if a.bpm:
        final = a.bpm
    elif a.ref_bpm:
        cands = [c for c in (ds_est, ds_est * 2, ds_est / 2) if 60 <= c <= 220]
        final = min(cands, key=lambda c: abs(c - a.ref_bpm)) if cands else ds_est
    else:
        final = ds_est
    onsets = detect_onsets(y, sr)
    events = classify_events(y, sr, onsets)
    midi_path = out / "transcription.mid"
    score_builder.build_score(
        detected_events=events,
        tempo=final,
        output_path=str(midi_path),
        quantization_subdivision=a.subdiv,
        time_signature=a.ts,
        midi_only=True,
    )
    print(
        "JSON "
        + json.dumps(
            {
                "midi": str(midi_path),
                "bpm_final": final,
                "bpm_ds": ds_est,
                "onsets": len(onsets),
            }
        ),
        flush=True,
    )


if __name__ == "__main__":
    main()
