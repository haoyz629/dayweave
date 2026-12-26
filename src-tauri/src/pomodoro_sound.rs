//! Native end-of-phase chimes. The WAV data is synthesised once and played by the OS,
//! so the sound no longer depends on which WebView exists or has seen a user gesture.

use std::sync::OnceLock;

const RATE: u32 = 22_050;

/// (frequency Hz, start seconds, length seconds)
const FOCUS_DONE: &[(f32, f32, f32)] = &[(523.25, 0.0, 0.55), (659.25, 0.14, 0.55), (783.99, 0.28, 0.55), (1046.5, 0.42, 0.85)];
const BREAK_DONE: &[(f32, f32, f32)] = &[(880.0, 0.0, 0.32), (880.0, 0.26, 0.32), (659.25, 0.62, 0.6)];

fn synth(notes: &[(f32, f32, f32)]) -> Vec<u8> {
    let total = notes.iter().map(|(_, at, len)| at + len).fold(0.0, f32::max) + 0.05;
    let count = (total * RATE as f32) as usize;
    let mut mix = vec![0.0f32; count];
    for &(freq, at, len) in notes {
        let first = (at * RATE as f32) as usize;
        let samples = (len * RATE as f32) as usize;
        for i in 0..samples.min(count.saturating_sub(first)) {
            let t = i as f32 / RATE as f32;
            let attack = (t / 0.008).min(1.0);
            let release = ((len - t) / 0.03).clamp(0.0, 1.0);
            let envelope = attack * release * (-3.2 * t / len).exp();
            let phase = std::f32::consts::TAU * freq * t;
            mix[first + i] += (phase.sin() + 0.25 * (2.0 * phase).sin()) * envelope;
        }
    }
    let peak = mix.iter().fold(0.0f32, |m, v| m.max(v.abs())).max(1.0);
    let data: Vec<u8> = mix.iter().flat_map(|v| ((v / peak * 0.55 * i16::MAX as f32) as i16).to_le_bytes()).collect();
    let mut wav = Vec::with_capacity(44 + data.len());
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
    wav.extend_from_slice(&1u16.to_le_bytes()); // mono
    wav.extend_from_slice(&RATE.to_le_bytes());
    wav.extend_from_slice(&(RATE * 2).to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&(data.len() as u32).to_le_bytes());
    wav.extend_from_slice(&data);
    wav
}

fn wav(focus_done: bool) -> &'static [u8] {
    static FOCUS: OnceLock<Vec<u8>> = OnceLock::new();
    static BREAK: OnceLock<Vec<u8>> = OnceLock::new();
    if focus_done { FOCUS.get_or_init(|| synth(FOCUS_DONE)) } else { BREAK.get_or_init(|| synth(BREAK_DONE)) }
}

#[cfg(target_os = "macos")]
mod macos {
    use std::{
        fs,
        process::{Child, Command},
        sync::{Mutex, OnceLock},
    };

    static ACTIVE_PLAYER: OnceLock<Mutex<Option<Child>>> = OnceLock::new();

    pub fn play(focus_done: bool, bytes: &[u8]) {
        let filename = if focus_done {
            "dayweave-chime-focus.wav"
        } else {
            "dayweave-chime-break.wav"
        };
        let path = std::env::temp_dir().join(filename);
        let needs_write = fs::metadata(&path)
            .map(|meta| !meta.is_file() || meta.len() as usize != bytes.len())
            .unwrap_or(true);
        if needs_write && fs::write(&path, bytes).is_err() {
            return;
        }
        let lock = ACTIVE_PLAYER.get_or_init(|| Mutex::new(None));
        if let Ok(mut guard) = lock.lock() {
            if let Some(mut prev) = guard.take() {
                if prev.try_wait().ok().flatten().is_none() {
                    let _ = prev.kill();
                    let _ = prev.wait();
                }
            }
            if let Ok(child) = Command::new("/usr/bin/afplay").arg(&path).spawn() {
                *guard = Some(child);
            }
        }
    }
}

/// Plays asynchronously; a new chime replaces one that is still sounding.
pub fn play(focus_done: bool) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Media::Audio::{PlaySoundW, SND_ASYNC, SND_MEMORY, SND_NODEFAULT};
        // The static buffer outlives the asynchronous playback.
        unsafe { PlaySoundW(wav(focus_done).as_ptr().cast(), std::ptr::null_mut(), SND_MEMORY | SND_ASYNC | SND_NODEFAULT) };
    }
    #[cfg(target_os = "macos")]
    {
        macos::play(focus_done, wav(focus_done));
    }
    #[cfg(all(not(windows), not(target_os = "macos")))]
    let _ = wav(focus_done);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chimes_are_valid_audible_wav_files() {
        for focus in [true, false] {
            let bytes = wav(focus);
            assert_eq!(&bytes[..4], b"RIFF");
            assert_eq!(&bytes[8..16], b"WAVEfmt ");
            let size = u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize;
            assert_eq!(bytes.len(), 44 + size);
            let peak = bytes[44..].chunks(2).map(|c| i16::from_le_bytes([c[0], c[1]]).unsigned_abs()).max().unwrap();
            assert!(peak > 8_000 && peak < i16::MAX as u16);
        }
        assert_ne!(wav(true).len(), wav(false).len());
    }
}
