import { useEffect, useRef, useState } from 'react'
import { clearLogs, getLogs, openLogStream, type LogSummary } from '../api'
import LogDetail from '../components/LogDetail'

const PAGE_SIZE = 50

/** A token count / rate, or an em dash when the upstream reported none. */
function metric(value: number | null | undefined, unit: string): string {
  return value === null || value === undefined ? '—' : `${value}${unit}`
}

function statusBadge(status: number | null, error: string | null): JSX.Element {
  if (error && !status) {
    return <span className="badge badge-err">ERR</span>
  }
  if (!status) return <span className="badge badge-err">—</span>
  const cls =
    status < 300 ? 'badge-2xx' :
    status < 400 ? 'badge-3xx' :
    status < 500 ? 'badge-4xx' : 'badge-5xx'
  return <span className={`badge ${cls}`}>{status}</span>
}

export default function LogsView() {
  const [logs, setLogs] = useState<LogSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [liveMode, setLiveMode] = useState(false)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [clearing, setClearing] = useState(false)
  const [confirmClear, setConfirmClear] = useState(false)
  // How many log files the last clear deleted (the API counts files, one per UTC day).
  const [clearedFiles, setClearedFiles] = useState<number | null>(null)
  const esRef = useRef<EventSource | null>(null)
  const clearBtnRef = useRef<HTMLButtonElement>(null)
  const cancelClearRef = useRef<HTMLButtonElement>(null)

  // Initial load
  useEffect(() => {
    loadLogs()
  }, [])

  async function loadLogs(before?: string) {
    setLoading(true)
    setLoadError(null)
    try {
      const results = await getLogs({ limit: PAGE_SIZE, before })
      if (before) {
        setLogs((prev) => [...prev, ...results])
      } else {
        setLogs(results)
      }
      setHasMore(results.length === PAGE_SIZE)
    } catch (e: unknown) {
      setLoadError(String(e))
    } finally {
      setLoading(false)
    }
  }

  function loadMore() {
    const oldest = logs[logs.length - 1]
    if (oldest) loadLogs(oldest.id)
  }

  // Live tail toggle
  useEffect(() => {
    if (liveMode) {
      const es = openLogStream()
      esRef.current = es
      es.onmessage = (evt) => {
        try {
          const summary = JSON.parse(evt.data) as LogSummary
          setLogs((prev) => [summary, ...prev])
        } catch {
          // ignore malformed frames
        }
      }
      es.onerror = () => {
        // EventSource auto-reconnects; no action needed
      }
      return () => {
        es.close()
        esRef.current = null
      }
    }
  }, [liveMode])

  function toggleLive() {
    setLiveMode((v) => !v)
  }

  function refresh() {
    setClearedFiles(null)
    loadLogs()
  }

  // Clearing is bulk and irreversible, so it asks first in a dialog. Focus
  // starts on Cancel, never on the destructive button; Esc closes it.
  useEffect(() => {
    if (!confirmClear) return
    cancelClearRef.current?.focus()
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') closeClearDialog()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmClear])

  function closeClearDialog() {
    setConfirmClear(false)
    clearBtnRef.current?.focus()
  }

  async function handleClear() {
    closeClearDialog()
    setClearing(true)
    setClearedFiles(null)
    try {
      const { deleted } = await clearLogs()
      setLogs([])
      setHasMore(false)
      setClearedFiles(deleted)
    } catch (e: unknown) {
      setLoadError(String(e))
    } finally {
      setClearing(false)
    }
  }

  return (
    <div>
      <div className="page-head">
        <h1>Request Logs</h1>
        <div className="logs-toolbar">
          <button className="btn" onClick={refresh} disabled={loading}>
            Refresh
          </button>
          <button
            className={`btn ${liveMode ? '' : 'btn-primary'}`}
            onClick={toggleLive}
          >
            {liveMode ? (
              <>
                <span className="live-dot" />
                Stop Live Tail
              </>
            ) : (
              'Live Tail'
            )}
          </button>
          <button
            ref={clearBtnRef}
            className="btn btn-danger"
            onClick={() => setConfirmClear(true)}
            disabled={clearing || loading}
          >
            {clearing ? 'Clearing…' : 'Clear Logs'}
          </button>
          {clearedFiles !== null && (
            <span className="toolbar-msg" role="status">
              Deleted {clearedFiles} log {clearedFiles === 1 ? 'file' : 'files'}.
            </span>
          )}
          {liveMode && (
            <span className="live-status">
              <span className="live-dot" />
              Streaming new requests…
            </span>
          )}
        </div>
      </div>

      {loadError && <div className="alert-err">{loadError}</div>}

      <div className="table-wrap">
        <table className="log-table">
          <thead>
            <tr>
              <th>Time</th>
              <th>Method</th>
              <th>Path</th>
              <th>Status</th>
              <th className="num">Duration</th>
              <th className="num" title="Time to first token — first response byte">TTFT</th>
              <th className="num" title="Prompt tokens, as reported by the upstream">In</th>
              <th className="num" title="Generated tokens, as reported by the upstream">Out</th>
              <th className="num" title="Output tokens per second, as reported by the upstream">Tok/s</th>
              <th>Stream</th>
              <th>Error</th>
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 && !loading && (
              <tr>
                <td colSpan={11} className="table-empty">
                  No logs yet.
                </td>
              </tr>
            )}
            {logs.map((log) => (
              <tr key={log.id} onClick={() => setSelectedId(log.id)}>
                <td className="col-time">
                  {new Date(log.timestamp).toLocaleTimeString()}
                </td>
                <td>
                  <code>{log.method}</code>
                </td>
                <td className="col-path">
                  {log.path}
                </td>
                <td>{statusBadge(log.status, log.error)}</td>
                <td className="num col-metric">
                  {log.durationMs !== null ? `${log.durationMs}ms` : '—'}
                </td>
                <td className="num col-metric">{metric(log.stats?.ttftMs, 'ms')}</td>
                <td className="num col-metric">{metric(log.stats?.inputTokens, '')}</td>
                <td className="num col-metric">{metric(log.stats?.outputTokens, '')}</td>
                <td className="num col-metric">{metric(log.stats?.tokensPerSecond, '')}</td>
                <td>
                  {log.streaming && <span className="badge badge-stream">SSE</span>}
                </td>
                <td className="col-error">
                  {log.error ?? ''}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {loading && (
        <p className="table-footer muted-text">Loading…</p>
      )}

      {hasMore && !loading && (
        <div className="table-footer">
          <button className="btn" onClick={loadMore}>Load more</button>
        </div>
      )}

      {selectedId && (
        <LogDetail id={selectedId} onClose={() => setSelectedId(null)} />
      )}

      {confirmClear && (
        <div
          className="dialog-overlay"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeClearDialog()
          }}
        >
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="clear-logs-title"
            aria-describedby="clear-logs-body"
          >
            <h2 id="clear-logs-title" className="dialog-title">Clear request logs</h2>
            <p id="clear-logs-body" className="dialog-body">
              All request logs will be deleted. This cannot be undone.
            </p>
            <div className="dialog-actions">
              <button ref={cancelClearRef} className="btn" onClick={closeClearDialog}>
                Cancel
              </button>
              <button className="btn btn-danger-solid" onClick={handleClear}>
                Clear Logs
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
