use daci_studio_lib::score::{parse_score_query, to_score_query, Articulation, Hand, Instrument};
use serde::Deserialize;

#[derive(Deserialize)]
struct Entry {
    #[serde(rename = "sectionId")]
    section_id: String,
    #[serde(rename = "scoreQuery")]
    score_query: String,
}

fn corpus() -> Vec<Entry> {
    let json = include_str!("fixtures/scorequery_corpus.json");
    serde_json::from_str(json).expect("corpus json")
}

#[test]
fn all_153_sections_parse() {
    let entries = corpus();
    assert_eq!(entries.len(), 153);
    let mut total_events = 0usize;
    for e in &entries {
        let score = parse_score_query(&e.score_query)
            .unwrap_or_else(|err| panic!("{}: {err}", e.section_id));
        assert_eq!(score.time_signature, [4, 4], "{}", e.section_id);
        assert!(score.resolution >= 2 && score.resolution % 1 == 0);
        let cells = score.cells_per_measure() as usize;
        assert!(cells >= 8, "{}", e.section_id);
        for t in &score.tracks {
            for ev in &t.events {
                assert!((ev.position as usize) < cells * score.measures as usize);
                assert!(ev.velocity > 0.0 && ev.velocity <= 1.0);
                total_events += 1;
            }
        }
    }
    println!("parsed {total_events} events from {} sections", entries.len());
    assert!(total_events > 3000, "corpus should contain thousands of events, got {total_events}");
}

#[test]
fn roundtrip_semantic_equality() {
    for e in corpus() {
        let a = parse_score_query(&e.score_query).unwrap();
        let q = to_score_query(&a);
        let b = parse_score_query(&q)
            .unwrap_or_else(|err| panic!("{} reparse of {q}: {err}", e.section_id));
        assert_eq!(a, b, "{} roundtrip mismatch via {q}", e.section_id);
    }
}

#[test]
fn spot_check_warmup_section_1() {
    // S=|OoooOoooOoooOooo| Stickings=|RLRLRLRLRLRLRLRL| Tempo=170 Div=16
    let score = parse_score_query(
        "?TimeSig=4/4&Div=16&Tempo=170&Measures=1&H=|----------------|&S=|OoooOoooOoooOooo|&K=|----------------|&Stickings=|RLRLRLRLRLRLRLRL|",
    )
    .unwrap();
    assert_eq!(score.tempo, 170.0);
    assert_eq!(score.resolution, 4); // 16th notes
    let snare = score.tracks.iter().find(|t| t.instrument == Instrument::Snare).unwrap();
    assert_eq!(snare.events.len(), 16);
    assert_eq!(snare.events[0].articulation, Articulation::Accent);
    assert_eq!(snare.events[0].velocity, 1.0);
    assert_eq!(snare.events[0].sticking, Some(Hand::Right));
    assert_eq!(snare.events[1].articulation, Articulation::Normal);
    assert_eq!(snare.events[1].sticking, Some(Hand::Left));
    assert_eq!(snare.events[4].position, 4);
    // empty H/K tracks produce no track entries
    assert!(score.tracks.iter().all(|t| !t.events.is_empty()));
}

#[test]
fn spot_check_crash_ride_flam_and_triplets() {
    // H crash + S 16th groove (independence-1:section-9, first measure)
    let score = parse_score_query(
        "?TimeSig=4/4&Div=16&Tempo=90&Measures=1&H=|c---c---c---c---|&S=|-ooo-ooo-ooo-ooo|&K=|----------------|",
    )
    .unwrap();
    let crash = score.tracks.iter().find(|t| t.instrument == Instrument::Crash).unwrap();
    assert_eq!(crash.events.iter().map(|e| e.position).collect::<Vec<_>>(), vec![0, 4, 8, 12]);

    // flam
    let f = parse_score_query("?TimeSig=4/4&Div=16&Tempo=90&Measures=1&S=|f---O---O---O---|").unwrap();
    let snare = f.tracks.iter().find(|t| t.instrument == Instrument::Snare).unwrap();
    assert_eq!(snare.events[0].articulation, Articulation::Flam);

    // triplet Div=24 -> resolution 6 ticks per quarter
    let t = parse_score_query("?TimeSig=4/4&Div=24&Tempo=80&Measures=1&S=|oooooooooooooooooooooooo|").unwrap();
    assert_eq!(t.resolution, 6);
    assert_eq!(t.cells_per_measure(), 24);

    // ride on H track
    let r = parse_score_query("?TimeSig=4/4&Div=16&Tempo=80&Measures=1&H=|rr--rr--rr--rr--|").unwrap();
    let ride = r.tracks.iter().find(|t| t.instrument == Instrument::Ride).unwrap();
    assert_eq!(ride.events.len(), 8);
}

#[test]
fn metronome_freq_preserved() {
    let s = parse_score_query("?TimeSig=4/4&Div=8&Tempo=100&Measures=2&MetronomeFreq=4&K=|o-------|o-------|").unwrap();
    assert_eq!(s.metronome_freq, Some(4));
    assert_eq!(s.measures, 2);
    let q = to_score_query(&s);
    assert!(q.contains("MetronomeFreq=4"));
    assert!(q.contains("K=|o-------|o-------|"), "got {q}");
}

#[test]
fn rejects_bad_input() {
    assert!(parse_score_query("?TimeSig=4/4&Div=16&Tempo=90&Measures=1&S=|ooo|").is_err()); // length
    assert!(parse_score_query("?TimeSig=4/4&Div=7&Tempo=90&Measures=1").is_err()); // div%4
    assert!(parse_score_query("?TimeSig=4/4&Div=16&Tempo=90&Measures=1&S=|q---------------|").is_err()); // char
}
