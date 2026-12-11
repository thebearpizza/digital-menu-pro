'use client'
import type { PhotoShape } from '@/lib/photoFrame'

import { useState, useCallback, useRef, useEffect } from 'react'
import { formatAllergensShort } from '@/lib/allergens'
import { useAllergenCatalog } from '@/components/AllergenCatalog'
import {
  DndContext, closestCorners, DragEndEvent, DragStartEvent, DragOverEvent, DragOverlay,
  PointerSensor, TouchSensor, useSensor, useSensors, pointerWithin, MeasuringStrategy,
  defaultDropAnimationSideEffects, type CollisionDetection, type DropAnimation,
} from '@dnd-kit/core'
import {
  arrayMove,
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import DishForm from './DishForm'
import DishSyncBannerModal from './DishSyncBannerModal'
import MoveDishModal from './MoveDishModal'
import MoveCategoryModal from './MoveCategoryModal'
import ExcelImportExport from './ExcelImportExport'
import TranslationPanel, { LangBar } from './TranslationPanel'
import { ALL_LANGS, LANG_LABELS, type Lang } from '@/lib/translations'
import { FlagIcon } from '@/components/ui/FlagIcon'
import VisibilityToggle from '@/components/ui/VisibilityToggle'
import { Spinner } from '@/components/ui/Spinner'
import {
  deleteDish, reorderCategories, reorderDishes, updateCategoryText,
  duplicateDish, duplicateCategory, deleteCategory, renameCategory, bulkUpdateDishPrices, findDishTwins, DishTwin,
  toggleDishActive, toggleCategoryActive,
  moveDishesToCategory, bulkDeleteDishes, bulkMoveDishesToMenu, getMenuCategoriesForMove,
  findTwinsForDishes, deleteTwinDishes, moveTwinDishes, type TwinGroup,
  updateDishSchedule, updateCategorySchedule, bulkDuplicateDishes, bulkUpdateDishSchedules,
} from './actions'
import { useStaggerEntrance } from '@/lib/animations'
import { windowLabel, type CategorySchedules } from '@/lib/menuSchedule'
import ScheduleModal from '../ScheduleModal'
import CategoryTextModal, { type CategoryTextValue } from './CategoryTextModal'
import TwinPromptModal from './TwinPromptModal'

interface Dish {
  id: string
  name: string
  description: string | null
  price: number | null
  category: string | null
  image_url: string | null
  image_original_url: string | null
  image_crop: { x: number; y: number; w: number; h: number } | null
  photo_frame?: { x: number; y: number; w: number; h: number; a: number } | null
  allergens: number[]
  sort_order: number
  is_active: boolean
  pairing_dish_id: string | null
  pairing_label: string | null
  master_dish_id: string | null
  schedule_enabled: boolean | null
  schedule_from: string | null
  schedule_until: string | null
  schedule_days?: number[] | null
}

interface SimpleDish { id: string; name: string; category: string; menu_id: string }
interface SimpleMenu  { id: string; name: string }

interface Props {
  restaurantId: string
  menuId: string
  initialDishes: Dish[]
  allDishes: SimpleDish[]
  allMenus: SimpleMenu[]
  initialCategoryOrder: string[] | null
  initialCategorySchedules: CategorySchedules
  /** Descrizioni delle categorie (testo e modo), per nome. */
  initialCategoryTexts?: Record<string, CategoryTextValue>
  // Bottone "Scarica PDF": costruito dal chiamante (page.tsx, che ha già
  // tutti i dati serviti — nome ristorante/menu, tema, pagine extra) e
  // annegato qui nella riga azioni unificata di tablet/desktop, invece di
  // restare nella posizione separata accanto al breadcrumb (quella resta
  // solo su mobile, invariata — vedi page.tsx).
  pdfButton?: React.ReactNode
  /** Formato della foto nel nuovo menu e se il QR lo usa già (Inquadra). */
  photoFormat?: { shape: PhotoShape; newMenu: boolean }
}

interface SourceDish {
  id: string
  name: string
  description: string | null
  price: number | null
  image_url: string | null
  allergens: number[]
  category: string | null
}

// ── Helper: rilevamento differenze per il banner di sync ──────────────────────

function sameAllergens(a: number[] = [], b: number[] = []) {
  const x = [...a].sort((m, n) => m - n)
  const y = [...b].sort((m, n) => m - n)
  return x.length === y.length && x.every((v, i) => v === y[i])
}

function anyFieldDiffers(s: SourceDish, twins: DishTwin[]): boolean {
  return twins.some(t => {
    const priceDiff =
      !(s.price == null && t.price == null) && Number(s.price ?? NaN) !== Number(t.price ?? NaN)
    return (
      (s.description ?? '') !== (t.description ?? '') ||
      priceDiff ||
      (s.image_url ?? '') !== (t.image_url ?? '') ||
      !sameAllergens(s.allergens, t.allergens)
    )
  })
}

// ── Sortable dish row ─────────────────────────────────────────────────────────

/** Copia della riga del piatto che segue il dito durante il trascinamento;
 *  con più piatti, altre schede sotto e il numero. */
function DishDragCard({ dish, count }: { dish: Dish; count: number }) {
  const card = 'absolute inset-0 bg-white border border-gray-200 rounded-xl shadow-md'
  return (
    <div className="relative w-full" style={{ animation: 'lito-lift 160ms ease-out both' }}>
      <style>{`@keyframes lito-lift { from { transform: scale(1) rotate(0deg) } to { transform: scale(1.02) rotate(-0.6deg) } }`}</style>
      {count > 2 && <div className={card} style={{ transform: 'translate(10px, 10px) rotate(1.6deg)' }} />}
      {count > 1 && <div className={card} style={{ transform: 'translate(5px, 5px) rotate(0.8deg)' }} />}
      <div className="relative bg-white border border-blue-300 rounded-xl shadow-2xl px-3 h-[84px] flex items-center gap-3 cursor-grabbing">
        <span className="text-gray-400 text-base leading-none shrink-0">⠿</span>
        {dish.image_url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={dish.image_url} alt="" className="w-14 h-14 rounded-xl object-cover shrink-0 border border-gray-200 bg-gray-100" draggable={false} />
        ) : (
          <div className="w-14 h-14 rounded-xl shrink-0 border border-gray-200 bg-gray-100" aria-hidden />
        )}
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-gray-900 leading-snug line-clamp-2 break-words">{dish.name}</div>
          <div className="mt-1 text-xs font-semibold text-blue-700 tabular-nums">{dish.price != null ? `€ ${Number(dish.price).toFixed(2)}` : '—'}</div>
        </div>
        {count > 1 && (
          <span className="absolute -top-2.5 -right-2.5 min-w-[26px] h-[26px] px-1.5 rounded-full bg-blue-600 text-white text-xs font-bold flex items-center justify-center shadow-lg">
            {count}
          </span>
        )}
      </div>
    </div>
  )
}

function SortableDish({
  dish,
  selected,
  onSelect,
  onEdit,
  onDelete,
  onDuplicate,
  onMove,
  onToggle,
  onSchedule,
  deletingId,
  ghost,
  folded,
}: {
  /** Trascinamento: quanti piatti rappresenta il segnaposto (questo piatto in mano). */
  ghost?: number
  /** Trascinamento di più piatti: gli altri selezionati si raccolgono sotto quello in mano. */
  folded?: boolean
  dish: Dish
  selected: boolean
  onSelect: (dish: Dish, checked: boolean) => void
  onEdit: (dish: Dish) => void
  onDelete: (dish: Dish) => void
  onDuplicate: (dish: Dish) => void
  onMove: (dish: Dish) => void
  onToggle: (dish: Dish) => void
  onSchedule: (dish: Dish) => void
  deletingId: string | null
}) {
  const allergenCatalog = useAllergenCatalog()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: dish.id })

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition: [transition, 'height 220ms ease, opacity 180ms ease'].filter(Boolean).join(', '),
    ...(folded ? { height: 0, opacity: 0, overflow: 'hidden', borderTopWidth: 0 } : {}),
  }

  const [kebabOpen, setKebabOpen] = useState(false)
  const kebabRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!kebabOpen) return
    function onOut(e: MouseEvent) {
      if (kebabRef.current && !kebabRef.current.contains(e.target as Node)) setKebabOpen(false)
    }
    document.addEventListener('mousedown', onOut)
  return () => document.removeEventListener('mousedown', onOut)
  }, [kebabOpen])

  // Il piatto in mano lascia una sagoma dove andrà a finire.
  if (isDragging) return (
    <li ref={setNodeRef} style={style} className="px-3 h-[84px] flex items-center">
      <div className="flex-1 h-[68px] rounded-xl border-2 border-dashed border-blue-300 bg-blue-50/70 flex items-center justify-center text-xs font-medium text-blue-500">
        {ghost && ghost > 1 ? `${ghost} piatti` : ''}
      </div>
    </li>
  )

  return (
    <li
      ref={setNodeRef}
      style={style}
      className={`px-3 h-[84px] hover:bg-gray-50 flex items-center gap-2 ${!dish.is_active ? 'opacity-40' : ''}`}
    >
      {/* Drag handle */}
      <button
        {...attributes} {...listeners}
        className="text-gray-300 hover:text-gray-500 cursor-grab active:cursor-grabbing shrink-0 touch-none select-none text-base leading-none min-h-[44px] min-w-[20px] flex items-center justify-center"
        aria-label="Trascina per riordinare"
        title="Trascina per riordinare"
      >
        ⠿
      </button>

      <input
        type="checkbox"
        checked={selected}
        onChange={e => onSelect(dish, e.target.checked)}
        onClick={e => e.stopPropagation()}
        className="accent-blue-600 w-4 h-4 shrink-0 cursor-pointer"
        aria-label={`Seleziona ${dish.name}`}
      />

      {/* Mini-anteprima foto: mostra a colpo d'occhio quali piatti hanno
          un'immagine caricata. loading=lazy: nessun impatto su liste lunghe. */}
      {dish.image_url ? (
        <img
          src={dish.image_url}
          alt=""
          loading="lazy"
          className="w-14 h-14 rounded-xl object-cover shrink-0 border border-gray-200 bg-gray-100"
          draggable={false}
        />
      ) : (
        <div className="w-14 h-14 rounded-xl shrink-0 border border-gray-200 bg-gray-100 flex items-center justify-center text-gray-300" aria-hidden>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="5" width="18" height="14" rx="3" /><circle cx="9" cy="10" r="1.6" /><path d="m21 16-5-5-8 8" />
          </svg>
        </div>
      )}

      <div
        className="flex-1 min-w-0 cursor-pointer hover:opacity-70 transition-opacity"
        onClick={() => onEdit(dish)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => e.key === 'Enter' && onEdit(dish)}
        aria-label={`Modifica ${dish.name}`}
      >
        <div className="text-sm font-medium text-gray-900 leading-snug line-clamp-2 break-words">
          {dish.name}
          {windowLabel(dish.schedule_enabled, dish.schedule_from, dish.schedule_until, dish.schedule_days) && (
            <span className="ml-2 text-[10px] font-normal text-blue-500 whitespace-nowrap">
              🕐 {windowLabel(dish.schedule_enabled, dish.schedule_from, dish.schedule_until, dish.schedule_days)}
            </span>
          )}
        </div>
        <div className="mt-1 flex items-baseline gap-1.5 min-w-0 text-xs">
          <span className="font-semibold text-blue-700 tabular-nums whitespace-nowrap">
            {dish.price != null ? `€ ${Number(dish.price).toFixed(2)}` : '—'}
          </span>
          {dish.allergens?.length > 0 && (
            <span className="text-[10px] text-orange-500 truncate">· Allergeni: {formatAllergensShort(dish.allergens, allergenCatalog)}</span>
          )}
        </div>
      </div>

      <div className="flex items-center gap-0.5 shrink-0">

        <VisibilityToggle isVisible={dish.is_active} onToggle={() => onToggle(dish)} />

        <div className="relative" ref={kebabRef}>
          <button
            onClick={() => setKebabOpen(o => !o)}
            className="flex items-center justify-center w-[36px] h-[36px] text-gray-400 hover:text-gray-700 text-lg leading-none rounded transition-colors hover:bg-gray-100"
            aria-label="Azioni piatto"
          >
            ⋮
          </button>
          {kebabOpen && (
            <div className="absolute right-0 top-full mt-1 z-50 bg-white border border-gray-200 shadow-lg min-w-[148px] py-1">
              <button
                onClick={() => { onEdit(dish); setKebabOpen(false) }}
                className="w-full text-left px-4 py-2.5 text-sm text-blue-600 hover:bg-blue-50"
              >
                Modifica
              </button>
              <button
                onClick={() => { onDuplicate(dish); setKebabOpen(false) }}
                className="w-full text-left px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                Duplica
              </button>
              <button
                onClick={() => { onMove(dish); setKebabOpen(false) }}
                className="w-full text-left px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                Sposta in
              </button>
              <button
                onClick={() => { onSchedule(dish); setKebabOpen(false) }}
                className="w-full text-left px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50"
              >
                Programmazione oraria
              </button>
              <div className="h-px bg-gray-100 my-1" />
              <button
                onClick={() => { onDelete(dish); setKebabOpen(false) }}
                disabled={deletingId === dish.id}
                className="w-full text-left px-4 py-2.5 text-sm text-red-500 hover:bg-red-50 disabled:opacity-40"
              >
                Elimina
              </button>
            </div>
          )}
        </div>
      </div>
    </li>
  )
}

// ── Modale programmazione oraria (piatto o categoria) ─────────────────────────
// Stessa semantica dei menu: fuori fascia (ora italiana, fasce a cavallo di
// mezzanotte supportate) l'elemento sparisce dal menu pubblico.

// ── Sortable category block ───────────────────────────────────────────────────
// NOTE: no DndContext here — the single top-level DndContext handles both
// category reorder and dish reorder/cross-category moves.

function SortableCategory({
  cat,
  dishes,
  expanded,
  onToggle,
  onEdit,
  onDelete,
  onDuplicateDish,
  onMoveDish,
  onToggleDish,
  onDuplicateCategory,
  onDeleteCategory,
  onRenameCategory,
  onAddDish,
  onMoveCategory,
  onToggleCategory,
  onScheduleCategory,
  onScheduleDish,
  onTextCategory,
  catScheduleLabel,
  catTextLabel,
  deletingId,
  selectedIds,
  onSelectDish,
  dragId,
  dragGroup,
  dropTarget,
}: {
  dragId: string | null
  dragGroup: string[]
  /** Si sta trascinando un piatto sopra questa categoria (chiusa). */
  dropTarget: boolean
  cat: string
  dishes: Dish[]
  expanded: boolean
  onToggle: () => void
  onEdit: (dish: Dish) => void
  onDelete: (dish: Dish) => void
  onDuplicateDish: (dish: Dish) => void
  onMoveDish: (dish: Dish) => void
  onToggleDish: (dish: Dish) => void
  onDuplicateCategory: (cat: string) => void
  onDeleteCategory: (cat: string) => void
  onRenameCategory: (cat: string) => void
  onAddDish: (cat: string) => void
  onMoveCategory: (cat: string) => void
  onToggleCategory: (cat: string, active: boolean) => void
  onScheduleCategory: (cat: string) => void
  onScheduleDish: (dish: Dish) => void
  onTextCategory: (cat: string) => void
  catScheduleLabel: string | null
  catTextLabel: string | null
  deletingId: string | null
  selectedIds: Set<string>
  onSelectDish: (dish: Dish, checked: boolean) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: cat })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  }

  const [kebabOpen, setKebabOpen] = useState(false)
  const kebabRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!kebabOpen) return
    function onClickOutside(e: MouseEvent) {
      if (kebabRef.current && !kebabRef.current.contains(e.target as Node)) {
        setKebabOpen(false)
      }
    }
    document.addEventListener('mousedown', onClickOutside)
    return () => document.removeEventListener('mousedown', onClickOutside)
  }, [kebabOpen])

  const allActive   = dishes.length > 0 && dishes.every(d => d.is_active)
  const anyActive   = dishes.some(d => d.is_active)
  const toggleActive = allActive || anyActive

  return (
    <div ref={setNodeRef} style={style} className={`bg-white border transition-shadow ${dropTarget ? 'border-blue-400 ring-2 ring-blue-300' : 'border-gray-200'}`}>
      {/* Category header — py-1 (non py-2.5): l'altezza minima della riga è
          comunque 44px, imposta dai bottoni interni (drag handle, occhio,
          kebab, freccetta — min-h/h-[44px], target tattile standard, MAI
          ridotti). Il padding verticale qui è solo lo spazio bianco intorno
          a quel blocco da 44px: ridurlo accorcia la riga senza toccare
          l'area cliccabile di nessun controllo. */}
      <div className="px-3 py-1 bg-gray-50 border-b border-gray-200 flex items-center gap-2">
        <button
          {...attributes} {...listeners}
          className="text-gray-300 hover:text-gray-500 cursor-grab active:cursor-grabbing shrink-0 touch-none select-none text-base leading-none min-h-[44px] min-w-[36px] flex items-center justify-center"
          aria-label="Trascina per riordinare la categoria"
          title="Trascina per riordinare"
        >
          ⠿
        </button>

        <button
          onClick={onToggle}
          className="flex-1 flex items-center gap-2 text-left min-w-0 min-h-[44px]"
        >
          <span className="text-xs font-semibold uppercase tracking-wide text-gray-600 truncate">{cat}</span>
          <span className="text-xs text-gray-400 shrink-0">({dishes.length})</span>
          {catScheduleLabel && (
            <span className="text-[10px] text-blue-500 shrink-0 whitespace-nowrap">🕐 {catScheduleLabel}</span>
          )}
          {catTextLabel && (
            <span className="text-[10px] text-gray-400 shrink-0 whitespace-nowrap">¶ {catTextLabel}</span>
          )}
        </button>

        <div className="flex items-center shrink-0" ref={kebabRef}>
          {dishes.length > 0 && (
            <VisibilityToggle
              isVisible={toggleActive}
              onToggle={() => onToggleCategory(cat, !toggleActive)}
            />
          )}
          <div className="relative">
            <button
              onClick={() => setKebabOpen(o => !o)}
              className="flex items-center justify-center w-[44px] h-[44px] text-gray-500 hover:text-gray-800 text-lg leading-none"
              aria-label="Azioni categoria"
            >
              ⋮
            </button>
            {kebabOpen && (
              <div className="absolute right-0 top-full mt-1 z-[100] bg-white border border-gray-200 shadow-lg min-w-[160px] py-1">
                {dishes.length > 0 && (
                  <button
                    onClick={() => { onMoveCategory(cat); setKebabOpen(false) }}
                    className="w-full text-left px-4 py-3 text-sm text-gray-700 hover:bg-gray-50"
                  >
                    Sposta in
                  </button>
                )}
                <button
                  onClick={() => { onDuplicateCategory(cat); setKebabOpen(false) }}
                  className="w-full text-left px-4 py-3 text-sm text-gray-700 hover:bg-gray-50"
                >
                  Duplica
                </button>
                <button
                  onClick={() => { onRenameCategory(cat); setKebabOpen(false) }}
                  className="w-full text-left px-4 py-3 text-sm text-gray-700 hover:bg-gray-50"
                >
                  Rinomina
                </button>
                <button
                  onClick={() => { onTextCategory(cat); setKebabOpen(false) }}
                  className="w-full text-left px-4 py-3 text-sm text-gray-700 hover:bg-gray-50"
                >
                  Descrizione
                </button>
                <button
                  onClick={() => { onScheduleCategory(cat); setKebabOpen(false) }}
                  className="w-full text-left px-4 py-3 text-sm text-gray-700 hover:bg-gray-50"
                >
                  Programmazione oraria
                </button>
                <button
                  onClick={() => { onDeleteCategory(cat); setKebabOpen(false) }}
                  className="w-full text-left px-4 py-3 text-sm text-red-500 hover:bg-red-50"
                >
                  Elimina
                </button>
              </div>
            )}
          </div>
        </div>

        <button
          onClick={onToggle}
          className="text-gray-400 text-[10px] px-1 min-h-[44px] min-w-[28px] flex items-center justify-center shrink-0"
          aria-label={expanded ? 'Comprimi' : 'Espandi'}
        >
          {expanded ? '▲' : '▼'}
        </button>
      </div>

      {/* Dish rows — inside a SortableContext (no nested DndContext needed) */}
      {expanded && (
        <div>
          {dishes.length === 0 ? (
            <p className="px-4 py-4 text-xs text-gray-400">
              Categoria vuota. Aggiungi un piatto con il pulsante qui sotto.
            </p>
          ) : (
            <SortableContext items={dishes.map(d => d.id)} strategy={verticalListSortingStrategy}>
              <ul className="divide-y divide-gray-300">
                {dishes.map(dish => (
                  <SortableDish
                    key={dish.id}
                    dish={dish}
                    selected={selectedIds.has(dish.id)}
                    onSelect={onSelectDish}
                    onEdit={onEdit}
                    onDelete={onDelete}
                    onDuplicate={onDuplicateDish}
                    onMove={onMoveDish}
                    onToggle={onToggleDish}
                    onSchedule={onScheduleDish}
                    deletingId={deletingId}
                    ghost={dragId === dish.id ? dragGroup.length : undefined}
                    folded={dragId !== null && dragId !== dish.id && dragGroup.includes(dish.id)}
                  />
                ))}
              </ul>
            </SortableContext>
          )}
          <div className="px-3 py-2 border-t border-gray-100 bg-gray-50/50">
            <button
              onClick={() => onAddDish(cat)}
              className="text-xs text-blue-600 hover:underline font-medium"
            >
              + Aggiungi piatto
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ── Main component ─────────────────────────────────────────────────────────────

export default function DishList({
  restaurantId, menuId, initialDishes, allDishes, allMenus, initialCategoryOrder,
  initialCategorySchedules, initialCategoryTexts, pdfButton, photoFormat,
}: Props) {
  // Descrizioni delle categorie e categoria di cui si scrive la descrizione.
  const [catTexts, setCatTexts] = useState<Record<string, CategoryTextValue>>(initialCategoryTexts ?? {})
  // Lo stesso prodotto in altri menu: si chiede se eliminarlo/spostarlo anche lì.
  const [twinPrompt, setTwinPrompt] = useState<
    | { mode: 'delete'; groups: TwinGroup[]; ids: string[] }
    | { mode: 'move'; groups: TwinGroup[]; category: string }
    | null>(null)
  const twinsOf = async (list: Dish[]): Promise<TwinGroup[]> => {
    try {
      return await findTwinsForDishes(restaurantId, menuId, list.map(d => ({ dishId: d.id, name: d.name, category: d.category ?? null })))
    } catch { return [] }   // il controllo non deve bloccare l'operazione
  }
  const [textCat, setTextCat] = useState<string | null>(null)
  const [dishes,       setDishes]       = useState(initialDishes)
  // Programmazione oraria: bersaglio della modale (piatto o categoria) e
  // mappa locale delle fasce per categoria (specchia menus.category_schedules).
  const [schedTarget,  setSchedTarget]  = useState<{ type: 'dish'; dish: Dish } | { type: 'category'; cat: string } | { type: 'bulk'; ids: string[] } | null>(null)
  const [bulkDuplicating, setBulkDuplicating] = useState(false)
  const [catSchedules, setCatSchedules] = useState<CategorySchedules>(initialCategorySchedules ?? {})
  const [lang,         setLang]         = useState<Lang>('it')
  const [formOpen,     setFormOpen]     = useState(false)
  const [editingDish,  setEditingDish]  = useState<Dish | null>(null)
  const [formCat,      setFormCat]      = useState<string | null>(null)
  const [moveDish,     setMoveDish]     = useState<Dish | null>(null)
  const [moveCatName,  setMoveCatName]  = useState<string | null>(null)
  const [bannerSync,   setBannerSync]   = useState<{ source: SourceDish; twins: DishTwin[] } | null>(null)
  const [deletingId,   setDeletingId]   = useState<string | null>(null)

  const [addingCat,    setAddingCat]    = useState(false)
  const [newCatName,   setNewCatName]   = useState('')

  // Azioni menu su mobile: le 4 azioni (Aggiungi piatto/categoria, Scarica/
  // Importa modulo) diventano 2 bottoni a tendina invece di una riga stretta
  // — sotto sm restava su due righe e appariva asimmetrica. Ogni tendina
  // riusa esattamente gli stessi controlli del desktop (stesso onClick,
  // stesso <ExcelImportExport>), solo impilati verticalmente: zero logica
  // duplicata, la tendina è pura presentazione.
  const [mobileAddOpen,  setMobileAddOpen]  = useState(false)
  const [mobileFileOpen, setMobileFileOpen] = useState(false)
  const mobileAddRef  = useRef<HTMLDivElement>(null)
  const mobileFileRef = useRef<HTMLDivElement>(null)

  // Selettore lingua compatto: sostituisce la riga di 6 bandiere (LangBar)
  // con un bottone in più nella riga azioni — bandiera corrente + freccetta,
  // si apre a tendina. Usato SIA su mobile (accanto ad "Aggiungi"/"Scarica /
  // Importa") SIA in riga su tablet/desktop: stati e ref separati perché,
  // pur mostrandosi uno alla volta via CSS, entrambe le istanze restano
  // sempre montate nel DOM — condividere un solo stato/ref tra le due
  // spezzerebbe la chiusura al click esterno di quella non visibile.
  const [mobileLangOpen, setMobileLangOpen] = useState(false)
  const mobileLangRef = useRef<HTMLDivElement>(null)
  const [desktopLangOpen, setDesktopLangOpen] = useState(false)
  const desktopLangRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!mobileAddOpen && !mobileFileOpen && !mobileLangOpen && !desktopLangOpen) return
    function onOut(e: MouseEvent) {
      const t = e.target as Node
      if (mobileAddOpen   && mobileAddRef.current   && !mobileAddRef.current.contains(t))   setMobileAddOpen(false)
      if (mobileFileOpen  && mobileFileRef.current  && !mobileFileRef.current.contains(t))  setMobileFileOpen(false)
      if (mobileLangOpen  && mobileLangRef.current  && !mobileLangRef.current.contains(t))  setMobileLangOpen(false)
      if (desktopLangOpen && desktopLangRef.current && !desktopLangRef.current.contains(t)) setDesktopLangOpen(false)
    }
    document.addEventListener('mousedown', onOut)
    return () => document.removeEventListener('mousedown', onOut)
  }, [mobileAddOpen, mobileFileOpen, mobileLangOpen, desktopLangOpen])

  // Multi-select state
  const [selectedIds,       setSelectedIds]       = useState<Set<string>>(new Set())
  const [bulkPrice,         setBulkPrice]         = useState('')
  const [bulkSaving,        setBulkSaving]        = useState(false)
  const [bulkDeleting,      setBulkDeleting]      = useState(false)
  const [bulkMoveMenuId,    setBulkMoveMenuId]    = useState('')
  const [bulkMoving,        setBulkMoving]        = useState(false)
  const [bulkMoveCatOpen,   setBulkMoveCatOpen]   = useState(false)
  const [bulkMoveCats,      setBulkMoveCats]      = useState<string[]>([])
  const [bulkMoveCat,       setBulkMoveCat]       = useState('')
  const [bulkMoveCatLoading,setBulkMoveCatLoading]= useState(false)

  // Active drag id for DragOverlay preview
  const [activeDragId, setActiveDragId] = useState<string | null>(null)

  const categoriesRef = useStaggerEntrance<HTMLDivElement>({ duration: 450, staggerMs: 70, translateY: 8 })

  function handleSelectDish(dish: Dish, checked: boolean) {
    setSelectedIds(prev => {
      const next = new Set(prev)
      checked ? next.add(dish.id) : next.delete(dish.id)
      return next
    })
  }

  async function handleBulkPrice() {
    const parsed = parseFloat(bulkPrice.replace(',', '.'))
    if (bulkPrice.trim() === '' || isNaN(parsed) || parsed < 0) {
      alert('Inserisci un prezzo valido.'); return
    }
    const ids = Array.from(selectedIds)
    setBulkSaving(true)
    try {
      await bulkUpdateDishPrices(restaurantId, menuId, ids, parsed)
      setDishes(prev => prev.map(d => selectedIds.has(d.id) ? { ...d, price: parsed } : d))
      setSelectedIds(new Set())
      setBulkPrice('')
    } catch { alert('Errore durante il cambio prezzo.') }
    finally { setBulkSaving(false) }
  }

  async function handleBulkDuplicate() {
    if (!selectedIds.size || bulkDuplicating) return
    setBulkDuplicating(true)
    try {
      const created = await bulkDuplicateDishes(restaurantId, menuId, Array.from(selectedIds))
      setDishes(prev => [...prev, ...(created as unknown as Dish[])])
      setSelectedIds(new Set())
    } catch (e: any) {
      alert(e?.message ?? 'Errore nella duplicazione.')
    } finally {
      setBulkDuplicating(false)
    }
  }

  /** Elimina i piatti di questo menu (finiscono nel Cestino). */
  async function removeDishes(ids: string[]) {
    if (ids.length === 1) await deleteDish(restaurantId, menuId, ids[0])
    else await bulkDeleteDishes(restaurantId, menuId, ids)
    const gone = new Set(ids)
    const next = dishes.filter(d => !gone.has(d.id))
    setDishes(next)
    syncCategories(next)
    setSelectedIds(prev => (Array.from(prev).some(id => gone.has(id)) ? new Set(Array.from(prev).filter(id => !gone.has(id))) : prev))
  }

  async function handleBulkDelete() {
    const ids = Array.from(selectedIds)
    setBulkDeleting(true)
    try {
      const groups = await twinsOf(dishes.filter(d => selectedIds.has(d.id)))
      if (groups.length) { setTwinPrompt({ mode: 'delete', groups, ids }); return }
      if (!confirm(`Eliminare ${ids.length} ${ids.length === 1 ? 'piatto' : 'piatti'}? ${ids.length === 1 ? 'Resterà' : 'Resteranno'} nel Cestino per 90 giorni.`)) return
      await removeDishes(ids)
    } catch { alert("Errore durante l'eliminazione.") }
    finally { setBulkDeleting(false) }
  }

  async function openBulkMoveCatModal() {
    if (!bulkMoveMenuId) return
    setBulkMoveCatLoading(true)
    try {
      const cats = await getMenuCategoriesForMove(restaurantId, bulkMoveMenuId)
      setBulkMoveCats(cats)
      setBulkMoveCat(cats[0] ?? '__none__')
      setBulkMoveCatOpen(true)
    } catch { alert('Errore nel caricamento delle categorie.') }
    finally { setBulkMoveCatLoading(false) }
  }

  async function handleBulkMoveToMenu(cat: string) {
    if (!bulkMoveMenuId) return
    const ids = Array.from(selectedIds)
    setBulkMoving(true)
    try {
      const resolved = cat === '__none__' ? null : cat
      await bulkMoveDishesToMenu(restaurantId, menuId, ids, bulkMoveMenuId, resolved)
      const next = dishes.filter(d => !selectedIds.has(d.id))
      setDishes(next)
      syncCategories(next)
      setSelectedIds(new Set())
      setBulkMoveMenuId('')
      setBulkMoveCatOpen(false)
    } catch { alert('Errore durante lo spostamento nel menu.') }
    finally { setBulkMoving(false) }
  }

  const derivedCategories = Array.from(new Set(dishes.map(d => d.category ?? 'Senza categoria')))
  const [categories, setCategories] = useState<string[]>(() => {
    const saved = (initialCategoryOrder ?? []).slice()
    const extra = derivedCategories.filter(c => !saved.includes(c)).sort()
    return [...saved, ...extra]
  })

  const [expanded, setExpanded] = useState<Set<string>>(new Set())

  const byCategory = Object.fromEntries(
    categories.map(cat => [cat, dishes.filter(d => (d.category ?? 'Senza categoria') === cat)])
  )

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 8 } }),
  )

  function syncCategories(newDishes: Dish[]) {
    const newCats = Array.from(new Set(newDishes.map(d => d.category ?? 'Senza categoria')))
    setCategories(prev => {
      const added = newCats.filter(c => !prev.includes(c))
      return added.length ? [...prev, ...added.sort()] : prev
    })
  }

  // ── Unified DnD handler: categories + same-category dish reorder + cross-category move ──

  // Trascinamento di piatti: il piatto (o i piatti selezionati) in mano e
  // com'era la lista prima (per annullare). Passando su un'altra categoria il piatto ci
  // entra subito: la categoria gli fa spazio, con l'animazione.
  const [dragState, setDragState] = useState<{ id: string; group: string[]; origin: Dish[] } | null>(null)
  const [overCat, setOverCat] = useState<string | null>(null)
  const catOf = (d: Dish) => d.category ?? 'Senza categoria'
  const catSet = useRef(new Set<string>())
  catSet.current = new Set(categories)

  // Sotto il dito: prima una riga di piatto, poi una categoria (intestazione,
  // categoria chiusa o vuota); per le categorie trascinate, solo categorie.
  const collision: CollisionDetection = useCallback(args => {
    const cats = catSet.current
    if (cats.has(String(args.active.id))) {
      return closestCorners({ ...args, droppableContainers: args.droppableContainers.filter(c => cats.has(String(c.id))) })
    }
    const hits = pointerWithin(args)
    const dishHits = hits.filter(h => !cats.has(String(h.id)))
    if (dishHits.length) return dishHits
    if (hits.length) return hits
    return closestCorners({ ...args, droppableContainers: args.droppableContainers.filter(c => !cats.has(String(c.id))) })
  }, [])

  const dropAnimation: DropAnimation = {
    duration: 240,
    easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)',
    sideEffects: defaultDropAnimationSideEffects({ styles: { active: { opacity: '0' } } }),
  }

  function handleDragStart(event: DragStartEvent) {
    const id = String(event.active.id)
    setActiveDragId(id)
    if (categories.includes(id)) return
    // Più piatti selezionati: si trascinano tutti insieme, nell'ordine del menu.
    const group = selectedIds.size > 1 && selectedIds.has(id) ? dishes.filter(d => selectedIds.has(d.id)).map(d => d.id) : [id]
    setDragState({ id, group, origin: dishes })
  }

  /** Mette il piatto `id` nella categoria `cat`: prima di `beforeId`, oppure
   *  all'inizio o in fondo alla categoria. */
  const placeIn = (list: Dish[], id: string, cat: string, at: { beforeId?: string; afterId?: string; edge?: 'start' | 'end' }) => {
    const moving = list.find(d => d.id === id)
    if (!moving) return list
    const without = list.filter(d => d.id !== id)
    const moved = { ...moving, category: cat }
    let idx = without.length
    if (at.beforeId) idx = without.findIndex(d => d.id === at.beforeId)
    else if (at.afterId) idx = without.findIndex(d => d.id === at.afterId) + 1
    else {
      const inCat = without.map((d, i) => (catOf(d) === cat ? i : -1)).filter(i => i >= 0)
      if (inCat.length) idx = at.edge === 'start' ? inCat[0] : inCat[inCat.length - 1] + 1
    }
    if (idx < 0) idx = without.length
    return [...without.slice(0, idx), moved, ...without.slice(idx)]
  }

  function handleDragOver(event: DragOverEvent) {
    const { active, over } = event
    const activeId = String(active.id)
    if (!over || categories.includes(activeId)) { setOverCat(null); return }
    const overId = String(over.id)
    if (overId === activeId) return
    const overIsCat = categories.includes(overId)
    setOverCat(overIsCat && !expanded.has(overId) ? overId : null)
    setDishes(prev => {
      const a = prev.find(d => d.id === activeId)
      if (!a) return prev
      const toCat = overIsCat ? overId : (() => { const o = prev.find(d => d.id === overId); return o ? catOf(o) : null })()
      if (!toCat || toCat === catOf(a)) return prev
      // Categoria chiusa: ci finisce lasciando il dito (in fondo).
      if (overIsCat && !expanded.has(overId)) return prev
      const mid = (active.rect.current.translated?.top ?? 0) + (active.rect.current.translated?.height ?? 0) / 2
      if (overIsCat) {
        // Sull'intestazione: in cima; più in basso (sotto i piatti): in fondo.
        return placeIn(prev, activeId, toCat, { edge: mid < over.rect.top + 56 ? 'start' : 'end' })
      }
      const below = mid > over.rect.top + over.rect.height / 2
      return placeIn(prev, activeId, toCat, below ? { afterId: overId } : { beforeId: overId })
    })
  }

  function handleDragCancel() {
    setActiveDragId(null); setOverCat(null)
    if (dragState) setDishes(dragState.origin)
    setDragState(null)
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    setActiveDragId(null)
    setOverCat(null)
    const activeId = String(active.id)

    // ── Category reorder ────────────────────────────────────────────────────
    if (categories.includes(activeId)) {
      if (!over || active.id === over.id) return
      const overId = String(over.id)
      if (!categories.includes(overId)) return
      const oldIdx = categories.indexOf(activeId)
      const newIdx = categories.indexOf(overId)
      const reordered = arrayMove(categories, oldIdx, newIdx)
      const prev = categories
      setCategories(reordered)
      try {
        await reorderCategories(restaurantId, menuId, reordered)
      } catch {
        setCategories(prev)
        alert('Errore nel riordino delle categorie.')
      }
      return
    }

    // ── Piatti ──────────────────────────────────────────────────────────────
    const d = dragState
    setDragState(null)
    if (!d) return
    if (!over) { setDishes(d.origin); return }   // lasciato fuori: com'era
    const overId = String(over.id)
    let list = dishes
    const a = list.find(x => x.id === activeId)
    if (!a) { setDishes(d.origin); return }
    let targetCat = catOf(a)
    if (categories.includes(overId) && overId !== targetCat && !expanded.has(overId)) {
      // Su una categoria chiusa: in fondo a quella categoria.
      targetCat = overId
      list = placeIn(list, activeId, targetCat, { edge: 'end' })
    } else if (!categories.includes(overId) && overId !== activeId) {
      const o = list.find(x => x.id === overId)
      if (o && catOf(o) === targetCat) list = arrayMove(list, list.indexOf(a), list.indexOf(o))
    }
    // Gli altri piatti selezionati arrivano subito dopo quello in mano.
    if (d.group.length > 1) {
      const others = d.group.filter(g => g !== activeId)
      const rest = list.filter(x => !others.includes(x.id))
      const ai = rest.findIndex(x => x.id === activeId)
      const moved = others.map(g => list.find(x => x.id === g)).filter((x): x is Dish => !!x).map(x => ({ ...x, category: targetCat }))
      list = [...rest.slice(0, ai + 1), ...moved, ...rest.slice(ai + 1)]
    }
    const flat = categories.flatMap(c => list.filter(x => catOf(x) === c))
    setDishes(flat)
    if (d.group.length > 1) setSelectedIds(new Set())

    const was = new Map(d.origin.map(x => [x.id, catOf(x)]))
    const changed = d.group.filter(g => was.get(g) !== targetCat)
    const originFlat = categories.flatMap(c => d.origin.filter(x => catOf(x) === c)).map(x => x.id).join()
    if (!changed.length && originFlat === flat.map(x => x.id).join()) return
    try {
      if (changed.length) await moveDishesToCategory(restaurantId, menuId, changed, targetCat, flat.map(x => x.id))
      else await reorderDishes(restaurantId, menuId, flat.map(x => x.id))
    } catch {
      setDishes(d.origin)
      alert(changed.length ? 'Errore nello spostamento del piatto.' : 'Errore nel riordino dei piatti.')
      return
    }
    if (changed.length) {
      setExpanded(e => new Set(e).add(targetCat))
      // Lo stesso prodotto (stessa categoria di partenza) negli altri menu.
      const groups = await twinsOf(d.origin.filter(x => changed.includes(x.id)))
      if (groups.length) setTwinPrompt({ mode: 'move', groups, category: targetCat })
    }
  }

  // ── Accordion ──────────────────────────────────────────────────────────────

  const toggleCategory = useCallback((cat: string) => {
    setExpanded(prev => {
      const next = new Set(prev)
      next.has(cat) ? next.delete(cat) : next.add(cat)
      return next
    })
  }, [])

  // ── Category CRUD ───────────────────────────────────────────────────────────

  async function handleAddCategory() {
    const n = newCatName.trim()
    if (!n || categories.includes(n)) { setAddingCat(false); setNewCatName(''); return }
    const prev = categories
    const newCats = [...categories, n]
    setCategories(newCats)
    setExpanded(prevExp => new Set(prevExp).add(n))
    setAddingCat(false)
    setNewCatName('')
    try {
      await reorderCategories(restaurantId, menuId, newCats)
    } catch {
      setCategories(prev)
      alert("Errore nell'aggiunta della categoria.")
    }
  }

  async function handleDuplicateCategory(cat: string) {
    try {
      const { category: newCat, dishes: created } = await duplicateCategory(restaurantId, menuId, cat)
      const next = [...dishes, ...(created as Dish[])]
      setDishes(next)
      const newCats = categories.includes(newCat)
        ? categories
        : (() => {
            const idx = categories.indexOf(cat)
            const copy = [...categories]
            copy.splice(idx + 1, 0, newCat)
            return copy
          })()
      setCategories(newCats)
      await reorderCategories(restaurantId, menuId, newCats)
    } catch {
      alert('Errore durante la duplicazione della categoria.')
    }
  }

  async function handleDeleteCategory(cat: string) {
    const count = byCategory[cat]?.length ?? 0
    const msg = count > 0
      ? `Eliminare la categoria "${cat}" e i ${count} piatti che contiene? I piatti resteranno nel Cestino per 90 giorni.`
      : `Eliminare la categoria vuota "${cat}"?`
    if (!confirm(msg)) return
    const newCats = categories.filter(c => c !== cat)
    setCategories(newCats)
    if (count > 0) setDishes(prev => prev.filter(d => (d.category ?? 'Senza categoria') !== cat))
    try {
      if (count > 0) await deleteCategory(restaurantId, menuId, cat)
      else await reorderCategories(restaurantId, menuId, newCats)
    } catch { alert("Errore durante l'eliminazione della categoria.") }
  }

  async function handleRenameCategory(cat: string) {
    const input = prompt(`Nuovo nome per la categoria "${cat}":`, cat === 'Senza categoria' ? '' : cat)
    if (input === null) return
    const newName = input.trim()
    if (!newName || newName === cat) return
    if (categories.includes(newName)) { alert(`Esiste già una categoria "${newName}".`); return }
    setCategories(prev => prev.map(c => (c === cat ? newName : c)))
    setDishes(prev => prev.map(d =>
      (d.category ?? 'Senza categoria') === cat ? { ...d, category: newName } : d
    ))
    setExpanded(prev => {
      if (!prev.has(cat)) return prev
      const next = new Set(prev); next.delete(cat); next.add(newName); return next
    })
    setCatTexts(prev => {
      if (!(cat in prev)) return prev
      const next = { ...prev, [newName]: prev[cat] }; delete next[cat]; return next
    })
    try {
      await renameCategory(restaurantId, menuId, cat, newName)
    } catch { alert('Errore durante la rinomina della categoria.') }
  }

  // ── Dish CRUD ───────────────────────────────────────────────────────────────

  async function handleDelete(dish: Dish) {
    setDeletingId(dish.id)
    try {
      const groups = await twinsOf([dish])
      if (groups.length) { setTwinPrompt({ mode: 'delete', groups, ids: [dish.id] }); return }
      if (!confirm(`Eliminare "${dish.name}"? Resterà nel Cestino per 90 giorni.`)) return
      await removeDishes([dish.id])
    } catch { alert("Errore durante l'eliminazione.") }
    finally { setDeletingId(null) }
  }

  async function handleDuplicateDish(dish: Dish) {
    try {
      const copy = await duplicateDish(restaurantId, menuId, dish.id)
      const next = [...dishes, copy as Dish]
      setDishes(next)
      syncCategories(next)
    } catch { alert('Errore durante la duplicazione.') }
  }

  function handleMoved(dishId: string) {
    const next = dishes.filter(d => d.id !== dishId)
    setDishes(next)
    setMoveDish(null)
  }

  async function handleToggleDish(dish: Dish) {
    const next = !dish.is_active
    setDishes(prev => prev.map(d => d.id === dish.id ? { ...d, is_active: next } : d))
    try {
      await toggleDishActive(restaurantId, menuId, dish.id, next)
    } catch {
      setDishes(prev => prev.map(d => d.id === dish.id ? { ...d, is_active: dish.is_active } : d))
      alert('Errore nel cambio stato piatto.')
    }
  }

  async function handleToggleCategory(cat: string, active: boolean) {
    const prevState = new Map(dishes.map(d => [d.id, d.is_active]))
    setDishes(prev => prev.map(d =>
      (d.category ?? 'Senza categoria') === cat ? { ...d, is_active: active } : d
    ))
    try {
      await toggleCategoryActive(restaurantId, menuId, cat, active)
    } catch {
      setDishes(prev => prev.map(d => ({ ...d, is_active: prevState.get(d.id) ?? d.is_active })))
      alert('Errore nel cambio stato categoria.')
    }
  }

  function handleMovedCategory(cat: string) {
    const next = dishes.filter(d => (d.category ?? 'Senza categoria') !== cat)
    setDishes(next)
    setCategories(prev => prev.filter(c => c !== cat))
    setMoveCatName(null)
  }

  function handleAddDish(cat: string) {
    setEditingDish(null)
    setFormCat(cat)
    setFormOpen(true)
  }

  async function handleSaved(saved: any, isNew: boolean, dirtyFields: Set<string>) {
    const next = isNew
      ? [...dishes, saved]
      : dishes.map(d => d.id === saved.id ? saved : d)
    setDishes(next)
    syncCategories(next)
    setFormOpen(false)
    setEditingDish(null)
    setFormCat(null)

    const syncFields = ['name', 'description', 'price', 'category', 'image_url', 'allergens', 'pairing_dish_id']
    const hasSyncDirty = !isNew && syncFields.some(f => dirtyFields.has(f))

    if (hasSyncDirty) {
      try {
        const { source, twins } = await findDishTwins(restaurantId, menuId, saved.id)
        if (source && twins.length && anyFieldDiffers(source, twins)) {
          setBannerSync({ source, twins })
        }
      } catch { /* non bloccare il salvataggio per un errore di lookup */ }
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────

  if (lang !== 'it') {
    return (
      <div>
        <LangBar lang={lang} onChange={setLang} />
        <TranslationPanel restaurantId={restaurantId} menuId={menuId} lang={lang} />
      </div>
    )
  }

  // Form inline "nome categoria": stessa identica UI serve sia nella riga
  // azioni desktop (sostituisce il bottone "+ Aggiungi categoria") sia nel
  // menu a tendina mobile (sostituisce l'intera riga dei 2 bottoni). Una
  // funzione, non un componente — se fosse un componente definito qui la sua
  // identity cambierebbe a ogni render e l'input perderebbe il focus a ogni
  // carattere digitato.
  const categoryForm = (className: string) => (
    <form
      onSubmit={e => { e.preventDefault(); handleAddCategory() }}
      className={className}
    >
      <input
        autoFocus
        value={newCatName}
        onChange={e => setNewCatName(e.target.value)}
        onBlur={() => { if (!newCatName.trim()) { setAddingCat(false) } }}
        placeholder="Nome categoria"
        className="flex-1 min-w-0 px-3 py-2 border border-blue-400 text-base focus:outline-none"
      />
      <button type="submit"
        className="text-sm text-blue-600 font-medium hover:underline px-1.5 min-h-[44px]">
        OK
      </button>
      <button type="button" onClick={() => { setAddingCat(false); setNewCatName('') }}
        className="text-sm text-gray-400 hover:underline px-1.5 min-h-[44px]">
        ✕
      </button>
    </form>
  )

  // Selettore lingua compatto (bandiera + ▼): stessa funzione usata sia nel
  // blocco mobile sia in quello desktop (vedi commento sopra
  // mobileLangOpen/desktopLangOpen) — solo stato/ref/onClose cambiano tra le
  // due chiamate, il markup e la lista lingue sono identici.
  const langMenu = (
    open: boolean,
    setOpen: (v: boolean) => void,
    ref: React.RefObject<HTMLDivElement>,
    onOpen: () => void,
  ) => (
    <div ref={ref} className="relative shrink-0">
      <button
        type="button"
        onClick={() => { onOpen(); setOpen(!open) }}
        aria-label={`Lingua: ${LANG_LABELS[lang]}`}
        className="group h-full flex items-center gap-1.5 border border-gray-300 px-2.5 py-2 hover:bg-blue-600 hover:border-blue-600 active:bg-blue-700 active:border-blue-700 transition-colors"
      >
        <FlagIcon lang={lang} className="w-5 h-3.5" />
        <span className="text-gray-400 group-hover:text-white group-active:text-white text-[10px] leading-none transition-colors">▼</span>
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-0.5 z-50 bg-white border border-gray-200 shadow-lg min-w-[160px]">
          {ALL_LANGS.map((l, i) => (
            <div key={l}>
              {i > 0 && <div className="h-px bg-gray-100" />}
              <button
                type="button"
                onClick={() => { setOpen(false); setLang(l) }}
                className={`w-full flex items-center gap-2 text-left px-4 py-2.5 text-sm transition-colors ${
                  l === lang ? 'text-blue-700 font-medium bg-blue-50' : 'text-gray-700 hover:bg-gray-50'
                }`}
              >
                <FlagIcon lang={l} className="w-5 h-3.5 shrink-0" />
                {LANG_LABELS[l]}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )


  return (
    <div>
      {/* Le 5 azioni + lingua — tablet/desktop (sm e oltre): riga unica,
          senza limite di larghezza — riempie esattamente lo stesso spazio
          delle card categoria sotto (nessuna delle due ha un max-width
          proprio), quindi bordo sinistro e destro combaciano
          automaticamente, come richiesto. Stile uniforme su TUTTI i
          bottoni (bordo grigio, nessuno blu): il mix blu/bianco di prima
          sembrava disordinato senza un vero motivo (non c'era un'azione
          più "primaria" delle altre). "Scarica PDF" era in una posizione
          separata accanto al breadcrumb (ora solo su mobile, vedi
          page.tsx) — qui annegato nella riga come gli altri. La barra
          delle 6 bandiere è sostituita dallo stesso selettore compatto
          usato su mobile (langMenu), non più una riga a parte. */}
      <div className="hidden sm:flex mb-5 flex-wrap gap-2">
        <button
          onClick={() => { setEditingDish(null); setFormOpen(true) }}
          className="flex-1 min-w-[140px] border border-gray-300 text-gray-700 text-sm font-medium px-4 py-2 hover:bg-blue-600 hover:text-white hover:border-blue-600 active:bg-blue-700 active:border-blue-700 transition-colors"
        >
          + Aggiungi piatto
        </button>

        {addingCat ? categoryForm('flex-1 min-w-[140px] flex items-center gap-1') : (
          <button
            onClick={() => setAddingCat(true)}
            className="flex-1 min-w-[140px] border border-gray-300 text-gray-700 text-sm font-medium px-4 py-2 hover:bg-blue-600 hover:text-white hover:border-blue-600 active:bg-blue-700 active:border-blue-700 transition-colors"
          >
            + Aggiungi categoria
          </button>
        )}

        <ExcelImportExport
          restaurantId={restaurantId}
          menuId={menuId}
          dishes={dishes}
          onImported={created => {
            const next = [...dishes, ...(created as Dish[])]
            setDishes(next)
            syncCategories(next)
          }}
        />

        {pdfButton}

        {langMenu(desktopLangOpen, setDesktopLangOpen, desktopLangRef, () => {})}
      </div>

      {/* Le 4 azioni + lingua — mobile (sotto sm): 3 elementi a tendina
          invece della riga stretta a 2 più la barra bandiere separata.
          "Aggiungi" apre Aggiungi piatto/categoria; "Scarica/Importa" apre
          le stesse identiche azioni del desktop, impilate (vedi
          ExcelImportExport, prop `stacked`) — zero logica duplicata, cambia
          solo la presentazione. Il terzo bottone (bandiera + ▼, larghezza
          fissa) sostituisce la barra a 6 bandiere: stessa lingua attiva,
          stesso onChange, solo compattata a tendina per stare in riga con
          gli altri due, accorciati apposta per farle spazio.
          Il contenitore, come i due sopra, non ha margini propri: riempie
          esattamente la larghezza del genitore, la stessa delle card
          categoria sotto (nessuna delle due ha un max-width proprio) —
          bordo sinistro e destro combaciano automaticamente. */}
      <div className="sm:hidden mb-5">
        {addingCat ? categoryForm('flex items-center gap-1') : (
          <div className="flex gap-2">
            <div ref={mobileAddRef} className="relative flex-1">
              <button
                type="button"
                onClick={() => { setMobileFileOpen(false); setMobileLangOpen(false); setMobileAddOpen(o => !o) }}
                className="w-full bg-blue-600 text-white text-sm font-medium px-3 py-2 hover:bg-blue-700 active:bg-blue-700 transition-colors"
              >
                Aggiungi
              </button>
              {mobileAddOpen && (
                <div className="absolute left-0 right-0 top-full mt-0.5 z-50 bg-white border border-gray-200 shadow-lg">
                  <button
                    type="button"
                    onClick={() => { setMobileAddOpen(false); setEditingDish(null); setFormOpen(true) }}
                    className="w-full text-left px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                  >
                    Aggiungi piatto
                  </button>
                  <div className="h-px bg-gray-100" />
                  <button
                    type="button"
                    onClick={() => { setMobileAddOpen(false); setAddingCat(true) }}
                    className="w-full text-left px-4 py-2.5 text-sm text-gray-700 hover:bg-gray-50 transition-colors"
                  >
                    Aggiungi categoria
                  </button>
                </div>
              )}
            </div>

            <div ref={mobileFileRef} className="relative flex-1">
              <button
                type="button"
                onClick={() => { setMobileAddOpen(false); setMobileLangOpen(false); setMobileFileOpen(o => !o) }}
                className="w-full border border-gray-300 text-gray-700 text-sm font-medium px-3 py-2 hover:bg-blue-600 hover:text-white hover:border-blue-600 active:bg-blue-700 active:border-blue-700 transition-colors"
              >
                Scarica/Importa
              </button>
              {mobileFileOpen && (
                // Niente p-2/gap: stesso identico contenitore "nudo" della
                // tendina "Aggiungi" sopra — il divisore tra "Scarica
                // modulo" e "Importa modulo" lo rende già ExcelImportExport
                // quando stacked. Un padding/gap qui sommato a quel
                // divisore era lo spazio in più che rendeva le righe
                // visibilmente più alte di "Aggiungi piatto".
                <div className="absolute left-0 right-0 top-full mt-0.5 z-50 bg-white border border-gray-200 shadow-lg">
                  <ExcelImportExport
                    stacked
                    restaurantId={restaurantId}
                    menuId={menuId}
                    dishes={dishes}
                    onImported={created => {
                      const next = [...dishes, ...(created as Dish[])]
                      setDishes(next)
                      syncCategories(next)
                    }}
                  />
                </div>
              )}
            </div>

            {langMenu(mobileLangOpen, setMobileLangOpen, mobileLangRef, () => {
              setMobileAddOpen(false); setMobileFileOpen(false)
            })}
          </div>
        )}
      </div>

      {(formOpen || editingDish) && (
        <DishForm
          key={editingDish?.id ?? `new-${formCat ?? ''}`}
          restaurantId={restaurantId}
          menuId={menuId}
          dish={editingDish}
          allDishes={allDishes}
          allMenus={allMenus}
          defaultCategory={formCat ?? undefined}
          photoFormat={photoFormat}
          onSaved={handleSaved}
          onClose={() => { setFormOpen(false); setEditingDish(null); setFormCat(null) }}
        />
      )}

      {twinPrompt && (
        <TwinPromptModal
          mode={twinPrompt.mode}
          groups={twinPrompt.groups}
          category={twinPrompt.mode === 'move' ? twinPrompt.category : undefined}
          total={twinPrompt.mode === 'delete' ? twinPrompt.ids.length : undefined}
          onCancel={() => setTwinPrompt(null)}
          onConfirm={async twinIds => {
            if (twinPrompt.mode === 'delete') {
              await removeDishes(twinPrompt.ids)
              await deleteTwinDishes(restaurantId, twinIds)
            } else {
              await moveTwinDishes(restaurantId, twinIds, twinPrompt.category)
            }
            setTwinPrompt(null)
          }}
        />
      )}

      {textCat && (
        <CategoryTextModal
          category={textCat}
          initial={catTexts[textCat] ?? null}
          styleHref={`/admin/restaurants/${restaurantId}/stile`}
          onClose={() => setTextCat(null)}
          onSave={async v => {
            await updateCategoryText(restaurantId, menuId, textCat, v)
            setCatTexts(prev => {
              const next = { ...prev }
              if (v) next[textCat] = v; else delete next[textCat]
              return next
            })
          }}
        />
      )}

      {schedTarget && (
        <ScheduleModal
          subject={
            schedTarget.type === 'dish' ? schedTarget.dish.name
            : schedTarget.type === 'category' ? schedTarget.cat
            : `${schedTarget.ids.length} piatti selezionati`
          }
          initial={
            schedTarget.type === 'dish'
              ? { enabled: schedTarget.dish.schedule_enabled, from: schedTarget.dish.schedule_from, until: schedTarget.dish.schedule_until, days: schedTarget.dish.schedule_days }
              : schedTarget.type === 'category'
                ? (catSchedules[schedTarget.cat] ?? {})
                : {}
          }
          onSave={async v => {
            const fields = { schedule_enabled: v.enabled, schedule_from: v.from, schedule_until: v.until, schedule_days: v.days }
            if (schedTarget.type === 'dish') {
              await updateDishSchedule(restaurantId, menuId, schedTarget.dish.id, v)
              setDishes(prev => prev.map(d => d.id === schedTarget.dish.id ? { ...d, ...fields } : d))
            } else if (schedTarget.type === 'category') {
              await updateCategorySchedule(restaurantId, menuId, schedTarget.cat, v)
              setCatSchedules(prev => {
                const next = { ...prev }
                if (v.enabled) next[schedTarget.cat] = { enabled: true, from: v.from, until: v.until, days: v.days }
                else delete next[schedTarget.cat]
                return next
              })
            } else {
              const ids = new Set(schedTarget.ids)
              await bulkUpdateDishSchedules(restaurantId, menuId, schedTarget.ids, v)
              setDishes(prev => prev.map(d => ids.has(d.id) ? { ...d, ...fields } : d))
              setSelectedIds(new Set())
            }
          }}
          onClose={() => setSchedTarget(null)}
        />
      )}

      {moveDish && (
        <MoveDishModal
          restaurantId={restaurantId}
          fromMenuId={menuId}
          dishId={moveDish.id}
          dishName={moveDish.name}
          dishCategory={moveDish.category ?? null}
          menus={allMenus}
          onMoved={handleMoved}
          onClose={() => setMoveDish(null)}
        />
      )}

      {moveCatName && (
        <MoveCategoryModal
          restaurantId={restaurantId}
          fromMenuId={menuId}
          category={moveCatName}
          dishCount={(byCategory[moveCatName] ?? []).length}
          menus={allMenus}
          onMoved={handleMovedCategory}
          onClose={() => setMoveCatName(null)}
        />
      )}

      {bannerSync && (
        <DishSyncBannerModal
          restaurantId={restaurantId}
          source={bannerSync.source}
          twins={bannerSync.twins}
          onClose={() => setBannerSync(null)}
        />
      )}

      {dishes.length === 0 && categories.length === 0 ? (
        <div className="bg-white border border-gray-200 p-10 text-center">
          <p className="text-sm text-gray-500">Nessun piatto. Clicca &ldquo;Aggiungi piatto&rdquo; per iniziare.</p>
        </div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={collision}
          measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
          onDragStart={handleDragStart}
          onDragOver={handleDragOver}
          onDragEnd={handleDragEnd}
          onDragCancel={handleDragCancel}
        >
          <SortableContext items={categories} strategy={verticalListSortingStrategy}>
            <div ref={categoriesRef} className="space-y-4">
              {categories.map(cat => (
                <SortableCategory
                  key={cat}
                  cat={cat}
                  dishes={byCategory[cat] ?? []}
                  expanded={expanded.has(cat)}
                  onToggle={() => toggleCategory(cat)}
                  onEdit={dish => { setEditingDish(dish); setFormCat(null); setFormOpen(false) }}
                  onDelete={handleDelete}
                  onDuplicateDish={handleDuplicateDish}
                  onMoveDish={setMoveDish}
                  onToggleDish={handleToggleDish}
                  onDuplicateCategory={handleDuplicateCategory}
                  onDeleteCategory={handleDeleteCategory}
                  onRenameCategory={handleRenameCategory}
                  onAddDish={handleAddDish}
                  onMoveCategory={setMoveCatName}
                  onToggleCategory={handleToggleCategory}
                  onScheduleCategory={c => setSchedTarget({ type: 'category', cat: c })}
                  onScheduleDish={d => setSchedTarget({ type: 'dish', dish: d })}
                  onTextCategory={setTextCat}
                  catTextLabel={catTexts[cat]?.body ? (catTexts[cat].mode === 'page' ? 'Pagina intera' : 'Descrizione') : null}
                  catScheduleLabel={windowLabel(catSchedules[cat]?.enabled, catSchedules[cat]?.from, catSchedules[cat]?.until, catSchedules[cat]?.days)}
                  deletingId={deletingId}
                  selectedIds={selectedIds}
                  onSelectDish={handleSelectDish}
                  dragId={dragState?.id ?? null}
                  dragGroup={dragState?.group ?? []}
                  dropTarget={overCat === cat}
                />
              ))}
            </div>
          </SortableContext>

          {/* Il piatto in mano: la sua riga (più piatti: una pila col numero). */}
          <DragOverlay dropAnimation={dropAnimation}>
            {dragState && (() => {
              const dish = dishes.find(d => d.id === dragState.id) ?? dragState.origin.find(d => d.id === dragState.id)
              return dish ? <DishDragCard dish={dish} count={dragState.group.length} /> : null
            })()}
          </DragOverlay>
        </DndContext>
      )}

      {/* Floating multi-select action bar (nascosta mentre si trascina) */}
      {selectedIds.size > 0 && !dragState && (
        <div className="fixed bottom-28 left-1/2 -translate-x-1/2 z-[200] bg-gray-900 text-white shadow-2xl rounded-lg px-4 py-3 flex items-center gap-3 flex-wrap max-w-[calc(100vw-2rem)]">
          <span className="text-sm font-medium whitespace-nowrap">
            {selectedIds.size} {selectedIds.size === 1 ? 'piatto selezionato' : 'piatti selezionati'}
          </span>

          {/* Bulk price change */}
          <form
            onSubmit={e => { e.preventDefault(); handleBulkPrice() }}
            className="flex items-center gap-2"
          >
            <span className="text-sm text-gray-300">€</span>
            <input
              type="text"
              inputMode="decimal"
              value={bulkPrice}
              onChange={e => setBulkPrice(e.target.value)}
              placeholder="Nuovo prezzo"
              className="w-28 px-2 py-1.5 text-sm text-gray-900 rounded border-0 focus:outline-none"
            />
            <button type="submit" disabled={bulkSaving}
              className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-sm font-medium px-3 py-1.5 rounded transition-colors whitespace-nowrap min-w-[110px] flex items-center justify-center">
              {bulkSaving ? <Spinner color="#fff" size={4} /> : 'Applica prezzo'}
            </button>
          </form>

          {/* Bulk duplicate */}
          <button
            type="button"
            onClick={handleBulkDuplicate}
            disabled={bulkDuplicating}
            className="bg-gray-600 hover:bg-gray-700 disabled:opacity-50 text-sm font-medium px-3 py-1.5 rounded transition-colors whitespace-nowrap flex items-center gap-1"
          >
            {bulkDuplicating ? <Spinner color="#fff" size={4} /> : 'Duplica'}
          </button>

          {/* Bulk schedule */}
          <button
            type="button"
            onClick={() => setSchedTarget({ type: 'bulk', ids: Array.from(selectedIds) })}
            className="bg-gray-600 hover:bg-gray-700 text-sm font-medium px-3 py-1.5 rounded transition-colors whitespace-nowrap"
          >
            Programma orario
          </button>

          {/* Bulk delete */}
          <button
            type="button"
            onClick={handleBulkDelete}
            disabled={bulkDeleting}
            className="bg-red-600 hover:bg-red-700 disabled:opacity-50 text-sm font-medium px-3 py-1.5 rounded transition-colors whitespace-nowrap flex items-center gap-1"
          >
            {bulkDeleting ? <Spinner color="#fff" size={4} /> : 'Elimina'}
          </button>

          {/* Bulk move to another menu */}
          {allMenus.filter(m => m.id !== menuId).length > 0 && (
            <div className="flex items-center gap-1.5">
              <select
                value={bulkMoveMenuId}
                onChange={e => setBulkMoveMenuId(e.target.value)}
                className="text-sm text-gray-900 bg-white rounded px-2 py-1.5 border-0 focus:outline-none"
              >
                <option value="">Sposta in menu…</option>
                {allMenus.filter(m => m.id !== menuId).map(m => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
              {bulkMoveMenuId && (
                <button
                  type="button"
                  onClick={openBulkMoveCatModal}
                  disabled={bulkMoving || bulkMoveCatLoading}
                  className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-sm font-medium px-3 py-1.5 rounded transition-colors whitespace-nowrap flex items-center gap-1"
                >
                  {bulkMoveCatLoading ? <Spinner color="#fff" size={4} /> : 'Sposta'}
                </button>
              )}
            </div>
          )}

          <button
            type="button"
            onClick={() => { setSelectedIds(new Set()); setBulkPrice(''); setBulkMoveMenuId('') }}
            className="text-sm text-gray-400 hover:text-white whitespace-nowrap">
            Annulla
          </button>
        </div>
      )}

      {/* ── Bulk move category modal ─────────────────────────────────────── */}
      {bulkMoveCatOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/40" onClick={() => setBulkMoveCatOpen(false)} />
          <div className="relative bg-white border border-gray-200 shadow-xl w-full max-w-sm z-10 p-6">
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-sm font-semibold text-gray-900">Sposta piatti — scegli categoria</h2>
              <button onClick={() => setBulkMoveCatOpen(false)} className="text-gray-400 hover:text-gray-700 text-xl leading-none">&times;</button>
            </div>
            <p className="text-xs text-gray-500 mb-4">
              In quale categoria inserire i {selectedIds.size} piatti selezionati?
            </p>
            <div className="space-y-2 mb-5 max-h-60 overflow-y-auto">
              {bulkMoveCats.map(cat => (
                <label key={cat} className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="radio" name="bulk-target-cat" value={cat}
                    checked={bulkMoveCat === cat} onChange={() => setBulkMoveCat(cat)}
                    className="accent-blue-600" />
                  {cat}
                </label>
              ))}
              <label className={`flex items-center gap-2 text-sm cursor-pointer ${bulkMoveCats.length > 0 ? 'border-t border-gray-100 pt-2 mt-1' : ''}`}>
                <input type="radio" name="bulk-target-cat" value="__none__"
                  checked={bulkMoveCat === '__none__'} onChange={() => setBulkMoveCat('__none__')}
                  className="accent-blue-600" />
                <span className="text-gray-500">Senza categoria</span>
              </label>
            </div>
            <div className="flex gap-2">
              <button onClick={() => handleBulkMoveToMenu(bulkMoveCat)} disabled={bulkMoving || !bulkMoveCat}
                className="flex-1 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-50 transition-colors flex items-center justify-center">
                {bulkMoving ? <Spinner color="#fff" /> : 'Sposta'}
              </button>
              <button onClick={() => setBulkMoveCatOpen(false)} className="flex-1 py-2 text-sm text-gray-600 border border-gray-300 hover:bg-gray-50 transition-colors">
                Annulla
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
