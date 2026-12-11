'use client'

// Lo stesso prodotto (stesso nome, stessa categoria) è anche in altri menu:
// eliminandolo o spostandolo di categoria si sceglie se farlo anche lì.

import { useState } from 'react'
import { Spinner } from '@/components/ui/Spinner'
import type { TwinGroup } from './actions'

export default function TwinPromptModal({ mode, groups, category, total, onConfirm, onCancel }: {
  mode:     'delete' | 'move'
  groups:   TwinGroup[]
  /** Spostamento: categoria di arrivo. */
  category?: string
  /** Eliminazione: piatti eliminati in questo menu (anche senza doppioni). */
  total?:   number
  /** delete: elimina qui + i doppioni scelti; move: sposta i doppioni scelti. */
  onConfirm: (twinIds: string[]) => Promise<void>
  onCancel:  () => void
}) {
  const all = groups.flatMap(g => g.twins.map(t => t.id))
  const [sel, setSel] = useState<Set<string>>(new Set(all))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const toggle = (id: string) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const run = async (ids: string[]) => {
    setBusy(true); setErr(null)
    try { await onConfirm(ids) } catch (e: any) { setErr(e?.message ?? 'Qualcosa non ha funzionato, riprova.'); setBusy(false) }
  }

  const one = groups.length === 1 ? groups[0] : null
  const title = mode === 'delete'
    ? (total ?? 1) > 1 ? `Eliminare ${total} piatti?` : `Eliminare "${one?.name ?? ''}"?`
    : 'Spostare anche negli altri menu?'
  const intro = mode === 'delete'
    ? (one ? 'Lo stesso prodotto è anche in altri menu. Spunta dove eliminarlo anche lì:' : 'Alcuni di questi prodotti sono anche in altri menu. Spunta dove eliminarli anche lì:')
    : `${one ? `"${one.name}" è` : 'Questi prodotti sono'} anche in altri menu. Spostarli in "${category}" anche lì?`

  return (
    <div className="fixed inset-0 z-[300] bg-black/40 flex items-center justify-center p-4" onClick={busy ? undefined : onCancel}>
      <div onClick={e => e.stopPropagation()} className="bg-white w-full max-w-md p-5 shadow-2xl space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-gray-900">{title}</h3>
          <p className="text-xs text-gray-500 mt-1">{intro}</p>
        </div>
        <div className="max-h-[50vh] overflow-y-auto space-y-3">
          {groups.map(g => (
            <div key={g.dishId}>
              {!one && <p className="text-xs font-medium text-gray-800 mb-1">{g.name}</p>}
              {g.twins.map(t => (
                <label key={t.id} className="flex items-center gap-2 py-1 cursor-pointer select-none">
                  <input type="checkbox" checked={sel.has(t.id)} onChange={() => toggle(t.id)} className="accent-blue-600 w-4 h-4" />
                  <span className="text-sm text-gray-700">{t.menuName}</span>
                  <span className="text-xs text-gray-400 truncate">· {t.category}</span>
                </label>
              ))}
            </div>
          ))}
        </div>
        {mode === 'delete' && <p className="text-[11px] text-gray-400">Restano nel Cestino per 90 giorni.</p>}
        {err && <p className="text-xs text-red-500">{err}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" onClick={onCancel} disabled={busy} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">
            {mode === 'delete' ? 'Annulla' : 'Solo qui'}
          </button>
          <button type="button" disabled={busy || (mode === 'move' && sel.size === 0)} onClick={() => run(Array.from(sel))}
            className={`text-white text-sm font-medium px-4 py-2 disabled:opacity-50 transition-colors min-w-[64px] flex items-center justify-center ${mode === 'delete' ? 'bg-red-600 hover:bg-red-700' : 'bg-blue-600 hover:bg-blue-700'}`}>
            {busy ? <Spinner color="#fff" /> : mode === 'delete' ? (sel.size ? 'Elimina anche lì' : 'Elimina solo qui') : 'Sposta anche lì'}
          </button>
        </div>
      </div>
    </div>
  )
}
