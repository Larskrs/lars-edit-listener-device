import { getConfig } from './configLoader.js';

const cfg = getConfig();

export const SAMPLE_RATE          = cfg.sampleRate        ?? 48000;
export const FPS                  = cfg.fps               ?? 25;
export const CHANNELS             = cfg.channels          ?? 1;
export const LTC_VOLUME_DBFS      = cfg.ltcVolumeDbfs     ?? -3;
export const RESYNC_INTERVAL_MS   = cfg.resyncIntervalMs  ?? 10000;
export const SHUTDOWN_TIMEOUT_MS  = cfg.shutdownTimeoutMs ?? 1000;

// 'slave' = follow Lars Edit playback  |  'master' = free-run from system clock
export const LTC_MODE = cfg.ltc?.mode ?? 'slave';


export const API_HOST        = cfg.api?.host      ?? 'localhost:8080';
export const API_PROJECT_ID  = cfg.api?.projectId ?? '';

export const SERVICES = {
  ltc:       cfg.services?.ltc       !== false,
  rosstalk:  cfg.services?.rosstalk  !== false,
  larsEdit:  cfg.services?.larsEdit  !== false,
};

export const ROSSTALK_HOST       = cfg.rosstalk?.host      ?? 'localhost';
export const ROSSTALK_PORT       = cfg.rosstalk?.port      ?? 7788;
export const ROSSTALK_COMMAND    = cfg.rosstalk?.command   ?? 'CC GPI 1 {input}';
export const ROSSTALK_TRACK_KIND = cfg.rosstalk?.trackKind ?? 'camera';
