import { useState } from 'react'
import { AlertTriangle, Check } from 'lucide-react'
import { useEvents } from '../App'

const STORAGE_KEY = 'acknowledged_routing_alerts'

function loadAcknowledged(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]')
    return Array.isArray(stored) ? stored.filter(id => typeof id === 'string') : []
  } catch {
    return []
  }
}

export default function AnomaliesPage() {
  const { events, historyStatus } = useEvents()
  const [acknowledged, setAcknowledged] = useState(loadAcknowledged)
  const failures = events.filter(event => !event.success)

  function acknowledge(id: string) {
    const next = [id, ...acknowledged.filter(previous => previous !== id)].slice(0, 200)
    setAcknowledged(next)
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch (error) {
      console.error('Failed to save routing alert acknowledgement:', error)
    }
  }

  return (
    <div className="space-y-8 pb-12">
      <div>
        <h2 className="text-4xl font-black font-display tracking-tight text-neo-dark mb-2 uppercase">Anomalies</h2>
        <p className="text-neo-dark/80 font-bold text-sm">Review failed provider requests recorded by this gateway.</p>
      </div>

      {historyStatus === 'loading' && <p role="status">Loading routing history…</p>}
      {historyStatus === 'error' && <p role="status">Could not load saved routing history. New alerts appear as they arrive.</p>}
      {historyStatus === 'ready' && failures.length === 0 && (
        <div className="bg-neo-green border-3 border-neo-dark shadow-neo-md text-center py-16">
          <AlertTriangle className="w-16 h-16 text-neo-dark mx-auto mb-4" />
          <p className="text-neo-dark font-black font-display uppercase text-xl">No failed requests</p>
        </div>
      )}

      <div className="space-y-4">
        {failures.map(event => (
          <div key={event.id} className="bg-white border-3 border-neo-dark shadow-neo-sm p-4 flex items-center justify-between gap-4">
            <div className="min-w-0">
              <span className="px-3 py-1 bg-neo-pink border-2 border-neo-dark text-white font-display font-black uppercase text-xs">{event.provider}</span>
              <p className="text-sm font-bold text-neo-dark/80 mt-2 break-words">{event.error_msg || 'Provider request failed'}</p>
              <p className="text-xs text-neo-dark/70">{new Date(event.timestamp * 1000).toLocaleString()}</p>
            </div>
            {acknowledged.includes(event.id) ? (
              <span className="text-sm text-neo-dark/70">Acknowledged</span>
            ) : (
              <button
                type="button"
                onClick={() => acknowledge(event.id)}
                className="flex items-center gap-2 p-3 bg-neo-green border-3 border-neo-dark text-neo-dark hover:bg-neo-yellow transition-all cursor-pointer"
              >
                <Check className="w-5 h-5" aria-hidden="true" />
                Acknowledge
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  )
}
