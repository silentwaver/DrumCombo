//! DrumScore -> Standard MIDI File (format 0, channel 10, GM drum map).

use super::{DrumScore, Instrument};

fn instrument_to_note(i: Instrument) -> u8 {
    match i {
        Instrument::Kick => 36,
        Instrument::Snare => 38,
        Instrument::HiHatClosed => 42,
        Instrument::HiHatOpen => 46,
        Instrument::HiHatPedal => 44,
        Instrument::Tom1 => 50,
        Instrument::Tom2 => 48,
        Instrument::Tom3 => 45,
        Instrument::Tom4 => 43,
        Instrument::Crash => 49,
        Instrument::Ride => 51,
        Instrument::RideBell => 53,
        Instrument::Splash => 55,
        Instrument::Cowbell => 56,
    }
}

fn velocity_of(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 127.0).round().max(1.0) as u8
}

fn varint(mut v: u64) -> Vec<u8> {
    let mut stack = vec![(v & 0x7F) as u8];
    v >>= 7;
    while v > 0 {
        stack.push(((v & 0x7F) | 0x80) as u8);
        v >>= 7;
    }
    stack.reverse();
    stack
}

pub fn to_midi(score: &DrumScore) -> Vec<u8> {
    let ppq = score.resolution.max(1) as u64; // ticks per quarter
    let mut events: Vec<(u64, u8, u8, bool)> = Vec::new(); // (tick, note, vel, is_on)
    for track in &score.tracks {
        let note = instrument_to_note(track.instrument);
        for ev in &track.events {
            let t = ev.position as u64;
            events.push((t, note, velocity_of(ev.velocity), true));
            events.push((t + 1, note, 0, false));
        }
    }
    events.sort_by_key(|e| (e.0, !e.3));

    let mut track: Vec<u8> = Vec::new();
    // tempo meta
    let uspq = (60_000_000.0 / score.tempo.clamp(30.0, 300.0)) as u32;
    track.extend(varint(0));
    track.extend([0xFF, 0x51, 0x03]);
    track.extend([(uspq >> 16) as u8, (uspq >> 8) as u8, uspq as u8]);
    // time signature
    let [num, den] = score.time_signature;
    track.extend(varint(0));
    track.extend([0xFF, 0x58, 0x04, num as u8, (den as f64).log2().round() as u8, 24, 8]);

    let mut last = 0u64;
    for (t, note, vel, on) in &events {
        track.extend(varint(t - last));
        last = *t;
        track.push(if *on { 0x99 } else { 0x89 });
        track.push(*note);
        track.push(*vel);
    }
    track.extend(varint(0));
    track.extend([0xFF, 0x2F, 0x00]);

    let mut out = Vec::new();
    out.extend(b"MThd");
    out.extend(6u32.to_be_bytes());
    out.extend(0u16.to_be_bytes()); // format 0
    out.extend(1u16.to_be_bytes());
    out.extend((ppq as u16).to_be_bytes());
    out.extend(b"MTrk");
    out.extend((track.len() as u32).to_be_bytes());
    out.extend(track);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::score::midi_import::parse_midi;
    use crate::score::{Articulation, DrumEvent, DrumTrack};

    #[test]
    fn midi_roundtrip_through_import() {
        let score = DrumScore {
            title: "t".into(),
            tempo: 100.0,
            time_signature: [4, 4],
            measures: 2,
            resolution: 4,
            tracks: vec![
                DrumTrack {
                    instrument: Instrument::Kick,
                    events: vec![
                        DrumEvent { position: 0, velocity: 1.0, articulation: Articulation::Accent, sticking: None },
                        DrumEvent { position: 8, velocity: 0.75, articulation: Articulation::Normal, sticking: None },
                    ],
                },
                DrumTrack {
                    instrument: Instrument::Snare,
                    events: vec![DrumEvent { position: 4, velocity: 0.75, articulation: Articulation::Normal, sticking: None }],
                },
            ],
            metronome_freq: None,
        };
        let bytes = to_midi(&score);
        let back = parse_midi(&bytes, 4).expect("reimport");
        let kick = back.tracks.iter().find(|t| t.instrument == Instrument::Kick).unwrap();
        assert_eq!(kick.events.iter().map(|e| e.position).collect::<Vec<_>>(), vec![0, 8]);
        let snare = back.tracks.iter().find(|t| t.instrument == Instrument::Snare).unwrap();
        assert_eq!(snare.events[0].position, 4);
        assert_eq!(back.tempo as u32, 100);
    }
}
