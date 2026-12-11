'use server'

import { createClient } from '@/lib/supabase/server'
import { cleanDays } from '@/lib/menuSchedule'
import { revalidatePath } from 'next/cache'
import { translateItems, translateEnabled } from '@/lib/translateEngine'
import { TARGET_LANGS, type DishTranslations } from '@/lib/translations'
import { moveCategoryText, saveCategoryTexts, type CategoryTextInput } from '@/lib/categoryTextSave'

// ── Allergen AI detection ─────────────────────────────────────────────────────

const ALLERGEN_PROMPT = `Sei un esperto di allergeni alimentari EU (Reg. 1169/2011).
Analizza nome e descrizione di un piatto e restituisci gli id degli allergeni CHIARAMENTE presenti.

Mappa id → allergene:
1 Cereali e glutine (grano, farina, pasta, pane, orzo, segale, avena, farro, cous cous, pangrattato)
2 Crostacei (gamberi, astice, granchio, scampi, mazzancolle)
3 Uova (uovo, maionese, pasta all'uovo, frittata)
4 Pesce (pesce, tonno, salmone, acciuga, baccalà, branzino, orata, merluzzo)
5 Arachidi
6 Soia (tofu, edamame, miso, salsa di soia, tempeh)
7 Latte e latticini (latte, burro, panna, formaggio, mozzarella, parmigiano, grana, pecorino, ricotta, yogurt, besciamella)
8 Frutta a guscio (noci, nocciole, mandorle, pistacchi, anacardi, pinoli, noci di macadamia, castagne — NON arachidi)
9 Sedano (sedano, sedano rapa, gambi di sedano)
10 Senape (senape, curry)
11 Semi di sesamo (sesamo, tahini, pasta di sesamo)
12 Solfiti (vino, aceto di vino, alcune carni lavorate, frutta secca, mosto)
13 Lupini (farina di lupini, biscotti con lupini)
14 Molluschi (cozze, vongole, seppie, polpo, calamari, ostrica)

REGOLE:
- Includi un id SOLO se l'allergene è un ingrediente esplicito o altamente probabile dal nome/descrizione.
- Sii conservativo: non aggiungere allergeni per semplici tracce o rischi di contaminazione.
- Se nome e descrizione non menzionano ingredienti chiari, restituisci lista vuota.`

const GEMINI_MODELS = () => Array.from(new Set([
  process.env.GEMINI_MODEL ?? 'gemini-3.8-flash',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
]))

const ALLERGEN_SCHEMA = {
  type: 'OBJECT',
  properties: {
    allergen_ids: { type: 'ARRAY', items: { type: 'INTEGER' } },
  },
  required: ['allergen_ids'],
}

export async function detectAllergens(name: string, description: string): Promise<number[]> {
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) throw new Error('Gemini non configurato (GEMINI_API_KEY mancante).')

  const userText = `Nome: ${name.trim()}${description.trim() ? `\nDescrizione: ${description.trim()}` : ''}`

  for (const model of GEMINI_MODELS()) {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: ALLERGEN_PROMPT }] },
          contents: [{ role: 'user', parts: [{ text: userText }] }],
          generationConfig: { temperature: 0, responseMimeType: 'application/json', responseSchema: ALLERGEN_SCHEMA },
        }),
      }
    )
    if (res.status === 404) continue
    if (!res.ok) {
      const b = await res.text().catch(() => '')
      if (res.status === 503 || res.status === 429 || res.status >= 500) continue
      throw new Error(`Gemini ${res.status}: ${b.slice(0, 200)}`)
    }
    const body = await res.json().catch(() => null)
    const raw = body?.candidates?.[0]?.content?.parts?.[0]?.text
    if (!raw) throw new Error('Risposta Gemini vuota.')
    const ids: number[] = (JSON.parse(raw)?.allergen_ids ?? [])
      .map(Number)
      .filter((n: number) => Number.isInteger(n) && n >= 1 && n <= 14)
      .sort((a: number, b: number) => a - b)
    return ids
  }
  throw new Error('Gemini non disponibile.')
}

async function verifyOwnership(supabase: any, restaurantId: string) {
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) throw new Error('Non autenticato')
  const { data: r } = await supabase
    .from('restaurants').select('id').eq('id', restaurantId).eq('owner_id', user.id).single()
  if (!r) throw new Error('Non autorizzato')
  return user
}

function revalidate(restaurantId: string, menuId: string) {
  revalidatePath(`/admin/restaurants/${restaurantId}/menus/${menuId}`)
}

export async function createDish(
  restaurantId: string,
  menuId: string,
  data: {
    name: string
    description: string
    price: string
    category: string
    image_url: string
    // Ritaglio foto: l'originale intero resta salvato per poter riposizionare
    // il riquadro in seguito; image_url punta sempre alla versione ritagliata.
    image_original_url?: string | null
    image_crop?: { x: number; y: number; w: number; h: number } | null
    // Inquadratura per il nuovo menu (formato della scheda): vedi lib/photoFrame.
    photo_frame?: { x: number; y: number; w: number; h: number; a: number } | null
    allergens: number[]
    pairing_dish_id: string | null
  }
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const price = data.price ? parseFloat(data.price) : null

  const { data: last } = await supabase
    .from('dishes').select('sort_order').eq('menu_id', menuId)
    .order('sort_order', { ascending: false }).limit(1).single()

  const { data: dish, error } = await supabase
    .from('dishes')
    .insert({
      restaurant_id: restaurantId,
      menu_id:       menuId,
      name:          data.name,
      description:   data.description || null,
      price:         price !== null && !isNaN(price) ? price : null,
      category:      data.category || null,
      image_url:     data.image_url || null,
      image_original_url: data.image_original_url || null,
      image_crop:    data.image_crop ?? null,
      photo_frame:   data.photo_frame ?? null,
      allergens:     data.allergens,
      pairing_dish_id: data.pairing_dish_id || null,
      is_active:     true,
      sort_order:    (last?.sort_order ?? -1) + 1,
    })
    .select('id, name, description, price, category, image_url, image_original_url, image_crop, photo_frame, allergens, sort_order, is_active, pairing_dish_id, pairing_label')
    .single()

  if (error) throw new Error(error.message)

  // Traduzioni (en/fr/de/es): NON qui — Gemini impiega secondi e il salvataggio
  // aspetterebbe. Il client chiama /api/dishes/translate subito dopo, in
  // sottofondo; se fallisce, ensureMenuTranslations recupera dopo.

  revalidate(restaurantId, menuId)
  return dish
}

export async function updateDish(
  restaurantId: string,
  menuId: string,
  dishId: string,
  data: {
    name: string
    description: string
    price: string
    category: string
    image_url: string
    image_original_url?: string | null
    image_crop?: { x: number; y: number; w: number; h: number } | null
    // Inquadratura per il nuovo menu (formato della scheda): vedi lib/photoFrame.
    photo_frame?: { x: number; y: number; w: number; h: number; a: number } | null
    allergens: number[]
    pairing_dish_id: string | null
  }
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const price = data.price ? parseFloat(data.price) : null

  // Stato precedente: serve per capire se rigenerare le traduzioni automatiche.
  const { data: old } = await supabase
    .from('dishes').select('name, description, translations').eq('id', dishId).single()

  const { data: dish, error } = await supabase
    .from('dishes')
    .update({
      name:          data.name,
      description:   data.description || null,
      price:         price !== null && !isNaN(price) ? price : null,
      category:      data.category || null,
      image_url:     data.image_url || null,
      image_original_url: data.image_original_url || null,
      image_crop:    data.image_crop ?? null,
      ...(data.photo_frame !== undefined ? { photo_frame: data.photo_frame } : {}),
      allergens:     data.allergens,
      pairing_dish_id: data.pairing_dish_id || null,
      updated_at:    new Date().toISOString(),
    })
    .eq('id', dishId)
    .select('id, name, description, price, category, image_url, image_original_url, image_crop, photo_frame, allergens, sort_order, is_active, pairing_dish_id, pairing_label')
    .single()

  if (error) throw new Error(error.message)

  // Nome o descrizione cambiati → le traduzioni automatiche sono stantie:
  // rigenerale (gli override manuali restano). Best effort, mai bloccante.
  const baseChanged = old &&
    (old.name !== data.name || (old.description ?? '') !== (data.description || ''))
  // Nome/descrizione cambiati → traduzioni da rigenerare: le fa il client in
  // sottofondo (/api/dishes/translate), senza far aspettare il salvataggio.

  revalidate(restaurantId, menuId)
  return { ...dish, retranslate: !!baseChanged }
}

export async function deleteDish(restaurantId: string, menuId: string, dishId: string) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { error } = await supabase.from('dishes').delete().eq('id', dishId)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
}

export async function reorderCategories(
  restaurantId: string,
  menuId: string,
  categoryOrder: string[]
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { error } = await supabase
    .from('menus')
    .update({ category_order: categoryOrder })
    .eq('id', menuId)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
}

/** Elimina una categoria e tutti i piatti che contiene, poi la rimuove
 *  da category_order. "Senza categoria" raggruppa i piatti con category null. */
export async function deleteCategory(restaurantId: string, menuId: string, category: string) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const isUncategorized = category === 'Senza categoria'
  const base = supabase.from('dishes').delete().eq('menu_id', menuId)
  const { error } = await (isUncategorized ? base.is('category', null) : base.eq('category', category))
  if (error) throw new Error(error.message)

  const { data: menu } = await supabase
    .from('menus').select('category_order, category_schedules, text_content').eq('id', menuId).single()
  const order = (menu?.category_order as string[] | null) ?? []
  const catSched = ((menu?.category_schedules ?? {}) as Record<string, unknown>)
  const hadSched = category in catSched
  if (hadSched) delete catSched[category]
  // La descrizione della categoria se ne va con lei.
  const textContent = moveCategoryText(menu?.text_content, category, null)
  if (order.includes(category) || hadSched || textContent) {
    const { error: err2 } = await supabase
      .from('menus')
      .update({
        category_order: order.filter(c => c !== category),
        ...(hadSched ? { category_schedules: catSched } : {}),
        ...(textContent ? { text_content: textContent } : {}),
      })
      .eq('id', menuId)
    if (err2) throw new Error(err2.message)
  }
  revalidate(restaurantId, menuId)
}

/** Rinomina una categoria: aggiorna i piatti che la usano e category_order.
 *  Rinominare "Senza categoria" assegna la nuova categoria ai piatti senza. */
export async function renameCategory(
  restaurantId: string,
  menuId: string,
  oldName: string,
  newName: string,
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const isUncategorized = oldName === 'Senza categoria'
  const base = supabase.from('dishes').update({ category: newName }).eq('menu_id', menuId)
  const { error } = await (isUncategorized ? base.is('category', null) : base.eq('category', oldName))
  if (error) throw new Error(error.message)

  const { data: menu } = await supabase
    .from('menus').select('category_order, translations, category_schedules, text_content').eq('id', menuId).single()
  const order = (menu?.category_order as string[] | null) ?? []

  // La programmazione oraria della categoria è indicizzata per nome: il
  // rename deve spostare la chiave, altrimenti la fascia va persa.
  const catSched = ((menu?.category_schedules ?? {}) as Record<string, unknown>)
  let schedChanged = false
  if (oldName in catSched) {
    catSched[newName] = catSched[oldName]; delete catSched[oldName]; schedChanged = true
  }

  // Le traduzioni delle categorie sono indicizzate per nome italiano: il
  // rename deve spostare la chiave, altrimenti la traduzione va persa.
  const menuTr = (menu?.translations ?? {}) as Record<string, any>
  let trChanged = false
  for (const lang of Object.keys(menuTr)) {
    const cats = menuTr[lang]?.categories
    if (cats && oldName in cats) {
      cats[newName] = cats[oldName]; delete cats[oldName]; trChanged = true
    }
    const manualCats = menuTr[lang]?.manual?.categories
    if (manualCats && oldName in manualCats) {
      manualCats[newName] = manualCats[oldName]; delete manualCats[oldName]; trChanged = true
    }
  }

  // Anche la descrizione della categoria segue il nome.
  const textContent = moveCategoryText(menu?.text_content, oldName, newName)

  if (order.includes(oldName) || trChanged || schedChanged || textContent) {
    const { error: err2 } = await supabase
      .from('menus')
      .update({
        category_order: order.map(c => (c === oldName ? newName : c)),
        ...(trChanged ? { translations: menuTr } : {}),
        ...(schedChanged ? { category_schedules: catSched } : {}),
        ...(textContent ? { text_content: textContent } : {}),
      })
      .eq('id', menuId)
    if (err2) throw new Error(err2.message)
  }
  revalidate(restaurantId, menuId)
}

// ── Descrizione di una categoria (breve o a pagina intera) ────────────────────

/** Salva (o toglie, con testo vuoto) la descrizione di una categoria; il
 *  testo nuovo viene tradotto nelle altre lingue. */
export async function updateCategoryText(restaurantId: string, menuId: string, category: string, value: CategoryTextInput) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { data: menu } = await supabase.from('menus').select('id').eq('id', menuId).eq('restaurant_id', restaurantId).maybeSingle()
  if (!menu) throw new Error('Menu non trovato')
  await saveCategoryTexts(supabase, menuId, { [category]: value })
  revalidate(restaurantId, menuId)
}

// ── Programmazione oraria: piatti e categorie ─────────────────────────────────
// Stessa semantica dei menu: fuori dalla fascia (ora italiana, fasce a cavallo
// di mezzanotte supportate) l'elemento sparisce dal menu pubblico.

type ScheduleInput = { enabled: boolean; from: string | null; until: string | null; days?: number[] | null }
/** Programmazione: giorni (1–7) e/o fascia oraria; senza fascia tutto il giorno. */
function validateSchedule(s: ScheduleInput) {
  if (!s.enabled) return
  if (Array.isArray(s.days) && s.days.length === 0) throw new Error('Scegli almeno un giorno.')
  if (!!s.from !== !!s.until) throw new Error('Indica orario di inizio e di fine.')
  if (s.from && s.from === s.until) throw new Error('Orario di inizio e di fine coincidono: scegli una fascia valida.')
  if (!s.from && !cleanDays(s.days)) throw new Error('Togli almeno un giorno o scegli una fascia oraria.')
}

export async function updateDishSchedule(
  restaurantId: string,
  menuId: string,
  dishId: string,
  schedule: ScheduleInput,
) {
  validateSchedule(schedule)
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { error } = await supabase
    .from('dishes')
    .update({
      schedule_enabled: schedule.enabled,
      schedule_from:    schedule.enabled ? schedule.from : null,
      schedule_until:   schedule.enabled ? schedule.until : null,
      schedule_days:    schedule.enabled ? cleanDays(schedule.days) : null,
      updated_at:       new Date().toISOString(),
    })
    .eq('id', dishId)
    .eq('menu_id', menuId)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
}

export async function updateCategorySchedule(
  restaurantId: string,
  menuId: string,
  category: string,
  schedule: ScheduleInput,
) {
  validateSchedule(schedule)
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { data: menu, error: readErr } = await supabase
    .from('menus').select('category_schedules').eq('id', menuId).single()
  if (readErr) throw new Error(readErr.message)
  const schedules = ((menu?.category_schedules ?? {}) as Record<string, unknown>)
  if (schedule.enabled) {
    schedules[category] = { enabled: true, from: schedule.from, until: schedule.until, days: cleanDays(schedule.days) }
  } else {
    delete schedules[category]  // spenta = nessuna voce: JSONB pulito
  }
  const { error } = await supabase
    .from('menus').update({ category_schedules: schedules }).eq('id', menuId)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
}

/** Imposta lo stesso prezzo su più piatti in un colpo solo (selezione multipla). */
export async function bulkUpdateDishPrices(
  restaurantId: string,
  menuId: string,
  dishIds: string[],
  price: number | null,
) {
  if (!dishIds.length) return
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { error } = await supabase
    .from('dishes')
    .update({ price, updated_at: new Date().toISOString() })
    .eq('menu_id', menuId)
    .in('id', dishIds)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
}

/** Import in blocco da modulo Excel: crea i piatti ricevuti (già validati lato
 *  client) accodandoli al menu. L'abbinamento è risolto per nome piatto, prima
 *  fra i piatti esistenti del menu, poi fra quelli appena creati. */
export async function bulkCreateDishes(
  restaurantId: string,
  menuId: string,
  rows: {
    name: string
    description: string | null
    price: number | null
    category: string
    image_url: string | null
    allergens: number[]
    pairing_name: string | null
    is_active: boolean
  }[],
) {
  if (!rows.length) return []
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const { data: last } = await supabase
    .from('dishes').select('sort_order').eq('menu_id', menuId)
    .order('sort_order', { ascending: false }).limit(1).maybeSingle()
  let sort = (last?.sort_order ?? -1) + 1

  const { data: created, error } = await supabase
    .from('dishes')
    .insert(rows.map(r => ({
      restaurant_id: restaurantId,
      menu_id:       menuId,
      name:          r.name,
      description:   r.description,
      price:         r.price,
      category:      r.category || null,
      image_url:     r.image_url,
      allergens:     r.allergens,
      is_active:     r.is_active,
      sort_order:    sort++,
    })))
    .select('id, name, description, price, category, image_url, allergens, sort_order, is_active, pairing_dish_id, pairing_label')
  if (error) throw new Error(error.message)

  // Seconda passata: risolvi gli abbinamenti per nome.
  const wantPairing = rows
    .map((r, i) => ({ r, dish: created?.[i] }))
    .filter(x => x.r.pairing_name && x.dish)
  if (wantPairing.length) {
    const { data: all } = await supabase
      .from('dishes').select('id, name').eq('menu_id', menuId)
    const byName = new Map((all ?? []).map(d => [String(d.name).trim().toLowerCase(), d.id]))
    for (const { r, dish } of wantPairing) {
      const targetId = byName.get(r.pairing_name!.trim().toLowerCase())
      if (targetId && targetId !== dish!.id) {
        const { error: pairErr } = await supabase
          .from('dishes').update({ pairing_dish_id: targetId }).eq('id', dish!.id)
        if (!pairErr) (dish as any).pairing_dish_id = targetId
      }
    }
  }

  // Terza passata: pre-genera le traduzioni di piatti e nuove categorie in blocco.
  // TIME-BOX: su import massivi la traduzione (Gemini, a chunk sequenziali con
  // retry) può richiedere molti secondi e bloccare la risposta del server action
  // → il pulsante "Importa modulo" sembra non funzionare (spinner all'infinito o
  // timeout serverless). I piatti sono GIÀ salvati: cappiamo l'attesa e lasciamo
  // che ensureMenuTranslations (apertura pannello traduzioni) recuperi il resto.
  if (translateEnabled() && created?.length) {
    const translateWork = (async () => {
      try {
        const newCats = Array.from(new Set(created.map(d => d.category).filter(Boolean))) as string[]
        const items = [
          ...created.flatMap(d => [
            { id: `${d.id}:name`, text: d.name as string },
            ...(d.description ? [{ id: `${d.id}:desc`, text: d.description as string }] : []),
          ]),
          ...newCats.map(c => ({ id: `cat:${c}`, text: c })),
        ]
        const res = await translateItems(items)

        await Promise.all(created.map(d => {
          const tr: DishTranslations = {}
          for (const lang of TARGET_LANGS) {
            const entry: NonNullable<DishTranslations[typeof lang]> = {}
            const n = res[`${d.id}:name`]?.[lang]
            if (n) entry.name = n
            const ds = res[`${d.id}:desc`]?.[lang]
            if (ds) entry.description = ds
            if (Object.keys(entry).length) tr[lang] = entry
          }
          return Object.keys(tr).length
            ? supabase.from('dishes').update({ translations: tr }).eq('id', d.id)
            : Promise.resolve(null)
        }))

        if (newCats.length) {
          const { data: menu } = await supabase
            .from('menus').select('translations').eq('id', menuId).single()
          const menuTr = (menu?.translations ?? {}) as Record<string, any>
          let changed = false
          for (const lang of TARGET_LANGS) {
            const entry = menuTr[lang] ?? (menuTr[lang] = {})
            const cats = entry.categories ?? (entry.categories = {})
            for (const c of newCats) {
              const t = res[`cat:${c}`]?.[lang]
              if (t && !cats[c] && !entry.manual?.categories?.[c]) { cats[c] = t; changed = true }
            }
          }
          if (changed) await supabase.from('menus').update({ translations: menuTr }).eq('id', menuId)
        }
      } catch (e: any) { console.error('bulkCreateDishes translate failed', e?.message) }
    })()
    // Non bloccare l'import oltre 5s sulle traduzioni (best effort).
    await Promise.race([translateWork, new Promise<void>(resolve => setTimeout(resolve, 5000))])
  }

  revalidate(restaurantId, menuId)
  return created ?? []
}

// ── MODULO 4: riordino piatti, duplicazione, spostamento ────────────────────────

const DISH_COLUMNS =
  'id, name, description, price, category, image_url, image_original_url, image_crop, photo_frame, allergens, sort_order, is_active, pairing_dish_id, pairing_label, master_dish_id, schedule_enabled, schedule_from, schedule_until, schedule_days'

/** Riscrive sort_order = indice per ogni piatto, nell'ordine ricevuto. */
export async function reorderDishes(
  restaurantId: string,
  menuId: string,
  dishIds: string[]
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const results = await Promise.all(
    dishIds.map((id, i) =>
      supabase.from('dishes').update({ sort_order: i }).eq('id', id).eq('menu_id', menuId)
    )
  )
  const failed = results.find(r => r.error)
  if (failed?.error) throw new Error(failed.error.message)

  // Stesso ordine nei duplicati: negli ALTRI menu, dentro la categoria con lo
  // stesso nome, i piatti con lo stesso nome seguono l'ordine appena dato qui.
  // Si scambiano solo le loro posizioni: gli altri piatti di quella categoria
  // restano dove sono. Best effort: un errore qui non annulla il riordino.
  try {
    const key = (v: string | null) => (v ?? '').trim().toLowerCase()
    const { data: all } = await supabase
      .from('dishes').select('id, menu_id, name, category, sort_order').eq('restaurant_id', restaurantId)
    const rank = new Map<string, Map<string, number>>()   // categoria → nome → posizione
    dishIds.forEach((id, i) => {
      const d = (all ?? []).find(x => x.id === id)
      if (!d) return
      const c = key(d.category)
      if (!rank.has(c)) rank.set(c, new Map())
      const r = rank.get(c)!
      if (!r.has(key(d.name))) r.set(key(d.name), i)
    })
    const groups = new Map<string, NonNullable<typeof all>>()
    for (const d of all ?? []) {
      if (d.menu_id === menuId) continue
      const r = rank.get(key(d.category))
      if (!r || !r.has(key(d.name))) continue
      const g = `${d.menu_id}|${key(d.category)}`
      if (!groups.has(g)) groups.set(g, [])
      groups.get(g)!.push(d)
    }
    const updates: PromiseLike<unknown>[] = []
    const touched = new Set<string>()
    for (const twins of Array.from(groups.values())) {
      if (twins.length < 2) continue
      const r = rank.get(key(twins[0].category))!
      const slots  = twins.map(t => t.sort_order ?? 0).sort((a, b) => a - b)
      const sorted = [...twins].sort((a, b) => r.get(key(a.name))! - r.get(key(b.name))!)
      sorted.forEach((t, i) => {
        if ((t.sort_order ?? 0) !== slots[i]) {
          updates.push(supabase.from('dishes').update({ sort_order: slots[i] }).eq('id', t.id))
          touched.add(t.menu_id)
        }
      })
    }
    await Promise.all(updates)
    Array.from(touched).forEach(m => revalidate(restaurantId, m))
  } catch (e: any) { console.error('reorder twins failed', e?.message) }

  revalidate(restaurantId, menuId)
}

/** Duplica un singolo piatto nello stesso menu, in coda. */
export async function duplicateDish(restaurantId: string, menuId: string, dishId: string) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const { data: src } = await supabase
    .from('dishes')
    .select('name, description, price, category, image_url, image_original_url, image_crop, photo_frame, allergens, pairing_dish_id, translations')
    .eq('id', dishId).single()
  if (!src) throw new Error('Piatto non trovato')

  const { data: last } = await supabase
    .from('dishes').select('sort_order').eq('menu_id', menuId)
    .order('sort_order', { ascending: false }).limit(1).single()

  const { data: dish, error } = await supabase
    .from('dishes')
    .insert({
      restaurant_id: restaurantId,
      menu_id:       menuId,
      name:          `${src.name} (copia)`,
      description:   src.description,
      price:         src.price,
      category:      src.category,
      image_url:     src.image_url,
      image_original_url: src.image_original_url,
      image_crop:    src.image_crop,
      photo_frame:   src.photo_frame,
      allergens:     src.allergens,
      pairing_dish_id: src.pairing_dish_id,
      translations:  src.translations ?? {},
      is_active:     true,
      sort_order:    (last?.sort_order ?? -1) + 1,
    })
    .select(DISH_COLUMNS)
    .single()

  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
  return dish
}

/** Duplica un'intera categoria: copia tutti i piatti in "<categoria> (copia)". */
export async function duplicateCategory(restaurantId: string, menuId: string, category: string) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const isUncategorized = category === 'Senza categoria'
  let q = supabase
    .from('dishes')
    .select('name, description, price, category, image_url, image_original_url, image_crop, photo_frame, allergens, pairing_dish_id, sort_order, translations')
    .eq('menu_id', menuId)
    .order('sort_order', { ascending: true })
  q = isUncategorized ? q.is('category', null) : q.eq('category', category)

  const { data: src } = await q
  const newCat = isUncategorized ? 'Senza categoria (copia)' : `${category} (copia)`
  if (!src?.length) return { category: newCat, dishes: [] }

  const { data: last } = await supabase
    .from('dishes').select('sort_order').eq('menu_id', menuId)
    .order('sort_order', { ascending: false }).limit(1).single()
  const base = (last?.sort_order ?? -1) + 1

  const rows = src.map((d, i) => ({
    restaurant_id: restaurantId,
    menu_id:       menuId,
    name:          d.name,
    description:   d.description,
    price:         d.price,
    category:      newCat,
    image_url:     d.image_url,
    image_original_url: d.image_original_url,
    image_crop:    d.image_crop,
    photo_frame:   d.photo_frame,
    allergens:     d.allergens,
    pairing_dish_id: d.pairing_dish_id,
    translations:  d.translations ?? {},
    is_active:     true,
    sort_order:    base + i,
  }))

  const { data: created, error } = await supabase.from('dishes').insert(rows).select(DISH_COLUMNS)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
  return { category: newCat, dishes: created ?? [] }
}

/** Sposta un piatto in un altro menu (in coda al menu di destinazione). */
export async function getMenuCategoriesForMove(restaurantId: string, menuId: string): Promise<string[]> {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { data } = await supabase
    .from('dishes').select('category').eq('menu_id', menuId).not('category', 'is', null)
  const cats = Array.from(new Set((data ?? []).map(d => d.category as string))).sort()
  return cats
}

export async function moveDishToMenu(
  restaurantId: string,
  fromMenuId: string,
  dishId: string,
  toMenuId: string,
  targetCategory?: string | null,
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const { data: last } = await supabase
    .from('dishes').select('sort_order').eq('menu_id', toMenuId)
    .order('sort_order', { ascending: false }).limit(1).single()

  const update: Record<string, unknown> = { menu_id: toMenuId, sort_order: (last?.sort_order ?? -1) + 1 }
  if (targetCategory != null) update.category = targetCategory

  const { error } = await supabase.from('dishes').update(update).eq('id', dishId)
  if (error) throw new Error(error.message)

  revalidate(restaurantId, fromMenuId)
  revalidate(restaurantId, toMenuId)
}

// ── MODULO 5: sync banner per nome (rilevamento gemelli + propagazione) ──────────

export interface DishTwin {
  id: string
  menu_id: string
  menuName: string
  name: string
  description: string | null
  price: number | null
  image_url: string | null
  allergens: number[]
  category: string | null
}

/** Trova piatti con lo stesso nome (case-insensitive) in altri menu dello stesso ristorante. */
export async function findDishTwins(restaurantId: string, menuId: string, dishId: string) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const { data: source } = await supabase
    .from('dishes')
    .select('id, menu_id, name, description, price, image_url, allergens, category')
    .eq('id', dishId).single()
  if (!source) return { source: null, twins: [] as DishTwin[] }

  const { data: twins } = await supabase
    .from('dishes')
    .select('id, menu_id, name, description, price, image_url, allergens, category')
    .eq('restaurant_id', restaurantId)
    .neq('id', dishId)
    .neq('menu_id', menuId)
    .ilike('name', source.name)

  const menuIds = Array.from(new Set((twins ?? []).map(t => t.menu_id)))
  let menuNames: Record<string, string> = {}
  if (menuIds.length) {
    const { data: menus } = await supabase.from('menus').select('id, name').in('id', menuIds)
    menuNames = Object.fromEntries((menus ?? []).map(m => [m.id, m.name]))
  }

  return {
    source,
    twins: (twins ?? []).map(t => ({ ...t, menuName: menuNames[t.menu_id] ?? 'Menu' })) as DishTwin[],
  }
}

/** Propaga i campi selezionati dal piatto sorgente ai gemelli indicati. */
export async function applyDishSync(
  restaurantId: string,
  sourceDishId: string,
  targetIds: string[],
  fields: string[]
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  if (!targetIds.length || !fields.length) return

  const { data: source } = await supabase
    .from('dishes')
    .select('description, price, image_url, image_original_url, image_crop, photo_frame, allergens, category, translations')
    .eq('id', sourceDishId).single()
  if (!source) throw new Error('Piatto non trovato')

  const patch: Record<string, any> = {}
  if (fields.includes('description')) patch.description = source.description
  if (fields.includes('price'))       patch.price       = source.price
  if (fields.includes('image_url')) {
    patch.image_url = source.image_url
    // La foto sincronizzata resta riposizionabile anche sui gemelli.
    patch.image_original_url = source.image_original_url
    patch.image_crop = source.image_crop
    patch.photo_frame = source.photo_frame
  }
  if (fields.includes('allergens'))   patch.allergens   = source.allergens
  if (fields.includes('category'))    patch.category    = source.category
  if (Object.keys(patch).length === 0) return

  const { error } = await supabase.from('dishes').update(patch).in('id', targetIds)
  if (error) throw new Error(error.message)

  // Descrizione sincronizzata → le traduzioni dei gemelli sono stantie:
  // propaga quelle del piatto sorgente (riferite al nuovo testo). Gli override
  // manuali dei gemelli decadono perché descrivevano il testo precedente.
  if (fields.includes('description')) {
    try {
      const srcTr = (source.translations ?? {}) as DishTranslations
      const { data: twins } = await supabase
        .from('dishes').select('id, translations').in('id', targetIds)
      await Promise.all((twins ?? []).map(t => {
        const tr = JSON.parse(JSON.stringify(t.translations ?? {})) as DishTranslations
        for (const lang of TARGET_LANGS) {
          const entry = tr[lang] ?? (tr[lang] = {})
          const srcDesc = srcTr[lang]?.description
          if (srcDesc) entry.description = srcDesc
          else delete entry.description
          if (entry.manual) delete entry.manual.description
        }
        return supabase.from('dishes').update({ translations: tr }).eq('id', t.id)
      }))
    } catch (e: any) { console.error('applyDishSync translations failed', e?.message) }
  }

  // I gemelli vivono in menu diversi: rivalidiamo l'intero template della pagina menu.
  revalidatePath('/admin/restaurants/[restaurantId]/menus/[menuId]', 'page')
}

// ── MODULO 3: soft-delete toggle (is_active) + sposta categoria ─────────────────

export async function toggleDishActive(
  restaurantId: string,
  menuId: string,
  dishId: string,
  active: boolean
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { data: src, error } = await supabase
    .from('dishes').update({ is_active: active }).eq('id', dishId).select('name').single()
  if (error) throw new Error(error.message)

  // Stesso piatto negli ALTRI menu del ristorante (stesso nome, come la
  // sincronizzazione dei "gemelli"): attivazione/disattivazione allineata.
  // ilike senza jolly: % _ \ nel nome vanno presi alla lettera.
  const exact = (src?.name ?? '').replace(/[\\%_]/g, (c: string) => `\\${c}`)
  let syncedMenus: string[] = []
  if (exact) {
    const { data: twins } = await supabase
      .from('dishes')
      .update({ is_active: active })
      .eq('restaurant_id', restaurantId)
      .neq('menu_id', menuId)
      .neq('is_active', active)
      .ilike('name', exact)
      .select('menu_id')
    syncedMenus = Array.from(new Set((twins ?? []).map(t => t.menu_id as string)))
    for (const m of syncedMenus) revalidate(restaurantId, m)
  }

  revalidate(restaurantId, menuId)
  return { syncedMenus: syncedMenus.length }
}

export async function toggleCategoryActive(
  restaurantId: string,
  menuId: string,
  category: string,
  active: boolean
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const isUncategorized = category === 'Senza categoria'
  const base = supabase.from('dishes').update({ is_active: active }).eq('menu_id', menuId)
  const { error } = await (isUncategorized ? base.is('category', null) : base.eq('category', category))
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
}

/** Sposta tutti i piatti di una categoria in un altro menu. */
export async function moveCategoryToMenu(
  restaurantId: string,
  fromMenuId: string,
  category: string,
  toMenuId: string
) {
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const isUncategorized = category === 'Senza categoria'
  const qSrc = supabase.from('dishes').select('id').eq('menu_id', fromMenuId)
  const { data: srcDishes } = await (isUncategorized ? qSrc.is('category', null) : qSrc.eq('category', category))
  if (!srcDishes?.length) return

  const { data: last } = await supabase
    .from('dishes').select('sort_order').eq('menu_id', toMenuId)
    .order('sort_order', { ascending: false }).limit(1).single()
  const base = (last?.sort_order ?? -1) + 1

  const results = await Promise.all(
    srcDishes.map((d, i) =>
      supabase.from('dishes').update({ menu_id: toMenuId, sort_order: base + i }).eq('id', d.id)
    )
  )
  const failed = results.find(r => r.error)
  if (failed?.error) throw new Error(failed.error.message)

  revalidate(restaurantId, fromMenuId)
  revalidate(restaurantId, toMenuId)
}

export async function syncDishToMasters(
  restaurantId: string,
  dishId: string,
  masterDishId: string,
  fields: string[]
) {
  const supabase = await createClient()
  const user = await verifyOwnership(supabase, restaurantId)

  const { data: source } = await supabase
    .from('dishes').select('name, description, price, image_url, image_original_url, image_crop, photo_frame, allergens, translations').eq('id', dishId).single()
  if (!source) throw new Error('Piatto non trovato')

  const { data: targets } = await supabase
    .from('dishes').select('id').eq('master_dish_id', masterDishId).neq('id', dishId)
  if (!targets?.length) return

  const patch: Record<string, any> = {}
  if (fields.includes('name'))        patch.name        = source.name
  if (fields.includes('description')) patch.description = source.description
  if (fields.includes('price'))       patch.price       = source.price
  if (fields.includes('image_url')) {
    patch.image_url = source.image_url
    patch.image_original_url = source.image_original_url
    patch.image_crop = source.image_crop
    patch.photo_frame = source.photo_frame
  }
  if (fields.includes('allergens'))   patch.allergens   = source.allergens

  if (Object.keys(patch).length === 0) return

  // Nome/descrizione sincronizzati → i testi dei target diventano identici al
  // sorgente: propaga anche le sue traduzioni (quelle vecchie sarebbero stantie).
  if (fields.includes('name') || fields.includes('description')) {
    patch.translations = source.translations ?? {}
  }

  const { error } = await supabase
    .from('dishes').update(patch)
    .in('id', targets.map(t => t.id))
  if (error) throw new Error(error.message)

  // Log sync
  await supabase.from('sync_logs').insert({
    restaurant_id: restaurantId,
    source_dish_id: dishId,
    target_dish_id: targets[0].id,
    synced_fields: fields,
    performed_by: user.id,
  })
}

// ── MODULO 6: drag tra categorie + azioni multiple ──────────────────────────────

/**
 * Sposta uno o più piatti in un'altra categoria dello stesso menu (drag tra
 * categorie). Aggiorna la categoria dei piatti spostati e riscrive il sort_order
 * di tutti i piatti secondo `orderedIds` (ordine piatto piatto risultante, flat
 * su tutte le categorie). `category` null = "Senza categoria".
 */
export async function moveDishesToCategory(
  restaurantId: string,
  menuId: string,
  dishIds: string[],
  category: string | null,
  orderedIds: string[],
) {
  if (!dishIds.length) return
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const { error: catErr } = await supabase
    .from('dishes').update({ category }).in('id', dishIds).eq('menu_id', menuId)
  if (catErr) throw new Error(catErr.message)

  if (orderedIds.length) {
    const results = await Promise.all(
      orderedIds.map((id, i) =>
        supabase.from('dishes').update({ sort_order: i }).eq('id', id).eq('menu_id', menuId)
      )
    )
    const failed = results.find(r => r.error)
    if (failed?.error) throw new Error(failed.error.message)
  }
  revalidate(restaurantId, menuId)
}

/** Elimina più piatti in un colpo solo (selezione multipla). */
export async function bulkDeleteDishes(
  restaurantId: string,
  menuId: string,
  dishIds: string[],
) {
  if (!dishIds.length) return
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { error } = await supabase.from('dishes').delete().in('id', dishIds).eq('menu_id', menuId)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
}

/** Duplica più piatti in un colpo solo (selezione multipla): copie "(copia)"
 *  accodate al menu, ognuna nella categoria del rispettivo originale. */
export async function bulkDuplicateDishes(
  restaurantId: string,
  menuId: string,
  dishIds: string[],
) {
  if (!dishIds.length) return []
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const { data: srcs, error: readErr } = await supabase
    .from('dishes')
    .select('id, name, description, price, category, image_url, image_original_url, image_crop, photo_frame, allergens, pairing_dish_id, translations, schedule_enabled, schedule_from, schedule_until, schedule_days, sort_order')
    .in('id', dishIds)
    .eq('menu_id', menuId)
  if (readErr) throw new Error(readErr.message)
  if (!srcs?.length) return []

  const { data: last } = await supabase
    .from('dishes').select('sort_order').eq('menu_id', menuId)
    .order('sort_order', { ascending: false }).limit(1).maybeSingle()
  let nextOrder = (last?.sort_order ?? -1) + 1

  // Copie nell'ordine originale dei piatti, accodate al menu.
  const rows = [...srcs]
    .sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0))
    .map(src => ({
      restaurant_id:    restaurantId,
      menu_id:          menuId,
      name:             `${src.name} (copia)`,
      description:      src.description,
      price:            src.price,
      category:         src.category,
      image_url:        src.image_url,
      image_original_url: src.image_original_url,
      image_crop:       src.image_crop,
      allergens:        src.allergens,
      pairing_dish_id:  src.pairing_dish_id,
      translations:     src.translations ?? {},
      schedule_enabled: src.schedule_enabled ?? false,
      schedule_from:    src.schedule_from,
      schedule_until:   src.schedule_until,
      schedule_days:    src.schedule_days,
      is_active:        true,
      sort_order:       nextOrder++,
    }))

  const { data: created, error } = await supabase.from('dishes').insert(rows).select(DISH_COLUMNS)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
  return created ?? []
}

/** Programmazione oraria su più piatti in un colpo solo (selezione multipla). */
export async function bulkUpdateDishSchedules(
  restaurantId: string,
  menuId: string,
  dishIds: string[],
  schedule: ScheduleInput,
) {
  if (!dishIds.length) return
  validateSchedule(schedule)
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { error } = await supabase
    .from('dishes')
    .update({
      schedule_enabled: schedule.enabled,
      schedule_from:    schedule.enabled ? schedule.from : null,
      schedule_until:   schedule.enabled ? schedule.until : null,
      schedule_days:    schedule.enabled ? cleanDays(schedule.days) : null,
      updated_at:       new Date().toISOString(),
    })
    .in('id', dishIds)
    .eq('menu_id', menuId)
  if (error) throw new Error(error.message)
  revalidate(restaurantId, menuId)
}

/** Sposta più piatti in un altro menu (selezione multipla), in coda. */
export async function bulkMoveDishesToMenu(
  restaurantId: string,
  fromMenuId: string,
  dishIds: string[],
  toMenuId: string,
  targetCategory?: string | null,
) {
  if (!dishIds.length || fromMenuId === toMenuId) return
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)

  const { data: last } = await supabase
    .from('dishes').select('sort_order').eq('menu_id', toMenuId)
    .order('sort_order', { ascending: false }).limit(1).maybeSingle()
  const base = (last?.sort_order ?? -1) + 1

  const results = await Promise.all(
    dishIds.map((id, i) => {
      const update: Record<string, unknown> = { menu_id: toMenuId, sort_order: base + i }
      if (targetCategory != null) update.category = targetCategory
      return supabase.from('dishes').update(update).eq('id', id).eq('menu_id', fromMenuId)
    })
  )
  const failed = results.find(r => r.error)
  if (failed?.error) throw new Error(failed.error.message)

  revalidate(restaurantId, fromMenuId)
  revalidate(restaurantId, toMenuId)
}

// ── Stesso prodotto negli altri menu (eliminazione e spostamento) ─────────────
// "Lo stesso prodotto" = stesso nome (senza badare a maiuscole e spazi) nella
// stessa categoria, in un altro menu del ristorante.

export interface TwinGroup {
  dishId: string
  name:   string
  twins:  { id: string; menuId: string; menuName: string; category: string }[]
}
const NO_CAT = 'Senza categoria'
const normName = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('it-IT')
const catOf = (c: string | null | undefined) => (c ?? '').trim() || NO_CAT

/** Per ogni piatto (nome e categoria di partenza) i suoi doppioni negli altri menu. */
export async function findTwinsForDishes(
  restaurantId: string,
  menuId: string,
  items: { dishId: string; name: string; category: string | null }[],
): Promise<TwinGroup[]> {
  if (!items.length) return []
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const [{ data: others }, { data: menus }] = await Promise.all([
    supabase.from('dishes').select('id, menu_id, name, category')
      .eq('restaurant_id', restaurantId).neq('menu_id', menuId),
    supabase.from('menus').select('id, name').eq('restaurant_id', restaurantId),
  ])
  const menuName = Object.fromEntries((menus ?? []).map(m => [m.id as string, m.name as string]))
  return items.map(it => ({
    dishId: it.dishId,
    name: it.name,
    twins: (others ?? [])
      .filter(o => normName(o.name as string) === normName(it.name) && catOf(o.category as string | null) === catOf(it.category))
      .map(o => ({ id: o.id as string, menuId: o.menu_id as string, menuName: menuName[o.menu_id as string] ?? 'Menu', category: catOf(o.category as string | null) })),
  })).filter(g => g.twins.length > 0)
}

/** Elimina i doppioni scelti (finiscono nel Cestino come gli altri). */
export async function deleteTwinDishes(restaurantId: string, ids: string[]) {
  if (!ids.length) return
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { data, error } = await supabase.from('dishes').delete()
    .in('id', ids).eq('restaurant_id', restaurantId).select('menu_id')
  if (error) throw new Error(error.message)
  for (const m of Array.from(new Set((data ?? []).map(d => d.menu_id as string)))) revalidate(restaurantId, m)
}

/** Sposta i doppioni scelti nella categoria indicata del loro menu, in fondo. */
export async function moveTwinDishes(restaurantId: string, ids: string[], category: string) {
  if (!ids.length) return
  const supabase = await createClient()
  await verifyOwnership(supabase, restaurantId)
  const { data: rows } = await supabase.from('dishes').select('id, menu_id')
    .in('id', ids).eq('restaurant_id', restaurantId)
  const target = category === NO_CAT ? null : category
  const byMenu = new Map<string, string[]>()
  for (const r of rows ?? []) byMenu.set(r.menu_id as string, [...(byMenu.get(r.menu_id as string) ?? []), r.id as string])
  for (const [m, dishIds] of Array.from(byMenu)) {
    const { data: last } = await supabase.from('dishes').select('sort_order').eq('menu_id', m)
      .order('sort_order', { ascending: false }).limit(1).maybeSingle()
    let next = ((last?.sort_order as number | null) ?? -1) + 1
    for (const id of dishIds) {
      const { error } = await supabase.from('dishes')
        .update({ category: target, sort_order: next++, updated_at: new Date().toISOString() }).eq('id', id)
      if (error) throw new Error(error.message)
    }
    revalidate(restaurantId, m)
  }
}
