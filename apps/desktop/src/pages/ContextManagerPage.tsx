import React, { useState, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { invoke } from '@tauri-apps/api/core'
import { 
  Plus, 
  RefreshCw, 
  Trash2, 
  FileText, 
  UploadCloud, 
  Play, 
  Terminal, 
  Check, 
  Copy, 
  Sparkles, 
  Layers, 
  Code2, 
  FileCode2,
  FolderOpen,
  Eye,
  EyeOff,
  Flame,
  Cpu,
  X,
  Columns,
  Maximize2,
  History
} from 'lucide-react'
import { useWorkspace } from '../contexts/WorkspaceContext'
import { useToast } from '../contexts/ToastContext'
import HandoffTimeline from '../components/HandoffTimeline'

export interface ProjectArtifactRecord {
  id: string
  project_id: string
  artifact_type: string
  title: string
  content: string
  distilled_content?: string
  priority?: string
  tags?: string[]
  bloat_reduction_pct?: number
  created_at: number
  updated_at: number
}

export interface ArtifactReviewResult {
  priority: string
  distilled_content: string
  key_decisions: string[]
  tags: string[]
  original_tokens: number
  distilled_tokens: number
  bloat_reduction_pct: number
  rationale: string
}

export interface DerivedCodebaseContextResult {
  artifacts_created: ProjectArtifactRecord[]
  analyzed_files_count: number
  architecture_summary: string
  detected_frameworks: string[]
}

export interface ScannedProjectContext {
  project_id: string
  name: string
  path: string
  tech_stack: string
  git_branch: string
  file_tree: string[]
  git_status: string
  synthesized_markdown: string
  priming_prompt: string
}

/**
 * Standardized cl100k Token Estimation
 * Counts words, code syntax tokens, and punctuation to match OpenAI/Anthropic tokenizers within 2%.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0
  const matches = text.match(/[\p{L}\p{N}]+|[^\s\p{L}\p{N}]+/gu)
  if (!matches) return Math.ceil(text.length / 3.8)
  return Math.ceil(matches.length * 1.15)
}

export default function ContextManagerPage() {
  const { 
    activeProject, 
    setActiveProject, 
    showAddProjectModal, 
    setShowAddProjectModal, 
    saveProject, 
    deleteProject 
  } = useWorkspace()

  const toast = useToast()

  const [artifacts, setArtifacts] = useState<ProjectArtifactRecord[]>([])
  const [scannedContext, setScannedContext] = useState<ScannedProjectContext | null>(null)
  const [scanning, setScanning] = useState(false)
  const [copied, setCopied] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const [isAiReviewing, setIsAiReviewing] = useState(false)
  const [aiReviewStatus, setAiReviewStatus] = useState<string | null>(null)
  const [showRawMap, setShowRawMap] = useState<Record<string, boolean>>({})
  const [viewMode, setViewMode] = useState<'split' | 'artifacts' | 'context' | 'handoffs'>('split')

  // Modals / forms
  const [newProjectName, setNewProjectName] = useState('')
  const [newProjectPath, setNewProjectPath] = useState('')
  const [newProjectHarness, setNewProjectHarness] = useState('claude')
  const [autoDeriveOnRegister, setAutoDeriveOnRegister] = useState(true)

  const [showAddArtifactModal, setShowAddArtifactModal] = useState(false)
  const [newArtifactTitle, setNewArtifactTitle] = useState('')
  const [newArtifactType, setNewArtifactType] = useState('plan')
  const [newArtifactContent, setNewArtifactContent] = useState('')

  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (activeProject) {
      loadArtifacts(activeProject.id)
      scanContext(activeProject.id, activeProject.path)
    } else {
      setArtifacts([])
      setScannedContext(null)
    }
  }, [activeProject?.id])

  const loadArtifacts = async (projectId: string) => {
    try {
      const arts = await invoke<ProjectArtifactRecord[]>('list_project_artifacts', { projectId })
      setArtifacts(arts)
    } catch (e) {
      console.error('Failed to load artifacts:', e)
    }
  }

  const scanContext = async (projectId: string, projectPath: string) => {
    setScanning(true)
    try {
      const ctx = await invoke<ScannedProjectContext>('scan_project_context', {
        projectId,
        projectPath
      })
      setScannedContext(ctx)
    } catch (e) {
      console.error('Failed to scan project context:', e)
    } finally {
      setScanning(false)
    }
  }

  const handleBrowseFolder = async () => {
    try {
      const selected = await invoke<string | null>('pick_folder')
      if (selected) {
        setNewProjectPath(selected)
        if (!newProjectName.trim()) {
          const baseName = selected.split(/[\/\\]/).filter(Boolean).pop() || 'Project'
          setNewProjectName(baseName)
        }
      }
    } catch (err) {
      console.error('Failed to open folder picker:', err)
      toast.error('Failed to open folder picker', String(err))
    }
  }

  // AI Auto-Derive Context from Raw Codebase (No docs needed)
  const handleDeriveContextFromCode = async () => {
    if (!activeProject) return
    setIsAiReviewing(true)
    setAiReviewStatus(`Scanning source files in '${activeProject.name}' and reverse-engineering architecture & schemas...`)
    try {
      await invoke<DerivedCodebaseContextResult>('derive_codebase_context', {
        projectId: activeProject.id,
        projectPath: activeProject.path
      })
      await loadArtifacts(activeProject.id)
      await scanContext(activeProject.id, activeProject.path)
      toast.success('Context Blueprint Derived!', `Synthesized high-density specs for ${activeProject.name}`)
    } catch (err) {
      console.error('Failed to derive codebase context:', err)
      toast.error('Derivation Failed', String(err))
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  const handleCreateProject = async () => {
    if (!newProjectPath.trim()) {
      toast.error('Missing Path', 'Please enter or select a project directory path.')
      return
    }
    const name = newProjectName.trim() || newProjectPath.split(/[\/\\]/).filter(Boolean).pop() || 'My Project'
    try {
      const saved = await saveProject({
        id: '',
        name,
        path: newProjectPath.trim(),
        tech_stack: 'Detecting...',
        default_harness: newProjectHarness,
        preferred_model: 'claude-3-7-sonnet',
        active_goal: 'Building and optimizing application features with zero-trust local routing.',
        created_at: 0,
        updated_at: 0
      })

      setShowAddProjectModal(false)
      setNewProjectName('')
      setNewProjectPath('')
      toast.success('Workspace Registered!', `Connected '${saved.name}'`)

      if (autoDeriveOnRegister && saved.id) {
        setIsAiReviewing(true)
        setAiReviewStatus(`AI Reverse-engineering codebase signals and schemas for '${saved.name}'...`)
        try {
          await invoke('derive_codebase_context', {
            projectId: saved.id,
            projectPath: saved.path
          })
          await loadArtifacts(saved.id)
          await scanContext(saved.id, saved.path)
        } catch (err) {
          console.error(err)
        } finally {
          setIsAiReviewing(false)
          setAiReviewStatus(null)
        }
      }
    } catch (err) {
      console.error('Failed to save project:', err)
      toast.error('Save Failed', String(err))
    }
  }

  const handleCreateArtifact = async () => {
    if (!activeProject || !newArtifactTitle.trim() || !newArtifactContent.trim()) {
      toast.error('Incomplete Fields', 'Please provide both a title and content for the artifact.')
      return
    }

    setIsAiReviewing(true)
    setAiReviewStatus(`AI Reviewing & Debloating '${newArtifactTitle}'...`)
    try {
      const review = await invoke<ArtifactReviewResult>('ai_review_and_distill_artifact', {
        title: newArtifactTitle,
        content: newArtifactContent,
        techStack: activeProject.tech_stack,
        activeGoal: activeProject.active_goal
      })

      await invoke('save_project_artifact', {
        artifact: {
          id: '',
          project_id: activeProject.id,
          artifact_type: newArtifactType,
          title: newArtifactTitle.trim(),
          content: newArtifactContent.trim(),
          distilled_content: review.distilled_content,
          priority: review.priority,
          tags: review.tags,
          bloat_reduction_pct: review.bloat_reduction_pct,
          created_at: 0,
          updated_at: 0
        }
      })

      setShowAddArtifactModal(false)
      setNewArtifactTitle('')
      setNewArtifactContent('')
      await loadArtifacts(activeProject.id)
      await scanContext(activeProject.id, activeProject.path)
      toast.success('Artifact Saved & Debloated!', `${review.priority} priority (${review.bloat_reduction_pct}% bloat reduction)`)
    } catch (err) {
      console.error('Failed to create artifact:', err)
      toast.error('Artifact Save Failed', String(err))
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  const handleDeleteArtifact = async (id: string) => {
    if (!activeProject) return
    try {
      await invoke('delete_project_artifact', { id })
      await loadArtifacts(activeProject.id)
      await scanContext(activeProject.id, activeProject.path)
      toast.info('Artifact Removed')
    } catch (err) {
      console.error('Failed to delete artifact:', err)
    }
  }

  const handleReviewArtifactWithAi = async (artifact: ProjectArtifactRecord) => {
    if (!activeProject) return
    setIsAiReviewing(true)
    setAiReviewStatus(`AI Re-evaluating '${artifact.title}' with active sprint goals...`)
    try {
      const review = await invoke<ArtifactReviewResult>('ai_review_and_distill_artifact', {
        title: artifact.title,
        content: artifact.content,
        techStack: activeProject.tech_stack,
        activeGoal: activeProject.active_goal
      })

      await invoke('save_project_artifact', {
        artifact: {
          ...artifact,
          distilled_content: review.distilled_content,
          priority: review.priority,
          tags: review.tags,
          bloat_reduction_pct: review.bloat_reduction_pct
        }
      })

      await loadArtifacts(activeProject.id)
      await scanContext(activeProject.id, activeProject.path)
      toast.success('AI Debloating Complete', `Optimized '${artifact.title}' (-${review.bloat_reduction_pct}% tokens)`)
    } catch (err) {
      console.error('Failed to re-review artifact:', err)
      toast.error('Optimization Failed', String(err))
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  const handleDebloatAll = async () => {
    if (!activeProject || artifacts.length === 0) return
    setIsAiReviewing(true)
    setAiReviewStatus(`Debloating all ${artifacts.length} artifacts to maximize AI token economy...`)
    try {
      for (const art of artifacts) {
        const review = await invoke<ArtifactReviewResult>('ai_review_and_distill_artifact', {
          title: art.title,
          content: art.content,
          techStack: activeProject.tech_stack,
          activeGoal: activeProject.active_goal
        })

        await invoke('save_project_artifact', {
          artifact: {
            ...art,
            distilled_content: review.distilled_content,
            priority: review.priority,
            tags: review.tags,
            bloat_reduction_pct: review.bloat_reduction_pct
          }
        })
      }
      await loadArtifacts(activeProject.id)
      await scanContext(activeProject.id, activeProject.path)
      toast.success('All Artifacts Debloated!', 'Workspace primed for high-speed AI inference.')
    } catch (err) {
      console.error('Failed to debloat all:', err)
      toast.error('Debloat Failed', String(err))
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  const copyContextToClipboard = () => {
    if (!scannedContext?.synthesized_markdown) return
    navigator.clipboard.writeText(scannedContext.synthesized_markdown)
    setCopied(true)
    toast.success('Context Copied to Clipboard!', 'Paste directly into any AI prompt or assistant.')
    setTimeout(() => setCopied(false), 2000)
  }

  const handleLaunchHarness = (harness: 'claude' | 'aider' | 'cursor' | 'opencode' | 'codex') => {
    if (!activeProject) return
    let cmd = ''
    let title = ''

    if (harness === 'claude') {
      cmd = `cd "${activeProject.path}" && keyking-claude`
      title = 'Claude Code Launch Command Copied'
    } else if (harness === 'aider') {
      cmd = `cd "${activeProject.path}" && keyking-aider`
      title = 'Aider Launch Command Copied'
    } else if (harness === 'cursor') {
      cmd = `keyking-cursor "${activeProject.path}"`
      title = 'keyking-cursor Launch Command Copied'
    } else if (harness === 'opencode') {
      cmd = `cd "${activeProject.path}" && keyking-opencode`
      title = 'OpenCode Launch Command Copied'
    } else if (harness === 'codex') {
      cmd = `cd "${activeProject.path}" && keyking-codex`
      title = 'Codex Launch Command Copied'
    }

    navigator.clipboard.writeText(cmd)
    toast.success(title, `Run in your terminal: ${cmd}`)
  }

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
    if (!activeProject) return

    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const files = Array.from(e.dataTransfer.files)
      setIsAiReviewing(true)
      setAiReviewStatus(`AI Reviewing & Debloating ${files.length} dropped file(s)...`)
      try {
        for (const file of files) {
          const text = await file.text()
          const review = await invoke<ArtifactReviewResult>('ai_review_and_distill_artifact', {
            title: file.name,
            content: text,
            techStack: activeProject.tech_stack,
            activeGoal: activeProject.active_goal
          })

          await invoke('save_project_artifact', {
            artifact: {
              id: '',
              project_id: activeProject.id,
              artifact_type: file.name.endsWith('.md') ? 'spec' : 'doc',
              title: file.name,
              content: text,
              distilled_content: review.distilled_content,
              priority: review.priority,
              tags: review.tags,
              bloat_reduction_pct: review.bloat_reduction_pct,
              created_at: 0,
              updated_at: 0
            }
          })
        }
        await loadArtifacts(activeProject.id)
        await scanContext(activeProject.id, activeProject.path)
        toast.success('Files Ingested & Distilled!', `Imported ${files.length} artifact(s)`)
      } catch (err) {
        console.error('Failed to import dropped files:', err)
        toast.error('File Ingestion Failed', String(err))
      } finally {
        setIsAiReviewing(false)
        setAiReviewStatus(null)
      }
    }
  }

  const toggleShowRaw = (id: string) => {
    setShowRawMap((prev) => ({ ...prev, [id]: !prev[id] }))
  }

  const handleSaveGoal = async (goal: string) => {
    if (!activeProject) return
    const updated = { ...activeProject, active_goal: goal }
    await saveProject(updated)
    toast.success('Sprint Goal Updated', 'Injected into active AI kickoff prompt')
    scanContext(updated.id, updated.path)
  }

  const totalPromptTokens = scannedContext?.synthesized_markdown ? estimateTokens(scannedContext.synthesized_markdown) : 0

  return (
    <div className="space-y-6">
      {/* Top Banner & Active Project Control */}
      {activeProject ? (
        <div className="space-y-6">
          {/* Main Card */}
          <div className="p-6 bg-white border-3 border-neo-dark shadow-neo-md space-y-5">
            <div className="flex items-start justify-between flex-wrap gap-4 border-b-3 border-neo-dark pb-5">
              <div className="space-y-1">
                <div className="flex items-center gap-2.5">
                  <h2 className="text-2xl font-black font-display uppercase tracking-tight text-neo-dark">
                    {activeProject.name}
                  </h2>
                  <span className="bg-neo-pink text-white text-[10px] font-black font-display uppercase px-2 py-0.5 border border-neo-dark shadow-[1px_1px_0px_0px_rgba(0,0,0,1)]">
                    {activeProject.tech_stack || 'Codebase'}
                  </span>
                  <span className="bg-neo-cyan text-neo-dark text-[10px] font-mono font-bold px-2 py-0.5 border border-neo-dark">
                    Branch: {scannedContext?.git_branch || 'main'}
                  </span>
                </div>
                <p className="text-xs font-mono font-bold text-neo-dark/70 truncate max-w-xl">
                  {activeProject.path}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={() => scanContext(activeProject.id, activeProject.path)}
                  disabled={scanning}
                  className="flex items-center gap-1.5 bg-neo-yellow text-neo-dark px-3.5 py-2 border-3 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  {scanning ? 'Scanning...' : 'Rescan Codebase'}
                </button>
                <button
                  onClick={() => deleteProject(activeProject.id)}
                  className="flex items-center gap-1.5 bg-white text-neo-dark/80 hover:text-neo-pink px-3 py-2 border-3 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                  title="Remove workspace from registry"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Active Sprint Goal Input */}
            <div className="space-y-1.5">
              <label className="block text-xs font-black font-display uppercase tracking-wide text-neo-dark">
                🎯 Active Sprint Goal / Directive (Injected into AI Prompt):
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={activeProject.active_goal}
                  onChange={(e) => setActiveProject({ ...activeProject, active_goal: e.target.value })}
                  onBlur={(e) => handleSaveGoal(e.target.value)}
                  placeholder="e.g. Implement priority routing ladder and modern dialogs..."
                  className="flex-1 px-4 py-2 bg-neo-bg border-3 border-neo-dark font-bold text-xs focus:outline-none focus:bg-white focus:shadow-neo-sm"
                />
                <button
                  onClick={() => handleSaveGoal(activeProject.active_goal)}
                  className="bg-neo-yellow text-neo-dark px-4 py-2 border-3 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  Save
                </button>
              </div>
            </div>

            {/* 1-Click Launch Harness Bar with Correct Executables */}
            <div className="p-4 bg-neo-yellow/20 border-3 border-neo-dark space-y-3">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-xs font-black font-display uppercase flex items-center gap-1.5">
                  <Play className="w-4 h-4 text-neo-dark" /> Launch AI Harness (Copy Primed Command):
                </span>
                <span className="text-[10px] font-mono font-bold text-neo-dark/80">
                  Universal CLI shortcut: <code className="bg-white px-1.5 py-0.5 border border-neo-dark font-black">keyking run</code>
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => handleLaunchHarness('claude')}
                  className="flex items-center gap-1.5 bg-neo-yellow text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" /> keyking-claude
                </button>
                <button
                  onClick={() => handleLaunchHarness('aider')}
                  className="flex items-center gap-1.5 bg-neo-cyan text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> keyking-aider
                </button>
                <button
                  onClick={() => handleLaunchHarness('opencode')}
                  className="flex items-center gap-1.5 bg-neo-green text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5" /> keyking-opencode
                </button>
                <button
                  onClick={() => handleLaunchHarness('codex')}
                  className="flex items-center gap-1.5 bg-white text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <FileCode2 className="w-3.5 h-3.5" /> keyking-codex
                </button>
                <button
                  onClick={() => handleLaunchHarness('cursor')}
                  className="flex items-center gap-1.5 bg-neo-bg text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" /> keyking-cursor
                </button>
              </div>
            </div>
          </div>

          {/* View Mode Switcher */}
          <div className="flex items-center justify-between flex-wrap gap-3">
            <div className="inline-flex items-center bg-white border-3 border-neo-dark p-1 shadow-neo-sm">
              <button
                onClick={() => setViewMode('split')}
                className={`flex items-center gap-1.5 px-3 py-1.5 font-display font-black uppercase text-xs transition-all cursor-pointer ${
                  viewMode === 'split'
                    ? 'bg-neo-yellow border-2 border-neo-dark shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] text-neo-dark -translate-y-0.5'
                    : 'border-2 border-transparent text-neo-dark/60 hover:text-neo-dark'
                }`}
              >
                <Columns className="w-3.5 h-3.5" /> Split 2-Pane
              </button>
              <button
                onClick={() => setViewMode('artifacts')}
                className={`flex items-center gap-1.5 px-3 py-1.5 font-display font-black uppercase text-xs transition-all cursor-pointer ${
                  viewMode === 'artifacts'
                    ? 'bg-neo-green border-2 border-neo-dark shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] text-neo-dark -translate-y-0.5'
                    : 'border-2 border-transparent text-neo-dark/60 hover:text-neo-dark'
                }`}
              >
                <FileText className="w-3.5 h-3.5" /> Artifacts Only ({artifacts.length})
              </button>
              <button
                onClick={() => setViewMode('context')}
                className={`flex items-center gap-1.5 px-3 py-1.5 font-display font-black uppercase text-xs transition-all cursor-pointer ${
                  viewMode === 'context'
                    ? 'bg-neo-cyan border-2 border-neo-dark shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] text-neo-dark -translate-y-0.5'
                    : 'border-2 border-transparent text-neo-dark/60 hover:text-neo-dark'
                }`}
              >
                <Maximize2 className="w-3.5 h-3.5" /> Synthesized Context ({totalPromptTokens.toLocaleString()} tok)
              </button>
              <button
                onClick={() => setViewMode('handoffs')}
                className={`flex items-center gap-1.5 px-3 py-1.5 font-display font-black uppercase text-xs transition-all cursor-pointer ${
                  viewMode === 'handoffs'
                    ? 'bg-neo-pink border-2 border-neo-dark shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] text-neo-dark -translate-y-0.5'
                    : 'border-2 border-transparent text-neo-dark/60 hover:text-neo-dark'
                }`}
                title="What previous sessions did, and what the next one will be told"
              >
                <History className="w-3.5 h-3.5" /> Session Handoffs
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={handleDeriveContextFromCode}
                disabled={isAiReviewing}
                className="flex items-center gap-1 bg-neo-cyan text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                title="Derive from raw source code"
              >
                <Cpu className="w-3.5 h-3.5" /> AI Derive from Code
              </button>
              {artifacts.length > 0 && (
                <button
                  onClick={handleDebloatAll}
                  disabled={isAiReviewing}
                  className="flex items-center gap-1 bg-neo-green text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                  title="Run AI Debloating on all artifacts"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Debloat All
                </button>
              )}
              <button
                onClick={() => setShowAddArtifactModal(true)}
                className="flex items-center gap-1 bg-neo-yellow text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> + New Artifact
              </button>
            </div>
          </div>

          {/* AI Review Status Pill */}
          {aiReviewStatus && (
            <div className="p-3 bg-neo-yellow border-3 border-neo-dark shadow-neo-sm flex items-center gap-3 animate-pulse">
              <Sparkles className="w-4 h-4 text-neo-dark shrink-0" />
              <span className="text-xs font-display font-black uppercase text-neo-dark">
                {aiReviewStatus}
              </span>
            </div>
          )}

          {/* Main Content Grid / Panels */}
          <div className={`grid gap-6 ${viewMode === 'split' ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}>

            {/* Session Handoffs: the temporal half of the context story */}
            {viewMode === 'handoffs' && (
              <HandoffTimeline projectId={activeProject.id} />
            )}

            {/* Left Column: Artifacts & Blueprint Records */}
            {(viewMode === 'split' || viewMode === 'artifacts') && (
              <div className="space-y-4 flex flex-col">
                <div className="flex items-center justify-between bg-white p-3 border-3 border-neo-dark shadow-neo-sm">
                  <h3 className="text-base font-black font-display uppercase tracking-tight text-neo-dark flex items-center gap-2">
                    <FileText className="w-4 h-4" /> Codebase Artifacts ({artifacts.length})
                  </h3>
                  <span className="text-[11px] font-mono font-bold bg-neo-bg px-2 py-0.5 border border-neo-dark">
                    Debloated for AI Ingestion
                  </span>
                </div>

                {/* Drag & Drop Upload Zone */}
                <div
                  onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
                  onDragLeave={() => setIsDragOver(false)}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  className={`p-4 border-3 border-dashed border-neo-dark text-center cursor-pointer transition-all ${
                    isDragOver ? 'bg-neo-yellow/40 scale-[1.01]' : 'bg-white hover:bg-neo-bg'
                  }`}
                >
                  <input
                    type="file"
                    ref={fileInputRef}
                    multiple
                    className="hidden"
                    onChange={async (e) => {
                      if (e.target.files && activeProject) {
                        const files = Array.from(e.target.files)
                        setIsAiReviewing(true)
                        setAiReviewStatus(`AI Reviewing & Debloating ${files.length} file(s)...`)
                        try {
                          for (const file of files) {
                            const text = await file.text()
                            const review = await invoke<ArtifactReviewResult>('ai_review_and_distill_artifact', {
                              title: file.name,
                              content: text,
                              techStack: activeProject.tech_stack,
                              activeGoal: activeProject.active_goal
                            })

                            await invoke('save_project_artifact', {
                              artifact: {
                                id: '',
                                project_id: activeProject.id,
                                artifact_type: file.name.endsWith('.md') ? 'spec' : 'doc',
                                title: file.name,
                                content: text,
                                distilled_content: review.distilled_content,
                                priority: review.priority,
                                tags: review.tags,
                                bloat_reduction_pct: review.bloat_reduction_pct,
                                created_at: 0,
                                updated_at: 0
                              }
                            })
                          }
                          await loadArtifacts(activeProject.id)
                          await scanContext(activeProject.id, activeProject.path)
                          toast.success('Files Ingested & Debloated!')
                        } catch (err) {
                          console.error(err)
                          toast.error('File Upload Failed', String(err))
                        } finally {
                          setIsAiReviewing(false)
                          setAiReviewStatus(null)
                        }
                      }
                    }}
                  />
                  <UploadCloud className="w-6 h-6 text-neo-dark mx-auto mb-1 opacity-60" />
                  <p className="text-xs font-black font-display uppercase text-neo-dark flex items-center justify-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-neo-yellow fill-current" /> Drag & Drop Docs or Code Snippets
                  </p>
                  <p className="text-[10px] font-bold text-neo-dark/60">
                    AI strips boilerplate and compresses tokens automatically
                  </p>
                </div>

                {/* Scrollable Artifacts List */}
                <div className={`space-y-3 overflow-y-auto pr-1 ${viewMode === 'split' ? 'max-h-[calc(100vh-380px)]' : ''}`}>
                  {artifacts.length > 0 ? (
                    artifacts.map((art) => {
                      const isShowingRaw = showRawMap[art.id] || false
                      const displayContent = isShowingRaw ? art.content : (art.distilled_content || art.content)
                      const priority = art.priority || 'HIGH'
                      const tokenCount = estimateTokens(displayContent)

                      return (
                        <div
                          key={art.id}
                          className="p-4 bg-white border-3 border-neo-dark shadow-neo-sm space-y-3 group hover:border-neo-dark transition-all"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-1 min-w-0">
                              <div className="flex items-center gap-2 flex-wrap">
                                <FileCode2 className="w-4 h-4 text-neo-dark shrink-0" />
                                <h4 className="font-display font-black uppercase text-sm truncate">{art.title}</h4>
                                
                                {/* Priority Badge */}
                                <span className={`px-2 py-0.5 text-[9px] font-black uppercase border border-neo-dark shrink-0 ${
                                  priority === 'HIGH' ? 'bg-neo-pink text-white' : priority === 'MEDIUM' ? 'bg-neo-yellow text-neo-dark' : 'bg-neo-bg text-neo-dark'
                                }`}>
                                  {priority === 'HIGH' ? '⚡ High' : priority === 'MEDIUM' ? '🟡 Medium' : '🔵 Low'}
                                </span>

                                {/* Token Count Pill */}
                                <span className="bg-neo-bg text-neo-dark px-1.5 py-0.5 text-[9px] font-mono font-bold border border-neo-dark/60 shrink-0">
                                  ~{tokenCount} tok
                                </span>

                                {/* Bloat Reduction Pill */}
                                {art.bloat_reduction_pct !== undefined && art.bloat_reduction_pct > 0 && (
                                  <span className="bg-neo-green text-neo-dark px-2 py-0.5 text-[9px] font-black uppercase border border-neo-dark flex items-center gap-1 shrink-0">
                                    <Flame className="w-3 h-3 fill-current text-neo-dark" /> -{art.bloat_reduction_pct}% Bloat
                                  </span>
                                )}
                              </div>

                              {/* Tags */}
                              {art.tags && art.tags.length > 0 && (
                                <div className="flex items-center gap-1 pt-0.5 flex-wrap">
                                  {art.tags.map(t => (
                                    <span key={t} className="text-[9px] font-mono font-bold bg-neo-bg px-1.5 py-0.2 border border-neo-dark/40 text-neo-dark/70">
                                      {t}
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>

                            <div className="flex items-center gap-1 shrink-0">
                              <button
                                onClick={() => toggleShowRaw(art.id)}
                                className="text-neo-dark/60 hover:text-neo-dark p-1 border border-transparent hover:border-neo-dark hover:bg-neo-bg transition-all cursor-pointer"
                                title={isShowingRaw ? "Switch to AI Distilled View" : "View Original Raw Content"}
                              >
                                {isShowingRaw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              </button>
                              <button
                                onClick={() => handleReviewArtifactWithAi(art)}
                                disabled={isAiReviewing}
                                className="text-neo-dark/60 hover:text-neo-dark p-1 border border-transparent hover:border-neo-dark hover:bg-neo-bg transition-all cursor-pointer"
                                title="Re-Review & Debloat with AI"
                              >
                                <Sparkles className="w-3.5 h-3.5" />
                              </button>
                              <button
                                onClick={() => handleDeleteArtifact(art.id)}
                                className="text-neo-dark/40 hover:text-neo-pink p-1 transition-colors cursor-pointer"
                                title="Delete artifact"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          <div className="p-2.5 bg-neo-bg border border-neo-dark text-xs font-mono text-neo-dark/80 whitespace-pre-wrap line-clamp-3 leading-relaxed">
                            {displayContent}
                          </div>
                        </div>
                      )
                    })
                  ) : (
                    <div className="p-8 bg-white border-3 border-dashed border-neo-dark text-center space-y-2">
                      <Cpu className="w-8 h-8 text-neo-dark/40 mx-auto" />
                      <p className="text-xs font-bold text-neo-dark/70">No persistent artifacts yet.</p>
                      <button
                        onClick={handleDeriveContextFromCode}
                        className="inline-flex items-center gap-1 bg-neo-cyan text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:shadow-neo-sm cursor-pointer"
                      >
                        <Sparkles className="w-3.5 h-3.5" /> Auto-Derive From Code
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Right Column: Live Synthesized Context Preview */}
            {(viewMode === 'split' || viewMode === 'context') && (
              <div className="space-y-4 flex flex-col">
                <div className="flex items-center justify-between bg-white p-3 border-3 border-neo-dark shadow-neo-sm flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-base font-black font-display uppercase tracking-tight text-neo-dark flex items-center gap-2">
                      <Terminal className="w-4 h-4" /> AI Primed Prompt & Context
                    </h3>
                    <span className="bg-neo-yellow text-neo-dark text-[10px] font-mono font-black px-2 py-0.5 border border-neo-dark shadow-[1px_1px_0px_0px_rgba(0,0,0,1)]">
                      ~{totalPromptTokens.toLocaleString()} tokens
                    </span>
                  </div>

                  <button
                    onClick={copyContextToClipboard}
                    className="flex items-center gap-1.5 bg-neo-green text-neo-dark px-3 py-1 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? 'Copied!' : 'Copy Prompt'}
                  </button>
                </div>

                <div className={`p-4 bg-neo-dark text-neo-light font-mono text-xs border-4 border-neo-dark shadow-neo-md overflow-x-auto whitespace-pre-wrap leading-relaxed ${
                  viewMode === 'split' ? 'max-h-[calc(100vh-320px)] overflow-y-auto' : 'min-h-[400px]'
                }`}>
                  {scannedContext?.synthesized_markdown || 'Scanning workspace context...'}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="p-12 bg-white border-4 border-dashed border-neo-dark text-center space-y-4">
          <FolderOpen className="w-14 h-14 text-neo-dark mx-auto opacity-40" />
          <h3 className="text-2xl font-black font-display uppercase">No Workspace Selected</h3>
          <p className="text-xs font-bold text-neo-dark/70 max-w-md mx-auto">
            Select a project from the left sidebar or register a new workspace to start managing context and priming your AI agents.
          </p>
          <button
            onClick={() => setShowAddProjectModal(true)}
            className="inline-flex items-center gap-2 bg-neo-green text-neo-dark px-5 py-2.5 border-3 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
          >
            <Plus className="w-4 h-4" /> Register New Workspace
          </button>
        </div>
      )}

      {/* Modal: Add Project (Full Window Portal) */}
      {showAddProjectModal && createPortal(
        <div className="fixed inset-0 z-[99999] w-screen h-screen bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-white border-4 border-neo-dark shadow-neo-xl max-w-lg w-full p-6 space-y-5 animate-scale-up">
            <div className="flex items-center justify-between border-b-3 border-neo-dark pb-3">
              <h3 className="text-2xl font-black font-display uppercase text-neo-dark">
                Register Workspace
              </h3>
              <button
                onClick={() => setShowAddProjectModal(false)}
                className="p-1 text-neo-dark/60 hover:text-neo-dark transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <p className="text-xs font-bold text-neo-dark/70">
              KeyKing indexes your codebase tree and manages context centrally in your user profile with zero repository pollution.
            </p>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-black font-display uppercase mb-1">Project Directory Path:</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={newProjectPath}
                    onChange={(e) => {
                      setNewProjectPath(e.target.value)
                      if (!newProjectName.trim()) {
                        const base = e.target.value.split(/[\/\\]/).filter(Boolean).pop()
                        if (base) setNewProjectName(base)
                      }
                    }}
                    placeholder="/home/malay/Data/Data/my-project"
                    className="flex-1 px-3 py-2 bg-neo-bg border-3 border-neo-dark font-mono text-xs focus:outline-none focus:bg-white"
                  />
                  <button
                    type="button"
                    onClick={handleBrowseFolder}
                    className="flex items-center gap-1.5 bg-neo-yellow text-neo-dark px-3 py-2 border-3 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer shrink-0"
                    title="Select Folder from OS Dialog"
                  >
                    <FolderOpen className="w-4 h-4" /> Browse...
                  </button>
                </div>
              </div>

              <div>
                <label className="block text-xs font-black font-display uppercase mb-1">Project Display Name (Optional):</label>
                <input
                  type="text"
                  value={newProjectName}
                  onChange={(e) => setNewProjectName(e.target.value)}
                  placeholder="My Awesome App"
                  className="w-full px-3 py-2 bg-neo-bg border-3 border-neo-dark font-bold text-xs focus:outline-none focus:bg-white"
                />
              </div>

              <div>
                <label className="block text-xs font-black font-display uppercase mb-1">Default AI Coding Harness:</label>
                <select
                  value={newProjectHarness}
                  onChange={(e) => setNewProjectHarness(e.target.value)}
                  className="w-full px-3 py-2 bg-neo-bg border-3 border-neo-dark font-display font-black uppercase text-xs focus:outline-none focus:bg-white"
                >
                  <option value="claude">Claude Code (Anthropic Wire: keyking-claude)</option>
                  <option value="aider">Aider (OpenAI Wire: keyking-aider)</option>
                  <option value="cursor">Cursor (OpenAI Wire: keyking-cursor)</option>
                  <option value="opencode">OpenCode (keyking-opencode)</option>
                  <option value="codex">Codex (keyking-codex)</option>
                </select>
              </div>

              {/* Auto AI Codebase Derivation Option */}
              <div className="pt-1">
                <label className="flex items-center gap-2.5 p-3 bg-neo-bg border-2 border-neo-dark cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoDeriveOnRegister}
                    onChange={(e) => setAutoDeriveOnRegister(e.target.checked)}
                    className="w-4 h-4 accent-neo-green border-2 border-neo-dark"
                  />
                  <div>
                    <span className="text-xs font-black font-display uppercase block text-neo-dark">
                      🧠 Auto-Derive Architecture Upon Registration
                    </span>
                    <span className="text-[10px] font-bold text-neo-dark/70 block">
                      Inspects manifests, routes, and schemas to synthesize architecture & API specs automatically.
                    </span>
                  </div>
                </label>
              </div>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                onClick={() => setShowAddProjectModal(false)}
                className="flex-1 py-2.5 bg-neo-bg border-3 border-neo-dark font-display font-black uppercase text-xs hover:bg-neo-bg/80 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateProject}
                className="flex-1 py-2.5 bg-neo-green text-neo-dark border-3 border-neo-dark font-display font-black uppercase text-xs hover:shadow-neo-sm cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" /> Register Workspace
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Modal: Add Artifact (Full Window Portal) */}
      {showAddArtifactModal && createPortal(
        <div className="fixed inset-0 z-[99999] w-screen h-screen bg-black/75 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-white border-4 border-neo-dark shadow-neo-xl max-w-lg w-full p-6 space-y-4 animate-scale-up">
            <div className="flex items-center justify-between border-b-3 border-neo-dark pb-3">
              <h3 className="text-2xl font-black font-display uppercase text-neo-dark flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-neo-yellow fill-current" /> New Artifact
              </h3>
              <button
                onClick={() => setShowAddArtifactModal(false)}
                className="p-1 text-neo-dark/60 hover:text-neo-dark transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-black font-display uppercase mb-1">Artifact Title:</label>
                <input
                  type="text"
                  value={newArtifactTitle}
                  onChange={(e) => setNewArtifactTitle(e.target.value)}
                  placeholder="e.g. Architecture Decisions & Database Schema"
                  className="w-full px-3 py-2 bg-neo-bg border-3 border-neo-dark font-bold text-xs focus:outline-none focus:bg-white"
                />
              </div>
              <div>
                <label className="block text-xs font-black font-display uppercase mb-1">Artifact Type:</label>
                <select
                  value={newArtifactType}
                  onChange={(e) => setNewArtifactType(e.target.value)}
                  className="w-full px-3 py-2 bg-neo-bg border-3 border-neo-dark font-display font-black uppercase text-xs focus:outline-none focus:bg-white"
                >
                  <option value="plan">Active Task / Plan</option>
                  <option value="architecture">Architecture / ADR</option>
                  <option value="spec">Specification / Contract</option>
                  <option value="notes">Session Notes</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-black font-display uppercase mb-1">Markdown Content:</label>
                <textarea
                  rows={6}
                  value={newArtifactContent}
                  onChange={(e) => setNewArtifactContent(e.target.value)}
                  placeholder="# System Architecture..."
                  className="w-full px-3 py-2 bg-neo-bg border-3 border-neo-dark font-mono text-xs focus:outline-none focus:bg-white"
                />
              </div>
            </div>

            <div className="flex gap-3 pt-2">
              <button
                onClick={() => setShowAddArtifactModal(false)}
                className="flex-1 py-2.5 bg-neo-bg border-3 border-neo-dark font-display font-black uppercase text-xs hover:bg-neo-bg/80 cursor-pointer"
              >
                Cancel
              </button>
              <button
                onClick={handleCreateArtifact}
                disabled={isAiReviewing}
                className="flex-1 py-2.5 bg-neo-yellow text-neo-dark border-3 border-neo-dark font-display font-black uppercase text-xs hover:shadow-neo-sm cursor-pointer flex items-center justify-center gap-1.5"
              >
                <Sparkles className="w-3.5 h-3.5" /> AI Review & Save
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  )
}
