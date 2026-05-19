import { SHUTDOWN_TIMEOUT_MS } from './config.js';

export function installShutdownHandlers({ ltcService, larsEditService, rosstalkService, display }) {
  let shuttingDown = false;

  function shutdown() {
    if (shuttingDown) process.exit(1);
    shuttingDown = true;
    console.log('\nStopping…');

    larsEditService.stop();
    rosstalkService?.stop();
    display.stop();

    const killTimer = setTimeout(() => process.exit(0), SHUTDOWN_TIMEOUT_MS);
    killTimer.unref();

    ltcService.stop().then(() => process.exit(0));
  }

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
