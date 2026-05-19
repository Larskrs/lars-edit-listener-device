import WebSocket from 'ws';
import { API_HOST, API_PROJECT_ID, ROSSTALK_TRACK_KIND } from '../src/config.js';

const RECONNECT_DELAY_MS  = 5_000;
const REFRESH_INTERVAL_MS = 60_000;

const PLAYBACK_EVENTS = new Set([
  'timeline.play',
  'timeline.pause',
  'timeline.seek',
  'timeline.tick',
]);

function effectiveTick(state) {
  if (!state || !state.playing) return state?.tick ?? 0;
  return state.tick + Math.round((Date.now() - state.receivedAt) * state.fps / 1000);
}

export function startLarsEditService({ ltcService, rosstalkService, display }) {
  if (!API_PROJECT_ID) {
    display.setServiceStatus('larsEdit', 'disconnected');
    return { stop: () => {} };
  }

  let ws              = null;
  let reconnectTimer  = null;
  let refreshTimer    = null;
  let stopped         = false;
  let currentProject  = null;
  let cameras         = new Map(); // cameraId → { id, input, ... }
  let lastCameraInput = null;

  // Mirrors display.selectedTimelineId; kept in sync via the onTimelineSelect callback.
  let selectedTimelineId = null;

  // When the user switches timelines, reset LTC to system clock and clear the
  // last-camera state so the next active camera fires a fresh command.
  display.onTimelineSelect = (id) => {
    selectedTimelineId = id;
    ltcService.resetToSystemClock();
    lastCameraInput = null;
  };

function getActiveItem(items, currentMs) {
  let active = null

  for (const it of items) {
    const start = +it.startMs
    const end = start + +it.durationMs

    if (!Number.isFinite(start) || !Number.isFinite(end)) continue

    if (start <= currentMs) active = it
    else break
  }

  if (!active) return null

  const start = +active.startMs
  const end = start + +active.durationMs

  return currentMs >= start && currentMs < end ? active : null
}

  // ── camera switching ──────────────────────────────────────────────────────
function handleCameraSwitch(payload) {
  if (!rosstalkService) return
  if (!payload.playing) return

  const tl = currentProject?.timelines?.find(
    (t) => t.id === payload.timelineId
  )
  if (!tl) return

  const { tick, fps } = payload

  for (const track of tl.tracks ?? []) {
    if (track.kind !== ROSSTALK_TRACK_KIND) continue

    const items = track.items ?? []

    const currentMs  = (tick / fps) * 1000;

    const active = payload
          ? items.find((it) => it.startMs <= currentMs && currentMs < it.startMs + it.durationMs)
          : null;

    if (!active) continue

    const camera = active.data.cameraId
      ? cameras.get(active.data.cameraId)
      : null

    const inputNum = camera?.input
    if (inputNum == null) continue

    if (inputNum !== lastCameraInput) {
      lastCameraInput = inputNum

      const sent = rosstalkService.setCamera(inputNum)

      if (sent) display.setLastCamera(inputNum)
    }

    break
  }
}

  // ── data fetching ─────────────────────────────────────────────────────────
  async function fetchProject() {
    try {
      const res = await fetch(`http://${API_HOST}/api/projects/${API_PROJECT_ID}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      currentProject = await res.json();
      display.setProject(currentProject);

      // Auto-select the first timeline if the current selection is missing.
      const tls = currentProject.timelines ?? [];
      const stillValid = tls.some((t) => t.id === display.selectedTimelineId);
      if (!stillValid && tls.length > 0) {
        // Set both sides directly — don't call onTimelineSelect since we own it.
        display.selectedTimelineId = tls[0].id;
        selectedTimelineId         = tls[0].id;
      }
    } catch (err) {
      process.stderr.write(`[lars-edit] Project fetch error: ${err.message}\n`);
    }
  }

  async function fetchCameras() {
    try {
      const res = await fetch(`http://${API_HOST}/api/projects/${API_PROJECT_ID}/cameras`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      cameras = new Map(list.map((c) => [c.id, c]));
    } catch (err) {
      process.stderr.write(`[lars-edit] Camera fetch error: ${err.message}\n`);
    }
  }

  async function refresh() {
    await Promise.all([fetchProject(), fetchCameras()]);
  }

  // ── WebSocket ─────────────────────────────────────────────────────────────
  function connect() {
    ws = new WebSocket(`ws://${API_HOST}/socket`);

    ws.on('open', () => {
      display.setConnected(true);
      ws.send(JSON.stringify({ type: 'subscribe', projectId: API_PROJECT_ID }));
      refresh();
    });

    ws.on('message', (data) => {
      let msg;
      try { msg = JSON.parse(data.toString()); } catch { return; }

      if (msg.type !== 'event') return;
      const { type, payload } = msg.event;

      if (!PLAYBACK_EVENTS.has(type)) return;

      // Always update the TUI state for every timeline so all rows stay live.
      display.updateState(payload);

      // Only drive LTC and Rosstalk from the selected timeline.
      if (selectedTimelineId && payload.timelineId !== selectedTimelineId) return;

      ltcService.pushPlaybackState(payload);
      handleCameraSwitch(payload);
    });

    ws.on('close', () => {
      display.setConnected(false);
      if (stopped) return;
      ltcService.resetToSystemClock();
      reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
    });

    ws.on('error', (err) => {
      process.stderr.write(`[lars-edit] ${err.message}\n`);
    });
  }

  connect();
  refreshTimer = setInterval(refresh, REFRESH_INTERVAL_MS);

  return {
    stop() {
      stopped = true;
      clearTimeout(reconnectTimer);
      clearInterval(refreshTimer);
      ws?.terminate();
    },
  };
}
