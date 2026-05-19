// ── ANSI helpers ──────────────────────────────────────────────────────────
const USE_COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const sgr  = (code) => (USE_COLOR ? `\x1B[${code}m` : '');
const wrap = (code, s) => `${sgr(code)}${s}${sgr(0)}`;

const dim    = (s) => wrap('2',  s);
const bold   = (s) => wrap('1',  s);
const red    = (s) => wrap('31', s);
const green  = (s) => wrap('32', s);
const yellow = (s) => wrap('33', s);
const cyan   = (s) => wrap('36', s);
const grey   = (s) => wrap('90', s);

const UP_CLEAR    = (n) => `\x1B[${n}A\r\x1B[0J`;
const HIDE_CURSOR = '\x1B[?25l';
const SHOW_CURSOR = '\x1B[?25h';
const COL         = (n) => (USE_COLOR ? `\x1B[${n}G` : '');

const MAX_LOGS = 8;

// ── formatting ────────────────────────────────────────────────────────────
function pad2(n) {
  return String(Math.max(0, Math.floor(n))).padStart(2, '0');
}

function formatTc(tick, fps) {
  const totalSec = Math.floor(tick / fps);
  const hh = pad2(totalSec / 3600);
  const mm = pad2((totalSec % 3600) / 60);
  const ss = pad2(totalSec % 60);
  const ff = pad2(tick % fps);
  return `${hh}:${mm}:${ss}:${ff}`;
}

function formatCountdown(millis) {
  if (millis == null || !isFinite(millis)) return '   —   ';
  const ms    = Math.max(0, Math.floor(millis));
  const hours = Math.floor(ms / 3_600_000);
  const mins  = Math.floor(ms / 60_000) % 60;
  const secs  = Math.floor(ms / 1_000) % 60;
  const frac  = ms % 1000;
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}.${String(frac).padStart(3, '0')}`;
}

function clip(str, len) {
  const s = str ?? '';
  return s.length > len ? s.slice(0, len - 1) + '…' : s;
}

function padR(str, len) {
  return clip(str, len).padEnd(len);
}

function effectiveTick(state) {
  if (!state || !state.playing) return state?.tick ?? 0;
  return state.tick + Math.round((Date.now() - state.receivedAt) * state.fps / 1000);
}

function systemTc() {
  const n = new Date();
  return `${pad2(n.getHours())}:${pad2(n.getMinutes())}:${pad2(n.getSeconds())}:00`;
}

const CURSOR_TO = (row, col = 1) => `\x1B[${row};${col}H`;
const CLEAR_LINE = '\x1B[2K';

// ── display ───────────────────────────────────────────────────────────────
export class TerminalDisplay {
  /**
   * @param {object} opts
   * @param {string} opts.host        - Lars Edit host:port
   * @param {string} opts.projectId   - Lars Edit project ID
   * @param {object} [opts.services]  - { ltc: bool, rosstalk: bool }
   * @param {string} [opts.trackKind] - track.kind value that marks camera tracks
   */
  constructor({ host, projectId, services = {}, trackKind = 'camera', ltcMode = 'slave' }) {
    this.host      = host;
    this.projectId = projectId;
    this.services  = { ltc: true, rosstalk: false, larsEdit: true, ...services };
    this.trackKind = trackKind;
    this.ltcMode   = ltcMode;

    this.project            = null;
    this.states             = new Map(); // timelineId → playback state
    this.connected          = false;
    this.serviceStatuses    = new Map();
    this.lastCamera         = null;
    this.logs               = []; // newest first, capped at MAX_LOGS
    this.selectedTimelineId = null;
    this.onTimelineSelect   = null; // (timelineId) => void
    this.onCommand          = null; // (cmdString: string) => void
    this.getLtcTimecode     = null; // () => { hours, minutes, seconds, frame } | null
    this.ltcPaused          = false;

    this._cmdBuffer  = '';
    this._cmdHistory = [];   // oldest → newest
    this._historyPos = -1;   // -1 = not browsing; 0 = most-recent entry

    this.previousLines = [];
    this.timer       = null;
    this._W          = 80;
    this._origStderr = null;
    this._keyHandler = null;
    
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────

  start() {
    process.stdout.write(HIDE_CURSOR);
    this._setupKeyInput();
    this.timer = setInterval(() => this.render(), 250);
    this.render();
  }

  stop() {
    clearInterval(this.timer);
    this._teardownKeyInput();
    this._restoreStderr();
    process.stdout.write(SHOW_CURSOR + '\n');
  }

  /**
   * Redirect stderr into the TUI log section so service errors don't corrupt
   * the display. Restored automatically on stop().
   */
  captureStderr() {
    this._origStderr = process.stderr.write.bind(process.stderr);
    process.stderr.write = (chunk, encoding, callback) => {
      const msg = (Buffer.isBuffer(chunk) ? chunk.toString() : String(chunk)).trim();
      if (msg) this.addLog(msg);
      if (typeof encoding === 'function') encoding();
      else if (typeof callback === 'function') callback();
      return true;
    };
  }

  _restoreStderr() {
    if (this._origStderr) {
      process.stderr.write = this._origStderr;
      this._origStderr = null;
    }
  }

  // ── keyboard input ────────────────────────────────────────────────────────

  _setupKeyInput() {
    if (!process.stdin.isTTY) return;
    this._keyHandler = (key) => this._handleKey(key);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', this._keyHandler);
  }

  _teardownKeyInput() {
    if (!this._keyHandler) return;
    process.stdin.removeListener('data', this._keyHandler);
    this._keyHandler = null;
    if (process.stdin.isTTY) {
      try { process.stdin.setRawMode(false); } catch {}
      process.stdin.pause();
    }
  }

  _handleKey(key) {
    // Ctrl+C
    if (key === '\x03') {
      this._teardownKeyInput();
      process.kill(process.pid, 'SIGINT');
      return;
    }

    // Escape — clear the command buffer
    if (key === '\x1B') {
      this._cmdBuffer = '';
      this.render();
      return;
    }

    // Enter — execute command and push to history
    if (key === '\r' || key === '\n') {
      const cmd = this._cmdBuffer.trim();
      this._cmdBuffer  = '';
      this._historyPos = -1;
      if (cmd) {
        // Avoid consecutive duplicates
        if (this._cmdHistory[this._cmdHistory.length - 1] !== cmd) {
          this._cmdHistory.push(cmd);
          if (this._cmdHistory.length > 50) this._cmdHistory.shift();
        }
        this.onCommand?.(cmd);
      }
      this.render();
      return;
    }

    // Backspace / Delete
    if (key === '\x7F' || key === '\x08') {
      if (this._cmdBuffer.length > 0) {
        this._cmdBuffer  = this._cmdBuffer.slice(0, -1);
        this._historyPos = -1;
        this.render();
      }
      return;
    }

    // ↑ / ↓ — command history
    if (key === '\x1B[A') { this._historyUp();   return; }
    if (key === '\x1B[B') { this._historyDown(); return; }

    // Number keys — timeline selection (only when buffer is empty)
    if (this._cmdBuffer.length === 0) {
      const n = parseInt(key, 10);
      if (n >= 1 && n <= 9) { this._selectByIndex(n - 1); return; }
    }

    // Ignore other escape sequences (function keys, etc.)
    if (key.startsWith('\x1B')) return;

    // Printable characters → append to command buffer
    if (key.length >= 1 && key >= ' ') {
      this._historyPos = -1;
      this._cmdBuffer += key;
      this.render();
    }
  }

  _historyUp() {
    if (this._cmdHistory.length === 0) return;
    this._historyPos = Math.min(this._historyPos + 1, this._cmdHistory.length - 1);
    this._cmdBuffer  = this._cmdHistory[this._cmdHistory.length - 1 - this._historyPos];
    this.render();
  }

  _historyDown() {
    if (this._historyPos <= 0) {
      this._historyPos = -1;
      this._cmdBuffer  = '';
    } else {
      this._historyPos--;
      this._cmdBuffer = this._cmdHistory[this._cmdHistory.length - 1 - this._historyPos];
    }
    this.render();
  }

  _cycleNext() {
    const tls = this.project?.timelines ?? [];
    if (tls.length < 2) return;
    const idx  = tls.findIndex((t) => t.id === this.selectedTimelineId);
    this._selectTimeline(tls[(idx + 1) % tls.length].id);
  }

  _cyclePrev() {
    const tls = this.project?.timelines ?? [];
    if (tls.length < 2) return;
    const idx  = tls.findIndex((t) => t.id === this.selectedTimelineId);
    this._selectTimeline(tls[(idx - 1 + tls.length) % tls.length].id);
  }

  _selectByIndex(idx) {
    const tls = this.project?.timelines ?? [];
    if (idx < tls.length) this._selectTimeline(tls[idx].id);
  }

  _selectTimeline(timelineId) {
    if (timelineId === this.selectedTimelineId) return;
    this.selectedTimelineId = timelineId;
    this.onTimelineSelect?.(timelineId);
    this.render();
  }

  // ── public state setters ──────────────────────────────────────────────────

  setConnected(connected) {
    this.connected = connected;
    this.setServiceStatus('larsEdit', connected ? 'connected' : 'disconnected');
  }

  setProject(project) {
    this.project = project;
    this.render();
  }

  updateState(state) {
    this.states.set(state.timelineId, { ...state, receivedAt: Date.now() });
    this.render();
  }

  setServiceStatus(name, status) {
    this.serviceStatuses.set(name, status);
    this.render();
  }

  setLastCamera(inputNumber) {
    this.lastCamera = inputNumber;
    this.render();
  }

  setLtcPaused(paused) {
    this.ltcPaused = paused;
    this.render();
  }

  addLog(message) {
    const ts = new Date().toTimeString().slice(0, 8);
    this.logs.unshift(`${dim(ts)}  ${message}`);
    if (this.logs.length > MAX_LOGS) this.logs.length = MAX_LOGS;
    this.render();
  }

  // ── rendering ─────────────────────────────────────────────────────────────


  render() {
    const lines = this._build();
    
    // first render
    if (this.previousLines.length === 0) {
      process.stdout.write('\x1B[2J'); // clear screen
    }
  
    let out = '';
  
    const max = Math.max(
      lines.length,
      this.previousLines.length
    );
  
    for (let i = 0; i < max; i++) {
      const prev = this.previousLines[i];
      const next = lines[i];
    
      // unchanged line
      if (prev === next) continue;
    
      // move cursor to line
      out += CURSOR_TO(i + 1, 1);
    
      // clear line
      out += CLEAR_LINE;
    
      // write new content
      if (next != null) {
        out += next;
      }
    }
  
    process.stdout.write(out);
  
    this.previousLines = lines;
  }

  _build() {
    const W     = Math.min(process.stdout.columns || 80, 120);
    this._W     = W;
    const inner = W - 2;

    const hrTop = grey('┌' + '─'.repeat(inner) + '┐');
    const hrMid = grey('├' + '─'.repeat(inner) + '┤');
    const hrBot = grey('└' + '─'.repeat(inner) + '┘');
    const lines = [];

    // ── header ────────────────────────────────────────────────────────────
    const dot    = this.connected ? green('●') : red('○');
    const status = this.connected ? bold('LIVE') : dim('OFFLINE');
    const host   = this.host ? dim(`ws://${this.host}`) : '';
    const ltcTc  = this.getLtcTimecode?.();
    const clock  = ltcTc
      ? bold(`${pad2(ltcTc.hours)}:${pad2(ltcTc.minutes)}:${pad2(ltcTc.seconds)}:${pad2(ltcTc.frame)}`)
      : dim(systemTc());

    lines.push(hrTop);
    lines.push(this._row(` ${bold('Lars Edit LTC')}   ${dot} ${status}   ${host}   ${clock}`));

    // ── services row ──────────────────────────────────────────────────────
    lines.push(hrMid);
    lines.push(this._row(' ' + this._buildServicesText()));

    if (!this.projectId) {
      lines.push(hrMid);
      lines.push(this._row(` ${dim('No project configured — streaming system clock.')}`));
      this._appendLogs(lines, hrMid, hrBot);
      return lines;
    }

    if (!this.project) {
      lines.push(hrMid);
      lines.push(this._row(` ${dim(`Connecting to project ${this.projectId}…`)}`));
      this._appendLogs(lines, hrMid, hrBot);
      return lines;
    }

    lines.push(hrMid);
    lines.push(this._row(` ${dim('Project')}  ${bold(this.project.name)}`));

    // ── timelines ─────────────────────────────────────────────────────────
    const timelines = this.project.timelines ?? [];
    if (timelines.length === 0) {
      lines.push(this._row(` ${dim('(no timelines)')}`));
      this._appendLogs(lines, hrMid, hrBot);
      return lines;
    }

    const C1 = 22;
    const C2 = 26;
    const C3 = 12;

    for (let i = 0; i < timelines.length; i++) {
      const tl         = timelines[i];
      const isSelected = tl.id === this.selectedTimelineId;
      const state      = this.states.get(tl.id);
      const fps        = state?.fps ?? tl.fps ?? 25;
      const tick       = effectiveTick(state);
      const currentMs  = (tick / fps) * 1000;

      let playBadge;
      if (!state)             playBadge = dim('— NO SIGNAL —');
      else if (state.playing) playBadge = green('▶ PLAYING');
      else                    playBadge = yellow('⏸ PAUSED');

      const tc       = state ? cyan(bold(formatTc(tick, fps))) : dim('--:--:--:--');
      const fpsBadge = state ? dim(` @ ${fps}fps`) : '';
      const camBadge = isSelected && this.services.rosstalk && this.lastCamera != null
        ? `   ${grey('→')} ${bold('CAM ' + this.lastCamera)}`
        : '';

      // Timeline header — number label, name, LTC badge for selected
      const numLabel  = grey(`[${i + 1}]`);
      const tlName    = clip(tl.name, 44);
      const ltcBadge  = isSelected ? `  ${bold(green('◀ LTC'))}` : '';

      lines.push(hrMid);
      lines.push(this._row(
        ` ${bold('▸')} ${numLabel} ${isSelected ? bold(tlName) : dim(tlName)}${ltcBadge}`
      ));
      lines.push(this._row(`   ${playBadge}   ${tc}${fpsBadge}${camBadge}`));

      // track table header
      lines.push(this._row(
        '   ' + grey(
          padR('Track', C1)       + ' │ ' +
          padR('Active clip', C2) + ' │ ' +
          'Next in'
        )
      ));
      lines.push(this._row(
        '   ' + grey(
          '─'.repeat(C1) + '─┼─' +
          '─'.repeat(C2) + '─┼─' +
          '─'.repeat(C3)
        )
      ));

      const tracks = tl.tracks ?? [];
      if (tracks.length === 0) {
        lines.push(this._row('   ' + dim('(no tracks)')));
        continue;
      }

      for (const track of tracks) {
        const items = track.items ?? [];
        const isCam = this._isCameraTrack(track);

        const active = state
          ? items.find((it) => it.startMs <= currentMs && currentMs < it.startMs + it.durationMs)
          : null;

        let nextMs = null;
        if (state && active) {
          nextMs = active.startMs + active.durationMs - currentMs;
        } else if (state) {
          const next = items
            .filter((it) => it.startMs > currentMs)
            .sort((a, b) => a.startMs - b.startMs)[0];
          if (next) nextMs = next.startMs - currentMs;
        }

        const trackLabel = padR(track.name ?? '(unnamed)', C1);
        const clipLabel  = active ? padR(active.name ?? '(unnamed)', C2) : padR('—', C2);
        const cdLabel    = state && nextMs != null ? padR(formatCountdown(nextMs), C3) : padR('—', C3);

        const nameCell = isCam ? cyan(trackLabel) : (active ? trackLabel : dim(trackLabel));
        const clipCell = active ? clipLabel : dim(clipLabel);
        const cdCell   = nextMs != null && nextMs < 5_000
          ? yellow(cdLabel)
          : (state ? cdLabel : dim(cdLabel));

        lines.push(this._row(
          '   ' + nameCell + grey(' │ ') + clipCell + grey(' │ ') + cdCell
        ));
      }
    }

    this._appendLogs(lines, hrMid, hrBot);

    if (process.stdin.isTTY && timelines.length > 1) {
      const numHint = timelines.length <= 9 ? `[1-${timelines.length}]` : '[↑↓]';
      lines.push(dim(`  ${numHint} or [↑↓] switch timeline`));
    }

    return lines;
  }

  _appendLogs(lines, hrMid, hrBot) {
    if (this.logs.length > 0) {
      lines.push(hrMid);
      for (const entry of this.logs) {
        lines.push(this._row(' ' + entry));
      }
    }
    // Command input — always shown at the bottom of the box
    lines.push(hrMid);
    const cmdContent = this._cmdBuffer
      ? this._cmdBuffer + dim('▌')
      : dim('pause · play · reset · set HH:MM:SS:FF · hours N · minutes N · clock');
    lines.push(this._row(' ' + grey('> ') + cmdContent));
    lines.push(hrBot);
  }

  _buildServicesText() {
    const parts = [];

    if (this.services.ltc) {
      const modeBadge   = this.ltcMode === 'master' ? cyan(' MASTER') : dim(' SLAVE');
      const pausedBadge = this.ltcPaused ? yellow('  ⏸ PAUSED') : '';
      parts.push(`${green('●')} ${bold('LTC')}${modeBadge}${pausedBadge}`);
    } else {
      parts.push(`${grey('○')} ${dim('LTC')}`);
    }

    if (!this.services.larsEdit) {
      parts.push(`${grey('○')} ${dim('Lars Edit')}`);
    } else if (this.projectId) {
      const s   = this.serviceStatuses.get('larsEdit');
      const dot = s === 'connected'    ? green('●')
                : s === 'disconnected' ? red('○')
                : yellow('○');
      parts.push(`${dot} ${bold('Lars Edit')}`);
    } else {
      parts.push(`${grey('○')} ${dim('Lars Edit')}`);
    }

    if (this.services.rosstalk) {
      const s   = this.serviceStatuses.get('rosstalk');
      const dot = s === 'connected'    ? green('●')
                : s === 'disconnected' ? red('○')
                : yellow('○');
      const cam = this.lastCamera != null ? dim(`  CAM ${this.lastCamera}`) : '';
      parts.push(`${dot} ${bold('Rosstalk')}${cam}`);
    } else {
      parts.push(`${grey('○')} ${dim('Rosstalk')}`);
    }

    return parts.join('   ');
  }

  _isCameraTrack(track) {
    return track.kind === this.trackKind;
  }

  _row(content) {
    const left  = grey('│');
    const right = COL(this._W) + grey('│');
    return left + content + right;
  }
}
