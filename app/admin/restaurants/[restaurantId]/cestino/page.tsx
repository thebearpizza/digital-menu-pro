import { createClient } from '@/lib/supabase/server'
import TrashList from './TrashList'

const TRASH_DAYS = 90

export default async function TrashPage({ params }: { params: { restaurantId: string } }) {
  const supabase = await createClient()
  const { data } = await supabase.from('dish_trash')
    .select('id, menu_id, name, category, dish, deleted_at, menus(name)')
    .eq('restaurant_id', params.restaurantId)
    .order('deleted_at', { ascending: false })
    .limit(500)
  const items = (data ?? []).map(r => {
    const d = (r.dish ?? {}) as { price?: number | string | null; description?: string | null }
    return {
      id: r.id as string,
      name: r.name as string,
      category: (r.category as string | null) || 'Senza categoria',
      menu: ((r.menus as unknown as { name?: string } | null)?.name) ?? 'Menu',
      price: d.price === null || d.price === undefined || d.price === '' ? null : Number(d.price),
      description: d.description ?? null,
      deletedAt: r.deleted_at as string,
    }
  })
  return <TrashList restaurantId={params.restaurantId} items={items} days={TRASH_DAYS} />
}
