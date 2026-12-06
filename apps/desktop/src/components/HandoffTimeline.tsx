import { useState, useEffect, useCallback } from 'react'
import { invoke } from '@tauri-apps/api/core'
import {
  History,
  Pin,
  PinOff,
  Trash2,
  RefreshCw,
  GitCommit,
  FileEdit,
  AlertTriangle,
  ArrowRight,
  StickyNote,
  Eye,
  Settings2,
  Check,
} from 'lucide-react'
import { useToast } from '../contexts/ToastContext'

export interface HandoffRecord {
  id: string
  project_id: string
  session_key: string
  harness: string
  started_at: number
  sealed_at: number
  seal_reason: string
  branch_start: string
  branch_end: string
  commits: string[]
  files_touched: string[]
  diff_stat: string
  uncommitted: string
  turn_count: number
  models_used: string[]
  objective?: string | null
  summary?: string | null
  open_threads: string[]
  next_step?: string | null
  user_note?: string | null
  pinned: boolean
}

export interface HandoffSettings {
  enabled: boolean
  llm_summary_enabled: boolean
  capture_objective: boolean
  replay_enabled: boolean
  replay_count: number
  idle_timeout_secs: number
  summary_model: string
}

function formatDuration(secs: number): string {
  if (secs < 60) return `${secs}s`
  if (secs < 3600) return `${Math.floor(secs / 60)}m`
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  return m === 0 ? `${h}h` : `${h}h ${m}m`
}

function formatWhen(ts: number): string {
  if (!ts) return 'unknown'
  const age = Math.max(0, Math.floor(Date.now() / 1000) - ts)
  if (age < 3600) return `${Math.floor(age / 60)}m ago`
  if (age < 86400) return `${Math.floor(age / 3600)}h ago`
  if (age < 7 * 86400) return `${Math.floor(age / 86400)}d ago`
  return new Date(ts * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC'
}

interface Props {
  projectId: string
  compact?: boolean
}

export default function HandoffTimeline({ projectId, compact = false }: Props) {
  const toast = useToast()
  const [handoffs, setHandoffs] = useState<HandoffRecord[]>([])
  const [settings, setSettings] = useState<HandoffSettings | null>(null)
  const [loading, setLoading] = useState(false)
  const [showSettings, setShowSettings] = useState(false)
  const [preview, setPreview] = useState<string | null>(null)
  const [editingNote, setEditingNote] = useState<string | null>(null)
  const [noteDraft, setNoteDraft] = useState('')

  const load = useCallback(async () => {
    if (!projectId) return
    setLoading(true)
    try {
      const [records, cfg] = await Promise.all([
        invoke<HandoffRecord[]>('list_handoffs', { projectId }),
        invoke<HandoffSettings>('get_handoff_settings'),
      ])
      setHandoffs(records)
      setSettings(cfg)
    } catch (err) {
      toast.error('Could not load session handoffs', String(err))
    } finally {
      setLoading(false)
    }
  }, [projectId, toast])

  useEffect(() => {
    load()
  }, [load])

  const togglePin = async (h: HandoffRecord) => {
    try {
      await invoke<HandoffRecord>('set_handoff_pinned', { handoffId: h.id, pinned: !h.pinned })
      toast.success(h.pinned ? 'Handoff unpinned' : 'Handoff pinned', h.pinned ? undefined : 'It will always be replayed and never auto-evicted.')
      load()
    } catch (err) {
      toast.error('Could not update pin', String(err))
    }
  }

  const remove = async (h: HandoffRecord) => {
    try {
      await invoke('delete_handoff', { handoffId: h.id })
      toast.success('Handoff deleted')
      load()
    } catch (err) {
      toast.error('Could not delete handoff', String(err))
    }
  }

  const saveNote = async (h: HandoffRecord) => {
    try {
      await invoke<HandoffRecord>('set_handoff_note', { handoffId: h.id, note: noteDraft || null })
      setEditingNote(null)
      setNoteDraft('')
      toast.success('Note saved', 'It will be replayed with this handoff.')
      load()
    } catch (err) {
      toast.error('Could not save note', String(err))
    }
  }

  const showReplayPreview = async () => {
    try {
      const md = await invoke<string>('preview_handoff_replay', { projectId })
      setPreview(md)
    } catch (err) {
      toast.error('Could not build preview', String(err))
    }
  }

  const patchSettings = async (patch: Partial<HandoffSettings>) => {
    if (!settings) return
    try {
      const updated = await invoke<HandoffSettings>('save_handoff_settings', {
        settings: { ...settings, ...patch },
      })
      setSettings(updated)
      toast.success('Handoff settings saved')
    } catch (err) {
      toast.error('Could not save settings', String(err))
    }
  }

  const replayedCount = Math.min(settings?.replay_count ?? 2, handoffs.length)

  return (
    <div className="space-y-4 flex flex-col">
      {/* Header */}
      <div className="flex items-center justify-between bg-white p-3 border-3 border-neo-dark shadow-neo-sm flex-wrap gap-2">
        <h3 className="text-base font-black font-display uppercase tracking-tight text-neo-dark flex items-center gap-2">
          <History className="w-4 h-4" /> Session Handoffs ({handoffs.length})
        </h3>
        <div className="flex items-center gap-2">
          <button
            onClick={showReplayPreview}
            className="flex items-center gap-1 bg-neo-cyan text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
            title="Preview the handoffs selected for replay"
          >
            <Eye className="w-3.5 h-3.5" /> Preview Replay
          </button>
          <button
            onClick={() => setShowSettings((v) => !v)}
            className="flex items-center gap-1 bg-white text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
          >
            <Settings2 className="w-3.5 h-3.5" /> Settings
          </button>
          <button
            onClick={load}
            className="flex items-center gap-1 bg-neo-yellow text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Explainer / replay status */}
      <div className="p-3 bg-neo-yellow/20 border-3 border-neo-dark">
        <p className="text-[11px] font-mono font-bold text-neo-dark/80 leading-relaxed">
          KeyKing saves a local record of commits, touched files, and uncommitted work when a session ends.
          {settings?.enabled && settings.replay_enabled && handoffs.length > 0 && (
            <>
              {' '}
              <span className="bg-neo-green px-1.5 py-0.5 border border-neo-dark font-black">
                Next session replays up to {replayedCount} of {handoffs.length}.
              </span>
            </>
          )}
        </p>
      </div>

      {/* Settings panel */}
      {showSettings && settings && (
        <div className="p-4 bg-white border-3 border-neo-dark shadow-neo-sm space-y-3">
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.enabled}
              onChange={(e) => patchSettings({ enabled: e.target.checked })}
              className="w-4 h-4 border-2 border-neo-dark cursor-pointer"
            />
            <span className="text-xs font-display font-black uppercase">Capture session handoffs</span>
          </label>

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.llm_summary_enabled}
              disabled={!settings.enabled}
              onChange={(e) => patchSettings({ llm_summary_enabled: e.target.checked })}
              className="w-4 h-4 mt-0.5 border-2 border-neo-dark cursor-pointer"
            />
            <span className="text-xs font-display font-black uppercase">
              AI narrative summaries
              <span className="block font-mono font-bold normal-case text-[10px] text-neo-dark/60 mt-0.5">
                Sends captured details to your model provider in an extra request after each session.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.capture_objective}
              disabled={!settings.enabled}
              onChange={(e) => patchSettings({ capture_objective: e.target.checked })}
              className="w-4 h-4 mt-0.5 border-2 border-neo-dark cursor-pointer"
            />
            <span className="text-xs font-display font-black uppercase">
              Record session objective
              <span className="block font-mono font-bold normal-case text-[10px] text-neo-dark/60 mt-0.5">
                Saves the opening instruction locally. Replay and AI summaries can send it to your model provider.
              </span>
            </span>
          </label>

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.replay_enabled}
              disabled={!settings.enabled}
              onChange={(e) => patchSettings({ replay_enabled: e.target.checked })}
              className="w-4 h-4 mt-0.5 border-2 border-neo-dark cursor-pointer"
            />
            <span className="text-xs font-display font-black uppercase">
              Automatically replay handoffs
              <span className="block font-mono font-bold normal-case text-[10px] text-neo-dark/60 mt-0.5">
                Includes recent handoffs in the next session's request to your model provider.
              </span>
            </span>
          </label>

          <div className="flex items-center gap-3 flex-wrap">
            <label className="text-xs font-display font-black uppercase flex items-center gap-2">
              Replay depth:
              <select
                value={settings.replay_count}
                disabled={!settings.enabled || !settings.replay_enabled}
                onChange={(e) => patchSettings({ replay_count: Number(e.target.value) })}
                className="px-2 py-1 bg-neo-bg border-2 border-neo-dark font-mono font-bold text-xs cursor-pointer"
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <option key={n} value={n}>
                    {n} session{n === 1 ? '' : 's'}
                  </option>
                ))}
              </select>
            </label>

            <label className="text-xs font-display font-black uppercase flex items-center gap-2">
              Idle seal after:
              <select
                value={settings.idle_timeout_secs}
                onChange={(e) => patchSettings({ idle_timeout_secs: Number(e.target.value) })}
                className="px-2 py-1 bg-neo-bg border-2 border-neo-dark font-mono font-bold text-xs cursor-pointer"
              >
                {[600, 1800, 3600, 7200].map((n) => (
                  <option key={n} value={n}>
                    {n / 60} min
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>
      )}

      {/* Replay preview */}
      {preview !== null && (
        <div className="p-4 bg-neo-bg border-3 border-neo-dark shadow-neo-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-xs font-display font-black uppercase">Injected into the next session</span>
            <button
              onClick={() => setPreview(null)}
              className="text-xs font-display font-black uppercase px-2 py-1 border-2 border-neo-dark bg-white hover:-translate-y-0.5 transition-all cursor-pointer"
            >
              Close
            </button>
          </div>
          <pre className="text-[11px] font-mono whitespace-pre-wrap max-h-72 overflow-y-auto bg-white p-3 border-2 border-neo-dark">
            {preview}
          </pre>
        </div>
      )}

      {/* Timeline */}
      {handoffs.length === 0 ? (
        <div className="p-6 bg-white border-3 border-neo-dark shadow-neo-sm text-center">
          <History className="w-8 h-8 mx-auto text-neo-dark/30 mb-2" />
          <p className="text-xs font-display font-black uppercase text-neo-dark/70">
            No sealed sessions yet
          </p>
          <p className="text-[11px] font-mono font-bold text-neo-dark/50 mt-1">
            Launch a harness through KeyKing. When it exits, the session is sealed here.
          </p>
        </div>
      ) : (
        <div className={`space-y-3 overflow-y-auto pr-1 ${compact ? 'max-h-[calc(100vh-380px)]' : ''}`}>
          {handoffs.map((h) => (
            <div
              key={h.id}
              className={`p-3 bg-white border-3 border-neo-dark shadow-neo-sm space-y-2 ${
                h.pinned ? 'border-l-8 border-l-neo-yellow' : ''
              }`}
            >
              {/* Row header */}
              <div className="flex items-start justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="bg-neo-dark text-white text-[10px] font-mono font-bold px-2 py-0.5">
                    {formatWhen(h.sealed_at)}
                  </span>
                  <span className="bg-neo-cyan text-neo-dark text-[10px] font-mono font-bold px-2 py-0.5 border border-neo-dark">
                    {h.harness}
                  </span>
                  <span className="text-[10px] font-mono font-bold text-neo-dark/70">
                    {formatDuration(h.sealed_at - h.started_at)} · {h.turn_count} turns ·{' '}
                    {h.branch_end || 'non-git'}
                  </span>
                  {h.seal_reason === 'idle_timeout' && (
                    <span className="bg-neo-bg text-neo-dark/70 text-[10px] font-mono font-bold px-1.5 py-0.5 border border-neo-dark">
                      idle-sealed
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => togglePin(h)}
                    className="p-1.5 border-2 border-neo-dark bg-white hover:bg-neo-yellow transition-all cursor-pointer"
                    title={h.pinned ? 'Unpin' : 'Pin — always replay, never auto-evict'}
                  >
                    {h.pinned ? <PinOff className="w-3 h-3" /> : <Pin className="w-3 h-3" />}
                  </button>
                  <button
                    onClick={() => {
                      setEditingNote(h.id)
                      setNoteDraft(h.user_note || '')
                    }}
                    className="p-1.5 border-2 border-neo-dark bg-white hover:bg-neo-cyan transition-all cursor-pointer"
                    title="Add a note the next agent will see"
                  >
                    <StickyNote className="w-3 h-3" />
                  </button>
                  <button
                    onClick={() => remove(h)}
                    className="p-1.5 border-2 border-neo-dark bg-white hover:bg-neo-pink transition-all cursor-pointer"
                    title="Delete this handoff"
                  >
                    <Trash2 className="w-3 h-3" />
                  </button>
                </div>
              </div>

              {h.objective && (
                <p className="text-[11px] font-mono font-bold text-neo-dark">
                  <span className="text-neo-dark/50">Objective:</span> {h.objective}
                </p>
              )}

              {h.summary && (
                <p className="text-[11px] font-mono text-neo-dark/80 leading-relaxed">{h.summary}</p>
              )}

              {h.commits.length > 0 && (
                <div className="space-y-1">
                  <span className="text-[10px] font-display font-black uppercase flex items-center gap-1">
                    <GitCommit className="w-3 h-3" /> {h.commits.length} commit
                    {h.commits.length === 1 ? '' : 's'}
                  </span>
                  <ul className="space-y-0.5">
                    {h.commits.slice(0, 4).map((c, i) => (
                      <li key={i} className="text-[10px] font-mono text-neo-dark/70 truncate">
                        • {c}
                      </li>
                    ))}
                    {h.commits.length > 4 && (
                      <li className="text-[10px] font-mono text-neo-dark/40">
                        …and {h.commits.length - 4} more
                      </li>
                    )}
                  </ul>
                </div>
              )}

              {h.files_touched.length > 0 && (
                <p className="text-[10px] font-mono text-neo-dark/60 flex items-start gap-1">
                  <FileEdit className="w-3 h-3 shrink-0 mt-0.5" />
                  <span className="truncate">
                    {h.files_touched.slice(0, 6).join(', ')}
                    {h.files_touched.length > 6 && ` (+${h.files_touched.length - 6} more)`}
                    {h.diff_stat && ` — ${h.diff_stat}`}
                  </span>
                </p>
              )}

              {h.uncommitted && (
                <div className="p-2 bg-neo-yellow/30 border-2 border-neo-dark">
                  <span className="text-[10px] font-display font-black uppercase flex items-center gap-1">
                    <AlertTriangle className="w-3 h-3" /> Left uncommitted
                  </span>
                  <pre className="text-[10px] font-mono text-neo-dark/70 mt-1 whitespace-pre-wrap max-h-20 overflow-y-auto">
                    {h.uncommitted}
                  </pre>
                </div>
              )}

              {h.open_threads.length > 0 && (
                <ul className="space-y-0.5">
                  {h.open_threads.map((t, i) => (
                    <li key={i} className="text-[10px] font-mono text-neo-dark/70">
                      ◦ {t}
                    </li>
                  ))}
                </ul>
              )}

              {h.next_step && (
                <p className="text-[11px] font-mono font-bold text-neo-dark flex items-start gap-1">
                  <ArrowRight className="w-3 h-3 shrink-0 mt-0.5" /> {h.next_step}
                </p>
              )}

              {/* Note editor / display */}
              {editingNote === h.id ? (
                <div className="flex gap-2">
                  <input
                    value={noteDraft}
                    onChange={(e) => setNoteDraft(e.target.value)}
                    placeholder="Context the machine can't infer from git…"
                    autoFocus
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') saveNote(h)
                      if (e.key === 'Escape') setEditingNote(null)
                    }}
                    className="flex-1 px-2 py-1 bg-neo-bg border-2 border-neo-dark font-mono font-bold text-[11px] focus:outline-none focus:bg-white"
                  />
                  <button
                    onClick={() => saveNote(h)}
                    className="px-2 py-1 bg-neo-green border-2 border-neo-dark cursor-pointer hover:-translate-y-0.5 transition-all"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                h.user_note && (
                  <p className="text-[11px] font-mono font-bold text-neo-dark bg-neo-cyan/20 px-2 py-1 border-2 border-neo-dark">
                    📌 {h.user_note}
                  </p>
                )
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
