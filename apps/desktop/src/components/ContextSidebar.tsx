import { useState } from 'react'
import { FolderGit2, Plus, Terminal, Trash2, FolderOpen, Search } from 'lucide-react'
import { useWorkspace } from '../contexts/WorkspaceContext'

export default function ContextSidebar() {
  const { 
    projects, 
    activeProject, 
    setActiveProject, 
    setShowAddProjectModal, 
    deleteProject 
  } = useWorkspace()

  const [search, setSearch] = useState('')

  const filteredProjects = projects.filter(p => 
    p.name.toLowerCase().includes(search.toLowerCase()) || 
    p.path.toLowerCase().includes(search.toLowerCase()) ||
    p.tech_stack.toLowerCase().includes(search.toLowerCase())
  )

  return (
    <aside className="w-[280px] bg-neo-bg border-r-3 border-neo-dark flex flex-col z-10 relative">
      {/* Sidebar Top Header */}
      <div className="p-5 flex items-center justify-between border-b-3 border-neo-dark bg-white relative">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 bg-neo-green flex items-center justify-center border-3 border-neo-dark shadow-neo-sm">
            <FolderGit2 className="w-5 h-5 text-neo-dark" />
          </div>
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-lg font-display font-black text-neo-dark tracking-tight uppercase leading-none">
                Workspaces
              </h2>
              <span className="bg-neo-pink text-white text-[9px] font-black font-display uppercase px-1.5 py-0.5 border border-neo-dark shadow-[1px_1px_0px_0px_rgba(0,0,0,1)]">
                BETA
              </span>
            </div>
            <span className="text-[10px] font-bold text-neo-dark/60 font-mono">
              {projects.length} Registered
            </span>
          </div>
        </div>

        <button
          onClick={() => setShowAddProjectModal(true)}
          className="bg-neo-yellow text-neo-dark p-2 border-2 border-neo-dark shadow-[2px_2px_0px_0px_rgba(0,0,0,1)] hover:translate-y-0.5 hover:shadow-none transition-all cursor-pointer"
          title="Add Workspace"
        >
          <Plus className="w-4 h-4" />
        </button>
      </div>

      {/* Project Search Bar */}
      {projects.length > 3 && (
        <div className="px-4 pt-4">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-neo-dark/60" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter workspaces..."
              className="w-full pl-8 pr-3 py-1.5 bg-white border-2 border-neo-dark font-bold text-xs focus:outline-none"
            />
          </div>
        </div>
      )}

      {/* Projects List */}
      <div className="flex-1 px-3 py-4 space-y-2 overflow-y-auto">
        {filteredProjects.length > 0 ? (
          filteredProjects.map((p) => {
            const isSelected = activeProject?.id === p.id
            return (
              <div
                key={p.id}
                onClick={() => setActiveProject(p)}
                className={`group relative p-3 border-3 font-display uppercase font-bold text-xs transition-all duration-150 cursor-pointer flex flex-col gap-1 ${
                  isSelected
                    ? 'bg-neo-green border-neo-dark shadow-neo-sm translate-x-[-2px] translate-y-[-2px] text-neo-dark'
                    : 'bg-white border-neo-dark/30 text-neo-dark/80 hover:bg-white hover:border-neo-dark hover:shadow-neo-sm'
                }`}
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 truncate">
                    <FolderGit2 className="w-4 h-4 shrink-0" />
                    <span className="font-black truncate">{p.name}</span>
                  </div>
                  {isSelected && (
                    <span className="w-2 h-2 rounded-full bg-neo-pink shrink-0 animate-pulse" />
                  )}
                </div>

                <div className="flex items-center justify-between text-[10px] pt-1">
                  <span className="font-mono text-neo-dark/70 truncate max-w-[170px]">
                    {p.tech_stack || 'General'}
                  </span>
                  <button
                    onClick={(e) => {
                      e.stopPropagation()
                      deleteProject(p.id)
                    }}
                    className="opacity-0 group-hover:opacity-100 text-neo-dark/40 hover:text-neo-pink transition-opacity p-0.5"
                    title="Delete project from registry"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )
          })
        ) : (
          <div className="text-center py-8 px-2 space-y-2">
            <FolderOpen className="w-8 h-8 mx-auto text-neo-dark/30" />
            <p className="text-xs font-bold text-neo-dark/60">No workspaces found.</p>
            <button
              onClick={() => setShowAddProjectModal(true)}
              className="inline-flex items-center gap-1 bg-neo-yellow text-neo-dark px-3 py-1.5 border-2 border-neo-dark font-display font-black uppercase text-[11px] hover:shadow-neo-sm transition-all cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Add Project
            </button>
          </div>
        )}
      </div>

      {/* Bottom Status Box */}
      <div className="p-4 m-3 bg-white border-3 border-neo-dark shadow-neo-sm space-y-2">
        <div className="flex items-center gap-2">
          <div className="w-2.5 h-2.5 bg-neo-green border border-neo-dark" />
          <span className="text-[11px] font-display font-black text-neo-dark uppercase tracking-tight">
            Zero-Footprint Storage
          </span>
        </div>
        <div className="flex items-center gap-1.5 text-[10px] text-neo-light font-mono bg-neo-dark px-2 py-1 border border-neo-dark truncate">
          <Terminal className="w-3 h-3 text-neo-green shrink-0" />
          <span className="truncate">keyking run</span>
        </div>
      </div>
    </aside>
  )
}
