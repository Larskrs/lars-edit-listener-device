import net from 'net'

export function startRosstalkService({
  host,
  port,
  command,
  display
}) {
  let socket = null
  let reconnectTimer = null
  let stopped = false
  let connected = false
  let statusCallback = null
  let lastCamera = null

  const pendingMessages = []

  function writeLog(message) {
    display?.addLog(`[rosstalk] ${message}`)
  }

  function writeError(message) {
    display?.addLog(`[rosstalk] ERROR: ${message}`)
  }

  function notify(status) {
    statusCallback?.(status)
  }

  function cleanupSocket() {
    if (!socket) return

    socket.removeAllListeners()
    socket.destroy()
    socket = null
    connected = false
  }

  function scheduleReconnect() {
    if (stopped) return

    clearTimeout(reconnectTimer)

    reconnectTimer = setTimeout(() => {
      connect()
    }, 5000)
  }

  function flushQueue() {
    if (!connected || !socket) return

    while (pendingMessages.length > 0) {
      const msg = pendingMessages.shift()

      try {
        socket.write(msg)
        writeLog(
          `flushed queued message: "${msg
            .toString()
            .replace('\r', '\\r')}"`
        )
      } catch (err) {
        writeError(`flush failed: ${err.message}`)
      }
    }
  }

  function connect() {
    if (stopped) return

    cleanupSocket()

    notify('connecting')
    writeLog(`connecting to ${host}:${port}`)

    const s = new net.Socket()

    socket = s

    s.setEncoding('ascii')
    s.setKeepAlive(true, 1000)
    s.setNoDelay(true)

    s.on('connect', () => {
      connected = true

      writeLog(`connected to ${host}:${port}`)

      notify('connected')

      flushQueue()
    })

    s.on('data', (data) => {
      writeLog(`RX: ${data.toString().trim()}`)
    })

    s.on('timeout', () => {
      writeError('socket timeout')

      cleanupSocket()

      notify('disconnected')

      scheduleReconnect()
    })

    s.on('error', (err) => {
      writeError(`socket error: ${err.message}`)
    })

    s.on('close', () => {
      connected = false
      socket = null

      writeError('connection closed')

      notify('disconnected')

      if (!stopped) {
        scheduleReconnect()
      }
    })

    s.connect(port, host)
  }

  connect()

  return {
    setCamera(inputNumber) {
      const finalCommand =
        command.replace('{input}', String(inputNumber)) + '\r'

      const buffer = Buffer.from(finalCommand, 'ascii')

      lastCamera = inputNumber

      writeLog(
        `TX: "${finalCommand.replace('\r', '\\r')}"`
      )

      if (!connected || !socket) {
        pendingMessages.push(buffer)

        writeError('queued command while disconnected')

        return false
      }

      try {
        socket.write(buffer, (err) => {
          if (err) {
            writeError(`write failed: ${err.message}`)
          } else {
            writeLog('message sent successfully')
          }
        })

        return true
      } catch (err) {
        writeError(`send failed: ${err.message}`)

        return false
      }
    },

    getLastCamera() {
      return lastCamera
    },

    onStatusChange(cb) {
      statusCallback = cb
    },

    stop() {
      stopped = true

      clearTimeout(reconnectTimer)

      cleanupSocket()

      writeLog('service stopped')

      notify('disconnected')
    },
  }
}