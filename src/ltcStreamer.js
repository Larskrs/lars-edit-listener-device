import { nextFrameInt16, syncToSystemClock, getTimecode } from './ltcEncoder.js';
import { RESYNC_INTERVAL_MS } from './config.js';

export function startStreaming(encoder, audio, { resyncFn, silent = false, isPaused } = {}) {
  let lastLoggedSec = -1;

  function pump() {
    while (audio.write(nextFrameInt16(encoder, isPaused))) {
      // keep buffering while there's room
    }
    if (!silent) logTimecode();
  }

  function logTimecode() {
    const tc = getTimecode(encoder);
    if (!tc || tc.seconds === lastLoggedSec) return;
    lastLoggedSec = tc.seconds;
    const pad = (n) => String(n).padStart(2, '0');
    process.stdout.write(
      `\rLTC: ${pad(tc.hours)}:${pad(tc.minutes)}:${pad(tc.seconds)}:${pad(tc.frame)}  `
    );
  }

  audio.onDrain(pump);
  audio.start();
  pump();

  const resync = resyncFn ?? (() => syncToSystemClock(encoder));
  const resyncTimer = setInterval(resync, RESYNC_INTERVAL_MS);

  return {
    stop: () => {
      clearInterval(resyncTimer);
      audio.removeDrainListeners();
    },
  };
}
