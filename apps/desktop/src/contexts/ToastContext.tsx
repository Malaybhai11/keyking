import React, { createContext, useContext, useState, useCallback } from 'react'
import { CheckCircle2, AlertCircle, X, Sparkles } from 'lucide-react'

export type ToastType = 'success' | 'info' | 'warn' | 'error'

export interface ToastMessage {
  id: string
  title: string
  description?: string
  type: ToastType
}

interface ToastContextValue {
  showToast: (title: string, description?: string, type?: ToastType, durationMs?: number) => void
  success: (title: string, description?: string) => void
  error: (title: string, description?: string) => void
  info: (title: string, description?: string) => void
}

const ToastContext = createContext<ToastContextValue | null>(null)

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<ToastMessage[]>([])

  const removeToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const showToast = useCallback(
    (title: string, description?: string, type: ToastType = 'info', durationMs: number = 3200) => {
      const id = `${Date.now()}_${Math.random().toString(36).substr(2, 9)}`
      const newToast: ToastMessage = { id, title, description, type }
      setToasts((prev) => [...prev.slice(-4), newToast])

      setTimeout(() => {
        removeToast(id)
      }, durationMs)
    },
    [removeToast]
  )

  const success = useCallback((title: string, description?: string) => showToast(title, description, 'success'), [showToast])
  const error = useCallback((title: string, description?: string) => showToast(title, description, 'error', 4500), [showToast])
  const info = useCallback((title: string, description?: string) => showToast(title, description, 'info'), [showToast])

  return (
    <ToastContext.Provider value={{ showToast, success, error, info }}>
      {children}
      {/* Neo-Brutalist Floating Toast Container */}
      <div className="fixed bottom-6 right-6 z-[9999999] flex flex-col gap-3 max-w-md pointer-events-none">
        {toasts.map((toast) => {
          const bg =
            toast.type === 'success'
              ? 'bg-neo-green text-neo-dark'
              : toast.type === 'error'
              ? 'bg-neo-pink text-white'
              : toast.type === 'warn'
              ? 'bg-neo-yellow text-neo-dark'
              : 'bg-neo-cyan text-neo-dark'

          return (
            <div
              key={toast.id}
              className={`pointer-events-auto p-4 border-3 border-neo-dark shadow-[5px_5px_0px_0px_rgba(0,0,0,1)] ${bg} flex items-start gap-3 transition-all duration-200 animate-in slide-in-from-bottom-3`}
            >
              <div className="shrink-0 mt-0.5">
                {toast.type === 'success' && <CheckCircle2 className="w-5 h-5" />}
                {toast.type === 'error' && <AlertCircle className="w-5 h-5" />}
                {toast.type === 'warn' && <AlertCircle className="w-5 h-5" />}
                {toast.type === 'info' && <Sparkles className="w-5 h-5" />}
              </div>
              <div className="flex-1 min-w-0">
                <div className="font-display font-black text-sm uppercase tracking-wide leading-tight">
                  {toast.title}
                </div>
                {toast.description && (
                  <div className="font-mono text-xs mt-1 font-semibold opacity-90 break-words">
                    {toast.description}
                  </div>
                )}
              </div>
              <button
                onClick={() => removeToast(toast.id)}
                className="shrink-0 p-1 hover:opacity-75 transition-opacity cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )
        })}
      </div>
    </ToastContext.Provider>
  )
}

export function useToast() {
  const context = useContext(ToastContext)
  if (!context) {
    throw new Error('useToast must be used within a ToastProvider')
  }
  return context
}
