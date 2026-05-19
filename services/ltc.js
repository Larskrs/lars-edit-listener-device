import { listOutputDevices, resolveDevice } from '../src/devicePicker.js';
import { createEncoder, syncToSystemClock, syncToTick, setEncoderTimecode, getTimecode } from '../src/ltcEncoder.js';
import { openOutputStream } from '../src/audioOutput.js';
import { startStreaming } from '../src/ltcStreamer.js';
import { FPS, SAMPLE_RATE, LTC_MODE } from '../src/config.js';

export async function startLtcService({ silent = false } = {}) {
  const devices = listOutputDevices();
  if (devices.length === 0) throw new Error('No audio output devices found.');

  const device = await resolveDevice(devices);
  console.log(`\nUsing: ${device.name}`);
  console.log(`Mode: LTC ${LTC_MODE.toUpperCase()}`);
  console.log(`Streaming LTC at ${FPS} fps / ${SAMPLE_RATE} Hz. Press Ctrl+C to stop.\n`);

  const encoder = createEncoder();
  const audio   = openOutputStream(device);

  let lastSync = null;
  let paused   = false;

  function resync() {
    if (paused) return;
    if (!lastSync) {
      syncToSystemClock(encoder);
      return;
    }
    if (lastSync.playing) {
      const elapsed     = Date.now() - lastSync.at;
      const currentTick = lastSync.tick + Math.round(elapsed * lastSync.fps / 1000);
      syncToTick(encoder, currentTick, lastSync.fps);
    }
  }

  const streamer = startStreaming(encoder, audio, {
    resyncFn: resync,
    silent,
    isPaused: () => paused,
  });

  function applySync(tick, fps, playing) {
    syncToTick(encoder, tick, fps);
    lastSync = { tick, fps, at: Date.now(), playing };
  }

  return {
    mode: LTC_MODE,

    get paused() { return paused; },

    getTimecode() {
      return getTimecode(encoder);
    },

    setTimecode(hh, mm, ss, ff = 0) {
      setEncoderTimecode(encoder, hh, mm, ss, ff);
      const tick = (hh * 3600 + mm * 60 + ss) * FPS + ff;
      lastSync = { tick, fps: FPS, at: Date.now(), playing: true };
    },

    pause() {
      if (paused) return;
      // Snapshot current position so resume extrapolates from here
      const tc = getTimecode(encoder);
      if (tc) {
        const tick = (tc.hours * 3600 + tc.minutes * 60 + tc.seconds) * FPS + tc.frame;
        lastSync = { tick, fps: FPS, at: Date.now(), playing: false };
      }
      paused = true;
    },

    play() {
      if (!paused) return;
      paused = false;
      // Restart extrapolation from the paused position
      if (lastSync) lastSync = { ...lastSync, at: Date.now(), playing: true };
    },

    pushPlaybackState({ tick, fps, serverAt, playing }) {
      if (LTC_MODE === 'master') return;
      if (playing) {
        const elapsed      = Date.now() - serverAt;
        const adjustedTick = tick + Math.round(elapsed * fps / 1000);
        applySync(adjustedTick, fps, true);
      } else {
        applySync(tick, fps, false);
      }
    },

    resetToSystemClock() {
      paused   = false;
      lastSync = null;
      syncToSystemClock(encoder);
    },

    stop() {
      streamer.stop();
      return new Promise((resolve) => { try { audio.quit(resolve); } catch { resolve(); } });
    },
  };
}
