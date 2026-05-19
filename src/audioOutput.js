// audioOutput.js — Thin wrapper around naudiodon2 (PortAudio).
//
// Opens a 16-bit signed PCM output stream on the chosen device,
// and exposes start/write/onDrain/quit for the streamer to use.

import portAudio from 'naudiodon2';
import { SAMPLE_RATE, CHANNELS } from './config.js';

export function openOutputStream(device) {
  const ao = new portAudio.AudioIO({
    outOptions: {
      channelCount: CHANNELS,
      sampleFormat: portAudio.SampleFormat16Bit,
      sampleRate: SAMPLE_RATE,
      deviceId: device.id,
      closeOnError: true,
    },
  });

  return {
    /** Start audio output. */
    start: () => ao.start(),

    /** Write a PCM buffer. Returns false when PortAudio's buffer is full. */
    write: (buffer) => ao.write(buffer),

    /** Register a callback for when the buffer drains and is ready for more. */
    onDrain: (callback) => ao.on('drain', callback),

    /** Remove drain listeners — called during shutdown to stop the pump loop. */
    removeDrainListeners: () => ao.removeAllListeners('drain'),

    /** Close the stream. Calls back when done. */
    quit: (callback) => ao.quit(callback),
  };
}
