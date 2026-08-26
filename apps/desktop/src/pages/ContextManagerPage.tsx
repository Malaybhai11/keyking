import React, { useState, useEffect, useRef } from 'react'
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
  Zap,
  Eye,
  EyeOff,
  Flame,
  Cpu
} from 'lucide-react'
import { useWorkspace } from '../contexts/WorkspaceContext'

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

export default function ContextManagerPage() {
  const { 
    activeProject, 
    setActiveProject, 
    showAddProjectModal, 
    setShowAddProjectModal, 
    saveProject, 
    deleteProject 
  } = useWorkspace()

  const [artifacts, setArtifacts] = useState<ProjectArtifactRecord[]>([])
  const [scannedContext, setScannedContext] = useState<ScannedProjectContext | null>(null)
  const [scanning, setScanning] = useState(false)
  const [copied, setCopied] = useState(false)
  const [isDragOver, setIsDragOver] = useState(false)
  const [isAiReviewing, setIsAiReviewing] = useState(false)
  const [aiReviewStatus, setAiReviewStatus] = useState<string | null>(null)
  const [showRawMap, setShowRawMap] = useState<Record<string, boolean>>({})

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
    } catch (err) {
      console.error('Failed to derive codebase context:', err)
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  const handleCreateProject = async () => {
    if (!newProjectPath.trim()) return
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
        } catch (e) {
          console.error('Auto derive error:', e)
        } finally {
          setIsAiReviewing(false)
          setAiReviewStatus(null)
        }
      }
    } catch (e) {
      console.error('Failed to create project:', e)
    }
  }

  const handleSaveGoal = async (newGoal: string) => {
    if (!activeProject) return
    const updated = { ...activeProject, active_goal: newGoal }
    try {
      await saveProject(updated)
    } catch (e) {
      console.error('Failed to save goal:', e)
    }
  }

  // AI Review & Distill Individual Artifact
  const handleReviewArtifactWithAi = async (art: ProjectArtifactRecord) => {
    if (!activeProject) return
    setIsAiReviewing(true)
    setAiReviewStatus(`AI Reviewing & Debloating '${art.title}'...`)
    try {
      const review = await invoke<ArtifactReviewResult>('ai_review_and_distill_artifact', {
        title: art.title,
        content: art.content,
        techStack: activeProject.tech_stack,
        activeGoal: activeProject.active_goal
      })

      const updated = await invoke<ProjectArtifactRecord>('save_project_artifact', {
        artifact: {
          ...art,
          priority: review.priority,
          distilled_content: review.distilled_content,
          tags: review.tags,
          bloat_reduction_pct: review.bloat_reduction_pct,
          updated_at: Math.floor(Date.now() / 1000)
        }
      })

      setArtifacts(prev => prev.map(a => a.id === updated.id ? updated : a))
      scanContext(activeProject.id, activeProject.path)
    } catch (err) {
      console.error('Failed AI review:', err)
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  // AI Debloat All Artifacts
  const handleDebloatAll = async () => {
    if (!activeProject || artifacts.length === 0) return
    setIsAiReviewing(true)
    setAiReviewStatus(`AI Debloating ${artifacts.length} artifacts based on project priority...`)
    try {
      for (const art of artifacts) {
        const review = await invoke<ArtifactReviewResult>('ai_review_and_distill_artifact', {
          title: art.title,
          content: art.content,
          techStack: activeProject.tech_stack,
          activeGoal: activeProject.active_goal
        })

        await invoke<ProjectArtifactRecord>('save_project_artifact', {
          artifact: {
            ...art,
            priority: review.priority,
            distilled_content: review.distilled_content,
            tags: review.tags,
            bloat_reduction_pct: review.bloat_reduction_pct,
            updated_at: Math.floor(Date.now() / 1000)
          }
        })
      }
      await loadArtifacts(activeProject.id)
      scanContext(activeProject.id, activeProject.path)
    } catch (err) {
      console.error('Failed to debloat all:', err)
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  const handleCreateArtifact = async () => {
    if (!activeProject || !newArtifactTitle.trim() || !newArtifactContent.trim()) return
    setIsAiReviewing(true)
    setAiReviewStatus(`AI Reviewing & Debloating '${newArtifactTitle}'...`)
    try {
      const review = await invoke<ArtifactReviewResult>('ai_review_and_distill_artifact', {
        title: newArtifactTitle.trim(),
        content: newArtifactContent.trim(),
        techStack: activeProject.tech_stack,
        activeGoal: activeProject.active_goal
      })

      const saved = await invoke<ProjectArtifactRecord>('save_project_artifact', {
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
      setArtifacts(prev => [saved, ...prev])
      setShowAddArtifactModal(false)
      setNewArtifactTitle('')
      setNewArtifactContent('')
      scanContext(activeProject.id, activeProject.path)
    } catch (e) {
      console.error('Failed to save artifact:', e)
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  const handleDeleteArtifact = async (id: string) => {
    try {
      await invoke('delete_project_artifact', { id })
      setArtifacts(prev => prev.filter(a => a.id !== id))
      if (activeProject) scanContext(activeProject.id, activeProject.path)
    } catch (e) {
      console.error('Failed to delete artifact:', e)
    }
  }

  // Handle Drag & Drop Files with Immediate AI Review & Debloating
  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setIsDragOver(false)
    if (!activeProject) return

    const files = Array.from(e.dataTransfer.files)
    if (files.length === 0) return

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
      scanContext(activeProject.id, activeProject.path)
    } catch (err) {
      console.error('Failed to process dropped files:', err)
    } finally {
      setIsAiReviewing(false)
      setAiReviewStatus(null)
    }
  }

  const copyContextToClipboard = () => {
    if (scannedContext?.synthesized_markdown) {
      navigator.clipboard.writeText(scannedContext.synthesized_markdown)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    }
  }

  const toggleShowRaw = (id: string) => {
    setShowRawMap(prev => ({ ...prev, [id]: !prev[id] }))
  }

  return (
    <div className="space-y-8 animate-fade-in pb-12">
      {/* Header */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b-4 border-neo-dark pb-6">
        <div>
          <div className="flex items-center gap-3 mb-1">
            <span className="bg-neo-green px-3 py-1 text-xs font-black font-display uppercase border-2 border-neo-dark shadow-neo-sm flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 fill-current" /> AI-Powered Codebase Ingestion
            </span>
            <span className="text-xs font-bold text-neo-dark/70 font-mono">
              Auto-Derive Context &bull; Zero Repo Dotfiles
            </span>
          </div>
          <div className="flex items-center gap-3">
            <h1 className="text-4xl font-black font-display tracking-tight uppercase text-neo-dark">
              AI Context Manager
            </h1>
            <span className="bg-neo-pink text-white text-xs font-black font-display uppercase px-2.5 py-1 border-3 border-neo-dark shadow-neo-sm">
              BETA
            </span>
          </div>
          <p className="text-sm font-bold text-neo-dark/80 mt-1">
            Reverse-engineers codebase architecture from raw source code and debloats documentation files by priority.
          </p>
        </div>

        <button
          onClick={() => setShowAddProjectModal(true)}
          className="flex items-center gap-2 bg-neo-green text-neo-dark px-5 py-3 border-3 border-neo-dark font-display font-black uppercase hover:-translate-y-1 hover:shadow-neo-md transition-all cursor-pointer shrink-0"
        >
          <Plus className="w-5 h-5" /> Add Project
        </button>
      </div>

      {/* AI Processing Status Toast Banner */}
      {isAiReviewing && (
        <div className="p-4 bg-neo-yellow border-4 border-neo-dark shadow-neo-md flex items-center justify-between animate-pulse">
          <div className="flex items-center gap-3">
            <Sparkles className="w-5 h-5 animate-spin text-neo-dark" />
            <span className="font-display font-black uppercase text-sm text-neo-dark">
              {aiReviewStatus || 'AI Reverse-Engineering & Debloating Context...'}
            </span>
          </div>
          <span className="text-xs font-mono font-bold bg-white px-2 py-1 border border-neo-dark">
            Filtering Fluff & Structuring Architecture
          </span>
        </div>
      )}

      {/* Main Workspace Dashboard */}
      {activeProject ? (
        <div className="space-y-8">
          {/* Active Workspace Banner Card */}
          <div className="p-6 bg-white border-4 border-neo-dark shadow-neo-xl relative">
            <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b-3 border-neo-dark pb-4 mb-6">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <h2 className="text-2xl font-black font-display uppercase text-neo-dark">
                    {activeProject.name}
                  </h2>
                  <span className="bg-neo-cyan px-2.5 py-0.5 text-[10px] font-black font-display uppercase border border-neo-dark">
                    {scannedContext?.tech_stack || activeProject.tech_stack}
                  </span>
                  {scannedContext?.git_branch && (
                    <span className="bg-neo-pink text-white px-2.5 py-0.5 text-[10px] font-black font-display uppercase border border-neo-dark">
                      git: {scannedContext.git_branch}
                    </span>
                  )}
                </div>
                <p className="text-xs font-mono text-neo-dark/70 truncate max-w-2xl">
                  {activeProject.path}
                </p>
              </div>

              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={handleDeriveContextFromCode}
                  disabled={isAiReviewing}
                  className="flex items-center gap-1.5 bg-neo-yellow text-neo-dark px-3 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                  title="Reverse-engineer architecture & schemas from source code"
                >
                  <Cpu className="w-3.5 h-3.5 text-neo-dark" /> AI Derive Context from Code
                </button>
                <button
                  onClick={() => scanContext(activeProject.id, activeProject.path)}
                  disabled={scanning}
                  className="flex items-center gap-1.5 bg-neo-bg px-3 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:bg-white transition-all cursor-pointer"
                  title="Rescan file tree and git state"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
                  {scanning ? 'Scanning...' : 'Sync Context'}
                </button>
                <button
                  onClick={() => deleteProject(activeProject.id)}
                  className="flex items-center gap-1.5 bg-neo-pink text-white px-3 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:opacity-90 transition-all cursor-pointer"
                  title="Remove from KeyKing registry"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Active Sprint Goal Input */}
            <div className="space-y-2 mb-6">
              <label className="block text-xs font-black font-display uppercase tracking-wide text-neo-dark">
                🎯 Active Sprint Goal / Task Directive (Injected into AI Kickoff):
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={activeProject.active_goal}
                  onChange={(e) => setActiveProject({ ...activeProject, active_goal: e.target.value })}
                  onBlur={(e) => handleSaveGoal(e.target.value)}
                  placeholder="e.g. Implement provider fallbacks and improve token telemetry..."
                  className="flex-1 px-4 py-2.5 bg-neo-bg border-3 border-neo-dark font-bold text-sm focus:outline-none focus:bg-white focus:shadow-neo-sm"
                />
                <button
                  onClick={() => handleSaveGoal(activeProject.active_goal)}
                  className="bg-neo-yellow text-neo-dark px-4 py-2.5 border-3 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  Save Goal
                </button>
              </div>
            </div>

            {/* 1-Click Launch Harness Bar */}
            <div className="p-4 bg-neo-yellow/30 border-3 border-neo-dark space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-black font-display uppercase flex items-center gap-1.5">
                  <Play className="w-4 h-4 text-neo-dark" /> Launch AI Harness (Auto-Primed with Derived Context):
                </span>
                <span className="text-[10px] font-mono font-bold text-neo-dark/80">
                  Terminal shortcut: <code className="bg-white px-1.5 py-0.5 border border-neo-dark">keyking run</code>
                </span>
              </div>
              <div className="flex flex-wrap gap-2.5">
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(`cd "${activeProject.path}" && keyking claude`)
                    alert(`Command copied! Run in terminal:\ncd "${activeProject.path}" && keyking claude`)
                  }}
                  className="flex items-center gap-1.5 bg-neo-yellow text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <Code2 className="w-3.5 h-3.5" /> Launch Claude Code
                </button>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(`cd "${activeProject.path}" && keyking aider`)
                    alert(`Command copied! Run in terminal:\ncd "${activeProject.path}" && keyking aider`)
                  }}
                  className="flex items-center gap-1.5 bg-neo-cyan text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <Sparkles className="w-3.5 h-3.5" /> Launch Aider
                </button>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(`cursor "${activeProject.path}"`)
                    alert(`Opening Cursor at ${activeProject.path}`)
                  }}
                  className="flex items-center gap-1.5 bg-neo-green text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" /> Open in Cursor
                </button>
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(`cd "${activeProject.path}" && keyking opencode`)
                    alert(`Command copied! Run in terminal:\ncd "${activeProject.path}" && keyking opencode`)
                  }}
                  className="flex items-center gap-1.5 bg-white text-neo-dark px-3.5 py-2 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                >
                  <Terminal className="w-3.5 h-3.5" /> OpenCode / Codex
                </button>
              </div>
            </div>
          </div>

          {/* Dual Column: Artifacts Dropzone & Synthesized Context Preview */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
            {/* Left Column: Artifacts & Drag-and-Drop */}
            <div className="space-y-6">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <h3 className="text-xl font-black font-display uppercase tracking-tight text-neo-dark flex items-center gap-2">
                  <FileText className="w-5 h-5" /> Project Context Artifacts ({artifacts.length})
                </h3>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleDeriveContextFromCode}
                    disabled={isAiReviewing}
                    className="flex items-center gap-1 bg-neo-cyan text-neo-dark px-2.5 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                    title="Derive from raw source code"
                  >
                    <Cpu className="w-3.5 h-3.5" /> Derive from Code
                  </button>
                  {artifacts.length > 0 && (
                    <button
                      onClick={handleDebloatAll}
                      disabled={isAiReviewing}
                      className="flex items-center gap-1 bg-neo-green text-neo-dark px-2.5 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                      title="Run AI Debloating on all artifacts"
                    >
                      <Sparkles className="w-3.5 h-3.5" /> Debloat All
                    </button>
                  )}
                  <button
                    onClick={() => setShowAddArtifactModal(true)}
                    className="flex items-center gap-1 bg-neo-yellow text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:-translate-y-0.5 hover:shadow-neo-sm transition-all cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> New Artifact
                  </button>
                </div>
              </div>

              {/* No Artifacts Helper Banner */}
              {artifacts.length === 0 && (
                <div className="p-4 bg-neo-cyan/20 border-3 border-neo-dark flex items-start gap-3">
                  <Cpu className="w-6 h-6 text-neo-dark shrink-0 mt-0.5" />
                  <div className="space-y-1">
                    <h4 className="font-display font-black uppercase text-xs text-neo-dark">
                      Raw Codebase Detected (No Documentation Files)
                    </h4>
                    <p className="text-[11px] font-bold text-neo-dark/70">
                      You don't need manual documentation. KeyKing can scan your directory tree, models, configs, and API routes to synthesize high-density architecture specs automatically.
                    </p>
                    <button
                      onClick={handleDeriveContextFromCode}
                      disabled={isAiReviewing}
                      className="inline-flex items-center gap-1 bg-neo-yellow text-neo-dark px-3 py-1 border-2 border-neo-dark font-display font-black uppercase text-[11px] hover:shadow-neo-sm cursor-pointer mt-1"
                    >
                      <Sparkles className="w-3 h-3" /> Auto-Derive Context from Source
                    </button>
                  </div>
                </div>
              )}

              {/* Drag & Drop Zone with AI Review Hook */}
              <div
                onDragOver={(e) => { e.preventDefault(); setIsDragOver(true); }}
                onDragLeave={() => setIsDragOver(false)}
                onDrop={handleDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`p-6 border-3 border-dashed border-neo-dark text-center cursor-pointer transition-all ${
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
                      setIsAiReviewing(false)
                      setAiReviewStatus(null)
                      loadArtifacts(activeProject.id)
                      scanContext(activeProject.id, activeProject.path)
                    }
                  }}
                />
                <UploadCloud className="w-8 h-8 text-neo-dark mx-auto mb-2 opacity-60" />
                <p className="text-xs font-black font-display uppercase text-neo-dark flex items-center justify-center gap-1.5">
                  <Sparkles className="w-4 h-4 text-neo-yellow fill-current" /> Drag & Drop Docs or Code Snippets
                </p>
                <p className="text-[11px] font-bold text-neo-dark/60 mt-1">
                  AI automatically evaluates priority, strips bloat, and optimizes token density
                </p>
              </div>

              {/* Artifacts List with Priority & Bloat Tags */}
              <div className="space-y-3">
                {artifacts.length > 0 ? (
                  artifacts.map((art) => {
                    const isShowingRaw = showRawMap[art.id] || false
                    const displayContent = isShowingRaw ? art.content : (art.distilled_content || art.content)
                    const priority = art.priority || 'HIGH'

                    return (
                      <div
                        key={art.id}
                        className="p-4 bg-white border-3 border-neo-dark shadow-neo-sm space-y-3 group"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 flex-wrap">
                              <FileCode2 className="w-4 h-4 text-neo-dark shrink-0" />
                              <h4 className="font-display font-black uppercase text-sm">{art.title}</h4>
                              
                              {/* Priority Badge */}
                              <span className={`px-2 py-0.5 text-[9px] font-black uppercase border border-neo-dark ${
                                priority === 'HIGH' ? 'bg-neo-pink text-white' : priority === 'MEDIUM' ? 'bg-neo-yellow text-neo-dark' : 'bg-neo-bg text-neo-dark'
                              }`}>
                                {priority === 'HIGH' ? '⚡ High Priority' : priority === 'MEDIUM' ? '🟡 Medium' : '🔵 Low'}
                              </span>

                              {/* Bloat Reduction Pill */}
                              {art.bloat_reduction_pct !== undefined && art.bloat_reduction_pct > 0 && (
                                <span className="bg-neo-green text-neo-dark px-2 py-0.5 text-[9px] font-black uppercase border border-neo-dark flex items-center gap-1">
                                  <Flame className="w-3 h-3 fill-current text-neo-dark" /> -{art.bloat_reduction_pct}% Bloat
                                </span>
                              )}
                            </div>

                            {/* Tags */}
                            {art.tags && art.tags.length > 0 && (
                              <div className="flex items-center gap-1.5 pt-0.5">
                                {art.tags.map(t => (
                                  <span key={t} className="text-[9px] font-mono font-bold bg-neo-bg px-1.5 py-0.5 border border-neo-dark/40 text-neo-dark/70">
                                    {t}
                                  </span>
                                ))}
                              </div>
                            )}
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => toggleShowRaw(art.id)}
                              className="text-neo-dark/60 hover:text-neo-dark p-1 border border-transparent hover:border-neo-dark hover:bg-neo-bg transition-all"
                              title={isShowingRaw ? "Switch to AI Distilled View" : "View Original Raw Content"}
                            >
                              {isShowingRaw ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                            </button>
                            <button
                              onClick={() => handleReviewArtifactWithAi(art)}
                              disabled={isAiReviewing}
                              className="text-neo-dark/60 hover:text-neo-dark p-1 border border-transparent hover:border-neo-dark hover:bg-neo-bg transition-all"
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
                  <p className="text-xs font-bold text-neo-dark/60 text-center py-4">
                    No artifacts added yet. Drop files above or click 'AI Derive from Code'.
                  </p>
                )}
              </div>
            </div>

            {/* Right Column: Live Synthesized Context Preview */}
            <div className="space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xl font-black font-display uppercase tracking-tight text-neo-dark flex items-center gap-2">
                  <Terminal className="w-5 h-5" /> AI Primed Prompt & Context
                </h3>
                <button
                  onClick={copyContextToClipboard}
                  className="flex items-center gap-1 bg-white text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-xs hover:bg-neo-yellow transition-all cursor-pointer"
                >
                  {copied ? <Check className="w-3.5 h-3.5 text-neo-dark" /> : <Copy className="w-3.5 h-3.5" />}
                  {copied ? 'Copied!' : 'Copy Context'}
                </button>
              </div>

              <div className="p-4 bg-neo-dark text-neo-light font-mono text-xs border-4 border-neo-dark shadow-neo-md overflow-x-auto max-h-[500px] overflow-y-auto whitespace-pre-wrap leading-relaxed">
                {scannedContext?.synthesized_markdown || 'Scanning workspace context...'}
              </div>
            </div>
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

      {/* Modal: Add Project */}
      {showAddProjectModal && (
        <div className="fixed inset-0 bg-neo-dark/60 flex items-center justify-center p-4 z-50">
          <div className="bg-white border-4 border-neo-dark shadow-neo-xl max-w-lg w-full p-6 space-y-5 animate-scale-up">
            <h3 className="text-2xl font-black font-display uppercase text-neo-dark">
              Register Project Workspace
            </h3>
            <p className="text-xs font-bold text-neo-dark/70">
              KeyKing indexes your codebase tree and manages context centrally in your user profile without creating any hidden files in your repository.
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
                    placeholder="/home/malay/Data/Data/my-project or C:\Projects\my-app"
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
                  <option value="claude">Claude Code (Anthropic Wire)</option>
                  <option value="aider">Aider (OpenAI Wire)</option>
                  <option value="cursor">Cursor / VS Code</option>
                  <option value="opencode">OpenCode</option>
                  <option value="codex">Codex</option>
                </select>
              </div>

              {/* Auto AI Codebase Derivation Option */}
              <div className="pt-2">
                <label className="flex items-center gap-2.5 p-3 bg-neo-bg border-2 border-neo-dark cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoDeriveOnRegister}
                    onChange={(e) => setAutoDeriveOnRegister(e.target.checked)}
                    className="w-4 h-4 accent-neo-green border-2 border-neo-dark"
                  />
                  <div>
                    <span className="text-xs font-black font-display uppercase block text-neo-dark">
                      🧠 AI Reverse-Engineer Codebase Upon Registration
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
                <Sparkles className="w-3.5 h-3.5" /> Register & Synthesize
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Add Artifact */}
      {showAddArtifactModal && (
        <div className="fixed inset-0 bg-neo-dark/60 flex items-center justify-center p-4 z-50">
          <div className="bg-white border-4 border-neo-dark shadow-neo-xl max-w-lg w-full p-6 space-y-4 animate-scale-up">
            <h3 className="text-2xl font-black font-display uppercase text-neo-dark flex items-center gap-2">
              <Sparkles className="w-5 h-5 text-neo-yellow fill-current" /> Create Persistent Artifact (AI Reviewed)
            </h3>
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
        </div>
      )}
    </div>
  )
}
