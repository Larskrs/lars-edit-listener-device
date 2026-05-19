import readline from 'node:readline';
import portAudio from 'naudiodon2';
import { getConfig, saveDevice } from './configLoader.js';

// Patterns that match common virtual audio cable devices on Windows/Mac/Linux.
const VIRTUAL_PATTERNS = [
  /cable\s+input/i,
  /vb-audio/i,
  /voicemeeter/i,
  /virtual\s+audio/i,
  /blackhole/i,
  /soundflower/i,
  /loopback/i,
];

export function listOutputDevices() {
  return portAudio.getDevices().filter((d) => d.maxOutputChannels > 0);
}

/** Returns the first device that looks like a virtual audio cable, or null. */
export function findVirtualDevice(devices) {
  return devices.find((d) => VIRTUAL_PATTERNS.some((p) => p.test(d.name))) ?? null;
}

/** Returns true if the device name looks like a virtual audio cable. */
export function isVirtualDevice(device) {
  return VIRTUAL_PATTERNS.some((p) => p.test(device.name));
}

/**
 * Return the configured device if its name is set in config.yml and matches
 * an available device; otherwise prompt the user and save the choice.
 */
export async function resolveDevice(devices) {
  const { device: savedName } = getConfig();

  if (savedName) {
    const match = devices.find((d) => d.name === savedName);
    if (match) {
      console.log(`Using saved device from config: ${match.name}`);
      return match;
    }
    console.warn(`Saved device "${savedName}" not found — prompting for selection.`);
  }

  const device = await promptForDevice(devices);
  saveDevice(device.name);
  return device;
}

function promptForDevice(devices) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input:  process.stdin,
      output: process.stdout,
    });

    const virtualDevice = findVirtualDevice(devices);

    console.log('\nAvailable audio output devices:\n');
    devices.forEach((d, i) => {
      const def     = d.defaultSampleRate ? ` @ ${d.defaultSampleRate} Hz` : '';
      const virtual = isVirtualDevice(d) ? '  [virtual]' : '';
      console.log(`  [${i}] ${d.name}${def}  (host: ${d.hostAPIName})${virtual}`);
    });

    if (virtualDevice) {
      console.log(`\n  Tip: "${virtualDevice.name}" is a virtual audio device.`);
      console.log('  Other apps can capture its output as a microphone input.\n');
    } else {
      console.log('\n  Tip: Install VB-Audio Virtual Cable (free) to route LTC to other apps');
      console.log('  as a microphone input without additional hardware.\n');
    }

    rl.question('Select a device by number: ', (answer) => {
      rl.close();
      const idx = parseInt(answer, 10);
      if (Number.isNaN(idx) || idx < 0 || idx >= devices.length) {
        reject(new Error(`Invalid selection: ${answer}`));
        return;
      }
      resolve(devices[idx]);
    });
  });
}
