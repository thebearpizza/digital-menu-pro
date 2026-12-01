'use server'

import { createClient } from '@/lib/supabase/server'
import { revalidatePath } from 'next/cache'

// Cestino dei piatti eliminati: ogni eliminazione (dal gestionale o dal bot
// Telegram) passa da qui grazie a un trigger nel database; dopo 90 giorni
// un'operazione programmata li cancella per sempre.

async function owner(restaurantId: string) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Sessione scaduta: accedi di nuovo.')
  const { data: r } = await supabase.from('restaurants').select('id').eq('id', restaurantId).eq('owner_id', user.id).maybeSingle()
  if (!r) throw new Error('Ristorante non trovato.')
  return supabase
}

const refresh = (restaurantId: string, menuIds: (string | null)[]) => {
  revalidatePath(`/admin/restaurants/${restaurantId}/cestino`)
  for (const m of menuIds) if (m) revalidatePath(`/admin/restaurants/${restaurantId}/menus/${m}`)
}

/** Rimette i piatti nel loro menu. */
export async function restoreFromTrash(restaurantId: string, ids: string[]) {
  const supabase = await owner(restaurantId)
  const { data: rows } = await supabase.from('dish_trash').select('id, menu_id').eq('restaurant_id', restaurantId).in('id', ids)
  for (const r of rows ?? []) {
    const { error } = await supabase.rpc('restore_trashed_dish', { p_id: r.id })
    if (error) throw new Error('Ripristino non riuscito, riprova.')
  }
  refresh(restaurantId, (rows ?? []).map(r => r.menu_id as string | null))
}

/** Elimina per sempre alcuni piatti (ids) o tutto il cestino (ids = null). */
export async function deleteFromTrash(restaurantId: string, ids: string[] | null) {
  const supabase = await owner(restaurantId)
  const q = supabase.from('dish_trash').delete().eq('restaurant_id', restaurantId)
  const { error } = await (ids ? q.in('id', ids) : q)
  if (error) throw new Error('Eliminazione non riuscita, riprova.')
  refresh(restaurantId, [])
}
