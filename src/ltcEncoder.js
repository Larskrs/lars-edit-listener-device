// ltcEncoder.js — Thin wrapper around libltc-wrapper.
//
// Responsibilities:
//   - construct the encoder with our chosen sample rate / fps / flags
//   - convert libltc's unsigned 8-bit output into signed 16-bit PCM
//     (which is what our PortAudio stream is configured for)
//   - expose simple helpers: syncToSystemClock(), nextFrameInt16(), getTimecode()

import { LTCEncoder, LTC_USE_DATE } from 'libltc-wrapper';
import { SAMPLE_RATE, FPS, LTC_VOLUME_DBFS } from './config.js';

export function createEncoder() {
  const encoder = new LTCEncoder(SAMPLE_RATE, FPS, LTC_USE_DATE);
  encoder.setVolume(LTC_VOLUME_DBFS);
  syncToSystemClock(encoder);
  return encoder;
}

/** Set the encoder's timecode to match the current system clock. */
export function syncToSystemClock(encoder) {
  const now = new Date();
  encoder.setTimecode({
    hours: now.getHours(),
    minutes: now.getMinutes(),
    seconds: now.getSeconds(),
    frame: Math.floor(now.getMilliseconds() / (1000 / FPS)),
    days: now.getDate(),
    months: now.getMonth() + 1,
    years: now.getFullYear() % 100,
    timezone: '+0000',
  });
}

/**
 * Encode one frame of LTC and return it as a 16-bit signed PCM Buffer.
 * Also advances the encoder's internal timecode by one frame.
 *
 * libltc emits uint8 samples (0..255, 128 = silence). PortAudio is set to
 * 16-bit signed (-32768..32767, 0 = silence), so we shift and scale.
 */
export function nextFrameInt16(encoder, isPaused) {
  encoder.encodeFrame();
  const u8 = encoder.getBuffer();
  const out = Buffer.alloc(u8.length * 2);
  for (let i = 0; i < u8.length; i++) {
    const s = (u8[i] - 128) * 256; // u8 center 128 -> s16 center 0
    out.writeInt16LE(s, i * 2);
  }
  if (!isPaused?.()) encoder.incrementTimecode();
  return out;
}

/** Set the encoder timecode from a Lars Edit tick index + fps. */
export function syncToTick(encoder, tick, fps) {
  const totalSeconds = tick / fps;
  const hours   = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  const frame   = tick % fps;
  const now     = new Date();
  encoder.setTimecode({
    hours, minutes, seconds, frame,
    days:     now.getDate(),
    months:   now.getMonth() + 1,
    years:    now.getFullYear() % 100,
    timezone: '+0000',
  });
}

/** Convenience pass-through so callers don't import libltc-wrapper directly. */
export function getTimecode(encoder) {
  return encoder.getTimecode();
}

/** Set the encoder timecode directly to an absolute HH:MM:SS:FF value. */
export function setEncoderTimecode(encoder, hh, mm, ss, ff) {
  const now = new Date();
  encoder.setTimecode({
    hours: hh, minutes: mm, seconds: ss, frame: ff,
    days:    now.getDate(),
    months:  now.getMonth() + 1,
    years:   now.getFullYear() % 100,
    timezone: '+0000',
  });
}

/** Shift the encoder's current timecode by deltaFrames (positive or negative). */
export function adjustEncoder(encoder, deltaFrames, fps) {
  const tc = encoder.getTimecode();
  if (!tc) return;
  const total = Math.max(0,
    (tc.hours * 3600 + tc.minutes * 60 + tc.seconds) * fps + tc.frame + deltaFrames
  );
  const totalSec = Math.floor(total / fps);
  encoder.setTimecode({
    hours:    Math.floor(totalSec / 3600),
    minutes:  Math.floor((totalSec % 3600) / 60),
    seconds:  totalSec % 60,
    frame:    total % fps,
    days:     tc.days    ?? new Date().getDate(),
    months:   tc.months  ?? new Date().getMonth() + 1,
    years:    tc.years   ?? new Date().getFullYear() % 100,
    timezone: tc.timezone ?? '+0000',
  });
}
