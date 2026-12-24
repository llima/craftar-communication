// Logging with a fixed union of event names. The worker's orca API's log method
// is the only logger, passed to makeLog. No other file should log directly.

export type LogEvent =
  | 'started'
  | 'connected'
  | 'offline'
  | 'refused'
  | 'channel_failed'
  | 'orca_failed'
  | 'store_failed'
  | 'setup_failed'
  | 'internal'

export function makeLog(
  write: (line: string) => void
): (event: LogEvent, numbers?: Record<string, number>) => void {
  return (event, numbers) => {
    const parts: string[] = [event]
    if (numbers) {
      for (const [k, v] of Object.entries(numbers)) {
        parts.push(`${k}=${v}`)
      }
    }
    write(parts.join(' '))
  }
}
