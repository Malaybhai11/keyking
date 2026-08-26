import { createContext, useContext, useState, useEffect, ReactNode } from 'react'
import { invoke } from '@tauri-apps/api/core'

export interface ProjectRecord {
  id: string
  name: string
  path: string
  tech_stack: string
  default_harness: string
  preferred_model: string
  active_goal: string
  created_at: number
  updated_at: number
}

interface WorkspaceContextValue {
  projects: ProjectRecord[]
  activeProject: ProjectRecord | null
  setActiveProject: (p: ProjectRecord | null) => void
  loadProjects: () => Promise<void>
  showAddProjectModal: boolean
  setShowAddProjectModal: (s: boolean) => void
  deleteProject: (id: string) => Promise<void>
  saveProject: (project: ProjectRecord) => Promise<ProjectRecord>
}

const WorkspaceContext = createContext<WorkspaceContextValue>({
  projects: [],
  activeProject: null,
  setActiveProject: () => {},
  loadProjects: async () => {},
  showAddProjectModal: false,
  setShowAddProjectModal: () => {},
  deleteProject: async () => {},
  saveProject: async () => ({} as ProjectRecord),
})

export const useWorkspace = () => useContext(WorkspaceContext)

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const [projects, setProjects] = useState<ProjectRecord[]>([])
  const [activeProject, setActiveProject] = useState<ProjectRecord | null>(null)
  const [showAddProjectModal, setShowAddProjectModal] = useState(false)

  const loadProjects = async () => {
    try {
      const list = await invoke<ProjectRecord[]>('list_projects')
      setProjects(list)
      if (list.length > 0) {
        // Keep active or default to first
        setActiveProject(prev => {
          if (prev) {
            const found = list.find(p => p.id === prev.id)
            return found || list[0]
          }
          return list[0]
        })
      } else {
        setActiveProject(null)
      }
    } catch (e) {
      console.error('Failed to load projects:', e)
    }
  }

  useEffect(() => {
    loadProjects()
  }, [])

  const deleteProject = async (id: string) => {
    try {
      await invoke('delete_project', { id })
      const filtered = projects.filter(p => p.id !== id)
      setProjects(filtered)
      if (activeProject?.id === id) {
        setActiveProject(filtered[0] || null)
      }
    } catch (e) {
      console.error('Failed to delete project:', e)
    }
  }

  const saveProject = async (project: ProjectRecord): Promise<ProjectRecord> => {
    const saved = await invoke<ProjectRecord>('save_project', { project })
    await loadProjects()
    setActiveProject(saved)
    return saved
  }

  return (
    <WorkspaceContext.Provider
      value={{
        projects,
        activeProject,
        setActiveProject,
        loadProjects,
        showAddProjectModal,
        setShowAddProjectModal,
        deleteProject,
        saveProject
      }}
    >
      {children}
    </WorkspaceContext.Provider>
  )
}
