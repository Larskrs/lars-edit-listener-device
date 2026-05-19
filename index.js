import { startLtcService }        from './services/ltc.js';
import { startLarsEditService }    from './services/larsEdit.js';
import { startRosstalkService }    from './services/rosstalk.js';
import { installShutdownHandlers } from './src/shutdown.js';
import { TerminalDisplay }         from './src/terminalDisplay.js';
import {
  API_HOST, API_PROJECT_ID,
  SERVICES,
  SAMPLE_RATE, FPS, LTC_VOLUME_DBFS,
  LTC_MODE,
  ROSSTALK_HOST, ROSSTALK_PORT, ROSSTALK_COMMAND, ROSSTALK_TRACK_KIND,
} from './src/config.js';

const LARS_EDIT_ACTIVE = SERVICES.larsEdit && !!API_PROJECT_ID;

// ── Startup info (printed before TUI, visible in scrollback) ───────────────
const HR = '-'.repeat(60);
console.log('');
console.log(HR);
console.log('  Lars Edit LTC  --  startup');
console.log(HR);
console.log('');
console.log('  Services');
console.log(`    LTC         ${SERVICES.ltc ? 'enabled' : 'DISABLED'}`);
if (SERVICES.ltc) {
  console.log(`                ${SAMPLE_RATE} Hz  /  ${FPS} fps  /  ${LTC_VOLUME_DBFS} dBFS`);
  console.log(`                mode: ${LTC_MODE.toUpperCase()}`);
}
console.log(`    Lars Edit   ${LARS_EDIT_ACTIVE ? 'enabled' : !SERVICES.larsEdit ? 'DISABLED  (services.larsEdit: false)' : 'DISABLED  (no api.projectId set)'}`);
if (LARS_EDIT_ACTIVE) {
  console.log(`                ws://${API_HOST}`);
  console.log(`                project: ${API_PROJECT_ID}`);
}
console.log(`    Rosstalk    ${SERVICES.rosstalk ? 'enabled' : 'DISABLED'}`);
if (SERVICES.rosstalk) {
  console.log(`                ${ROSSTALK_HOST}:${ROSSTALK_PORT}`);
  console.log(`                command:   "${ROSSTALK_COMMAND}"`);
  console.log(`                trackKind: "${ROSSTALK_TRACK_KIND}"`);
}
console.log('');
console.log(HR);
console.log('');

// ── LTC service ───────────────────────────────────────────────────────────
// Must start BEFORE the display so the device picker (readline) has a clean
// stdout without the TUI render timer competing with it.
let ltcService;
if (SERVICES.ltc) {
  ltcService = await startLtcService({ silent: !!API_PROJECT_ID });
} else {
  console.log('  LTC disabled -- skipping audio setup.\n');
  ltcService = {
    mode:             LTC_MODE,
    getTimecode()     { return null; },
    setTimecode()     {},
    pushPlaybackState() {},
    resetToSystemClock() {},
    stop:             async () => {},
  };
}

// ── Display ────────────────────────────────────────────────────────────────
const display = new TerminalDisplay({
  host:      API_HOST,
  projectId: LARS_EDIT_ACTIVE ? API_PROJECT_ID : '',
  services:  SERVICES,
  trackKind: ROSSTALK_TRACK_KIND,
  ltcMode:   ltcService.mode,
});
display.start();
if (SERVICES.ltc) {
  display.setServiceStatus('ltc', 'streaming');
  display.getLtcTimecode = () => ltcService.getTimecode();
  display.setLtcPaused(ltcService.paused);
}

// Wire up command input
display.onCommand = handleCommand;

// Redirect stderr -> TUI log section so service errors don't corrupt the display.
display.captureStderr();

// ── Rosstalk service ───────────────────────────────────────────────────────
let rosstalkService = null;
if (SERVICES.rosstalk) {
  rosstalkService = startRosstalkService({
    host:    ROSSTALK_HOST,
    port:    ROSSTALK_PORT,
    command: ROSSTALK_COMMAND,
    display: display,
  });
  rosstalkService.onStatusChange((status) => display.setServiceStatus('rosstalk', status));
}

// ── Lars Edit / WebSocket service ─────────────────────────────────────────
const larsEditService = LARS_EDIT_ACTIVE
  ? startLarsEditService({ ltcService, rosstalkService, display })
  : { stop: () => {} };

// ── Graceful shutdown ─────────────────────────────────────────────────────
installShutdownHandlers({ ltcService, larsEditService, rosstalkService, display });

// ── Command handler ───────────────────────────────────────────────────────

function handleCommand(raw) {
  const parts = raw.trim().split(/\s+/);
  const verb  = parts[0].toLowerCase();

  function bad(msg)  { display.addLog('✖  ' + msg); }
  function ok(msg)   { display.addLog('✔  ' + msg); }
  function num(s)    { const n = Number(s); return isNaN(n) ? null : Math.floor(n); }

  switch (verb) {

    case 'pause': {
      if (ltcService.paused) { ok('Already paused'); break; }
      ltcService.pause();
      display.setLtcPaused(true);
      ok('LTC paused');
      break;
    }

    case 'play': {
      if (!ltcService.paused) { ok('Already playing'); break; }
      ltcService.play();
      display.setLtcPaused(false);
      ok('LTC playing');
      break;
    }

    case 'reset': {
      ltcService.setTimecode(0, 0, 0, 0);
      ok('Timecode → 00:00:00:00');
      break;
    }

    case 'clock': {
      ltcService.resetToSystemClock();
      ok('Timecode synced to system clock');
      break;
    }

    case 'set': {
      if (!parts[1]) { bad('Usage: set HH:MM:SS:FF'); break; }
      const segs = parts[1].split(':').map(Number);
      if (segs.some(isNaN) || segs.length < 2 || segs.length > 4) {
        bad(`Invalid time "${parts[1]}" — use HH:MM:SS or HH:MM:SS:FF`);
        break;
      }
      const [hh = 0, mm = 0, ss = 0, ff = 0] = segs;
      ltcService.setTimecode(hh, mm, ss, ff);
      ok(`Timecode → ${parts[1]}`);
      break;
    }

    case 'hours':
    case 'h': {
      const n = num(parts[1]);
      if (n == null || n < 0 || n > 23) { bad(`Invalid hours "${parts[1]}"`); break; }
      const cur = ltcService.getTimecode();
      ltcService.setTimecode(n, 0, 0, 0);
      ok(`Hours → ${n}`);
      break;
    }

    case 'minutes':
    case 'min':
    case 'm': {
      const n = num(parts[1]);
      if (n == null || n < 0 || n > 59) { bad(`Invalid minutes "${parts[1]}"`); break; }
      const cur = ltcService.getTimecode();
      ltcService.setTimecode(cur?.hours ?? 0, n, cur?.seconds ?? 0, cur?.frame ?? 0);
      ok(`Minutes → ${n}`);
      break;
    }

    case 'seconds':
    case 'sec':
    case 's': {
      const n = num(parts[1]);
      if (n == null || n < 0 || n > 59) { bad(`Invalid seconds "${parts[1]}"`); break; }
      const cur = ltcService.getTimecode();
      ltcService.setTimecode(cur?.hours ?? 0, cur?.minutes ?? 0, n, cur?.frame ?? 0);
      ok(`Seconds → ${n}`);
      break;
    }

    case 'frame':
    case 'frames':
    case 'f': {
      const n = num(parts[1]);
      if (n == null || n < 0 || n >= FPS) { bad(`Invalid frame "${parts[1]}" (0–${FPS - 1})`); break; }
      const cur = ltcService.getTimecode();
      ltcService.setTimecode(cur?.hours ?? 0, cur?.minutes ?? 0, cur?.seconds ?? 0, n);
      ok(`Frame → ${n}`);
      break;
    }

    default:
      bad(`Unknown: "${verb}"  —  try: reset · set · hours · minutes · seconds · frame · clock`);
  }
}
