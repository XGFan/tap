import { useEffect, useState } from 'react'
import { getConfig, type GatewayConfig } from './api'
import ThemeToggle from './components/ThemeToggle'
import ConfigView from './views/ConfigView'
import LogsView from './views/LogsView'

type Tab = 'config' | 'logs'

export default function App() {
  const [tab, setTab] = useState<Tab>('logs')
  const [config, setConfig] = useState<GatewayConfig | null>(null)
  const [configError, setConfigError] = useState<string | null>(null)

  useEffect(() => {
    getConfig()
      .then(setConfig)
      .catch((e: unknown) => setConfigError(String(e)))
  }, [])

  const showBanner = config === null ? configError !== null : !config.redact.enabled

  return (
    <div>
      <header className="topbar">
        <div className="topbar-inner">
          <span className="brand">LLM Gateway</span>
          <nav className="tabs" aria-label="Primary">
            <button
              className={`tab-btn ${tab === 'logs' ? 'active' : ''}`}
              aria-current={tab === 'logs' ? 'page' : undefined}
              onClick={() => setTab('logs')}
            >
              Logs
            </button>
            <button
              className={`tab-btn ${tab === 'config' ? 'active' : ''}`}
              aria-current={tab === 'config' ? 'page' : undefined}
              onClick={() => setTab('config')}
            >
              Config
            </button>
          </nav>
          <ThemeToggle />
        </div>
      </header>
      <main className="container">
        {showBanner && (
          <div className="warning-banner" role="alert">
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M8 2.2 14.2 13H1.8L8 2.2Z" />
              <path d="M8 6.2v3.3" />
              <circle cx="8" cy="11.4" r="0.6" fill="currentColor" stroke="none" />
            </svg>
            <span>
              {configError !== null
                ? 'Could not read gateway config — redaction state unknown. Assume logs are capturing credentials in plaintext.'
                : 'Logs capture request headers, query strings and bodies in plaintext, including Authorization / API keys. Redaction is off.'}
            </span>
          </div>
        )}
        {tab === 'config' ? (
          <ConfigView config={config} loadError={configError} onSaved={setConfig} />
        ) : (
          <LogsView />
        )}
      </main>
    </div>
  )
}
