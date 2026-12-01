'use client'

import { useMemo, useState, useTransition } from 'react'
import { Spinner } from '@/components/ui/Spinner'
import { deleteFromTrash, restoreFromTrash } from './actions'

export interface TrashItem {
  id: string; name: string; category: string; menu: string
  price: number | null; description: string | null; deletedAt: string
}

const DAY = 86_400_000
const fmtPrice = (p: number | null) => (p === null || Number.isNaN(p) ? '' : `${new Intl.NumberFormat('it-IT', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(p)} €`)
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })

export default function TrashList({ restaurantId, items: initial, days }: { restaurantId: string; items: TrashItem[]; days: number }) {
  const [items, setItems] = useState(initial)
  const [sel, setSel] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [, start] = useTransition()
  const now = useMemo(() => Date.now(), [])

  const left = (iso: string) => Math.max(0, Math.ceil((new Date(iso).getTime() + days * DAY - now) / DAY))
  const toggle = (id: string) => setSel(s => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })

  const run = (key: string, fn: () => Promise<void>, done: (ids: string[]) => void, ids: string[], ok: string) => {
    setBusy(key); setMsg(null)
    start(async () => {
      try { await fn(); done(ids); setSel(new Set()); setMsg(ok) }
      catch (e: any) { setMsg(e?.message ?? 'Qualcosa non ha funzionato, riprova.') }
      finally { setBusy(null); window.setTimeout(() => setMsg(null), 3500) }
    })
  }
  const drop = (ids: string[]) => setItems(prev => prev.filter(i => !ids.includes(i.id)))
  const restore = (ids: string[]) => run(`r:${ids.join()}`, () => restoreFromTrash(restaurantId, ids), drop, ids,
    ids.length > 1 ? `${ids.length} piatti ripristinati nei loro menu.` : 'Piatto ripristinato nel suo menu.')
  const destroy = (ids: string[]) => {
    if (!confirm(ids.length > 1 ? `Eliminare per sempre ${ids.length} piatti? Non si potranno più recuperare.` : 'Eliminare per sempre questo piatto? Non si potrà più recuperare.')) return
    run(`d:${ids.join()}`, () => deleteFromTrash(restaurantId, ids), drop, ids, 'Eliminati per sempre.')
  }
  const emptyAll = () => {
    if (!confirm(`Svuotare il cestino? ${items.length} piatti verranno eliminati per sempre.`)) return
    run('all', () => deleteFromTrash(restaurantId, null), () => setItems([]), [], 'Cestino svuotato.')
  }

  return (
    <div>
      <div className="flex flex-wrap items-end justify-between gap-3 mb-5">
        <div>
          <h1 className="text-lg font-semibold text-gray-900">Cestino</h1>
          <p className="text-sm text-gray-500 mt-0.5">I piatti eliminati restano qui {days} giorni, poi vengono cancellati per sempre in automatico.</p>
        </div>
        {items.length > 0 && (
          <div className="flex gap-2">
            {sel.size > 0 && (<>
              <button onClick={() => restore(Array.from(sel))} disabled={!!busy}
                className="text-sm font-medium px-4 py-2 bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50">Ripristina ({sel.size})</button>
              <button onClick={() => destroy(Array.from(sel))} disabled={!!busy}
                className="text-sm font-medium px-4 py-2 border border-red-300 text-red-600 hover:bg-red-50 disabled:opacity-50">Elimina per sempre</button>
            </>)}
            {sel.size === 0 && (
              <button onClick={emptyAll} disabled={!!busy}
                className="text-sm font-medium px-4 py-2 border border-gray-300 text-gray-600 hover:border-red-300 hover:text-red-600 disabled:opacity-50">
                {busy === 'all' ? <Spinner /> : 'Svuota il cestino'}
              </button>
            )}
          </div>
        )}
      </div>

      {msg && <p className="mb-4 text-sm text-gray-700 bg-white border border-gray-200 px-3 py-2">{msg}</p>}

      {items.length === 0 ? (
        <div className="bg-white border border-gray-200 p-8 text-center text-sm text-gray-500">Il cestino è vuoto.</div>
      ) : (
        <div className="bg-white border border-gray-200 divide-y divide-gray-100">
          {items.map(it => {
            const d = left(it.deletedAt)
            return (
              <div key={it.id} className="flex items-start gap-3 px-4 py-3">
                <input type="checkbox" checked={sel.has(it.id)} onChange={() => toggle(it.id)} className="mt-1 w-4 h-4 accent-blue-600 shrink-0" aria-label={`Seleziona ${it.name}`} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-baseline gap-2">
                    <span className="text-sm font-medium text-gray-900 truncate">{it.name}</span>
                    {it.price !== null && <span className="text-xs text-gray-500 shrink-0">{fmtPrice(it.price)}</span>}
                  </div>
                  <p className="text-xs text-gray-500 truncate">{it.menu} · {it.category}</p>
                  {it.description && <p className="text-xs text-gray-400 truncate">{it.description}</p>}
                  <p className="text-[11px] text-gray-400 mt-0.5">
                    Eliminato il {fmtDate(it.deletedAt)} · <span className={d <= 7 ? 'text-red-500' : ''}>{d === 0 ? 'si cancella oggi' : d === 1 ? 'si cancella domani' : `si cancella tra ${d} giorni`}</span>
                  </p>
                </div>
                <div className="flex gap-1 shrink-0">
                  <button onClick={() => restore([it.id])} disabled={!!busy}
                    className="text-xs font-medium px-3 py-2 border border-gray-300 text-gray-700 hover:border-blue-500 hover:text-blue-600 disabled:opacity-50 min-w-[84px] flex justify-center">
                    {busy === `r:${it.id}` ? <Spinner /> : 'Ripristina'}
                  </button>
                  <button onClick={() => destroy([it.id])} disabled={!!busy} aria-label={`Elimina per sempre ${it.name}`}
                    className="text-xs px-3 py-2 text-gray-400 hover:text-red-600 disabled:opacity-50">
                    {busy === `d:${it.id}` ? <Spinner /> : 'Elimina'}
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
