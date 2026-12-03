import {
  DEFAULT_STYLE, categoryAnimates, cssFont, fontStack, formatPrice, fxAnimates, mix, resolveColor, styleFaces,
  type MenuStyle, type Ornament, type TextStyle, type TitleAnimation, type TitleFx,
} from '@/lib/menuStyle'
import { paintPaper } from './paper'
import { categoryTextRuns } from '@/lib/categoryText'

// ─────────────────────────────────────────────────────────────────────────────
// Impaginazione del menu (prototipo "pageCurl").
//
// Le pagine NON sono un PDF: vengono composte qui, per la misura esatta dello
// schermo, e disegnate su un canvas 2D che poi diventa la texture della pagina
// 3D (curl.ts). Tutto in pixel CSS; il canvas finale è moltiplicato per il dpr.
//
// Struttura: misura → blocchi (testata, categoria, piatto) → pagine → disegno.
// Regole di impaginazione:
//  • un piatto non si spezza tra due pagine (salvo che da solo superi la pagina:
//    allora si spezza tra le righe della descrizione);
//  • un titolo di categoria non resta mai da solo in fondo alla pagina;
//  • una categoria che continua nella pagina dopo ripete il titolo con "segue".
// ─────────────────────────────────────────────────────────────────────────────

export interface Dish {
  id:          string
  name:        string
  description: string | null
  price:       number | null
  /** id ufficiale (1–14), numero mostrato (personalizzabile per account) e nome per esteso. */
  allergens:   { id: number; n: number; name: string }[]
  /** Foto originale (intera); la parte da mostrare la decide `frame`. */
  image:       string | null
  /** Inquadratura scelta per il nuovo menu, e centro del vecchio ritaglio
   *  16:9 come ripiego (vedi lib/photoFrame). */
  frame?:      import('@/lib/photoFrame').PhotoFrame | null
  focus?:      import('@/lib/photoFrame').Rect | null
  category:    string
  /** Abbinamento consigliato (anche da un altro menu del ristorante). */
  pairing:     { label: string | null; dish: Dish } | null
}

/** text: descrizione della categoria (body già nella lingua scelta). */
export interface Category { name: string; dishes: Dish[]; text?: import('@/lib/categoryText').CategoryText | null }

/** Testo ricco delle pagine informative: titoli, paragrafi, grassetto, corsivo. */
export interface TextRun { text: string; bold?: boolean; italic?: boolean }
export interface TextBlock { kind: 'h1' | 'h2' | 'h3' | 'p' | 'gap'; align: 'left' | 'center' | 'right'; runs: TextRun[] }

export interface MenuData {
  restaurantName: string
  menuName:       string
  categories:     Category[]
  /** Pagina informativa del ristoratore (in testa o in fondo al menu). */
  info?:          { position: 'first' | 'last'; blocks: TextBlock[] } | null
  /** Legenda allergeni in fondo al menu (generata dall'elenco del ristorante). */
  allergenLegend?: { id: number; n: number; name: string }[] | null
  /** Parole stampate sulle pagine, nella lingua scelta. */
  labels:         { allergens: string; cont: string; allergenNote: string }
  /** Pagine intere con foto/video (categorie e promo), col piatto collegato. */
  media?:         MediaView[]
}

export type MediaView = import('@/lib/menuMedia').MediaPage & { dish: Dish | null }

/** Pagine foto/video da mostrare: attive, con qualcosa da vedere (foto/video
 *  caricato o foto del piatto collegato). Il piatto collegato dev'essere tra
 *  quelli visibili ora. */
export function mediaViews(pages: import('@/lib/menuMedia').MediaPage[], dishes: Dish[]): MediaView[] {
  return pages.filter(p => p.show).map(p => ({ ...p, dish: p.dishId ? dishes.find(d => d.id === p.dishId) ?? null : null }))
    .filter(p => p.url || p.dish?.image)
}

export interface Insets { top: number; right: number; bottom: number; left: number }

export interface Viewport { w: number; h: number; insets: Insets }

// ── Stile ────────────────────────────────────────────────────────────────────

// Colori e caratteri arrivano dallo stile del ristorante (lib/menuStyle).
// Queste costanti sono i valori base, per chi disegna fuori dalle pagine.
export const PAPER = DEFAULT_STYLE.page.paper
export const SERIF = fontStack(DEFAULT_STYLE.dish.name.font)
export const SANS  = fontStack(DEFAULT_STYLE.category.text.font)

/** Facce da caricare prima di impaginare (le misure dipendono dal font reale). */
export const fontFaces = styleFaces

interface Metrics {
  s:         number   // fattore di scala tipografico
  x0:        number   // margine sinistro del testo
  cw:        number   // larghezza del testo
  top:       number   // primo y utile (sotto la testatina)
  bottom:    number   // ultimo y utile (sopra il numero di pagina)
  headY:     number   // baseline della testatina
  footY:     number   // baseline del numero di pagina
}

function metrics(vp: Viewport, st: MenuStyle): Metrics {
  const { w, h, insets } = vp
  // Scala: telefono ≈ 1, tablet fino a 1.45; moltiplicata per la scala dei
  // testi scelta nella Personalizzazione. Margini e larghezza massima del
  // testo dallo stile.
  const s     = Math.max(0.86, Math.min(1.45, Math.min(w, h * 0.62) / 390)) * st.page.scale
  const side  = Math.max(insets.left, insets.right) + st.page.margin * s
  const cw    = Math.max(160, Math.min(w - side * 2, st.page.maxWidth * s))
  const x0    = (w - cw) / 2
  // Margine verticale: testatina e numero di pagina si spostano con lui.
  const mv    = st.page.marginV
  const headY = insets.top + mv * s
  const footY = h - insets.bottom - mv * 0.8 * s
  // Senza testatina il testo può salire.
  const top   = st.runningHead.show ? headY + 30 * s : insets.top + mv * s
  return { s, x0, cw, top, bottom: footY - 30 * s, headY, footY }
}

// ── Testo ────────────────────────────────────────────────────────────────────

type Ctx = CanvasRenderingContext2D

/** Stile di testo pronto per il canvas (px, colore effettivo, spaziatura px). */
interface RT { font: string; size: number; color: string; upper: boolean; track: number }

/** Larghezza di un testo con spaziatura lettere manuale (canvas letterSpacing
 *  non è affidabile su tutti i Safari). */
function spacedWidth(ctx: Ctx, text: string, spacing: number): number {
  if (!text) return 0
  if (!spacing) return ctx.measureText(text).width
  return ctx.measureText(text).width + spacing * (Array.from(text).length - 1)
}

function drawSpaced(ctx: Ctx, text: string, x: number, y: number, spacing: number, align: 'left' | 'center' | 'right') {
  if (!spacing) { ctx.textAlign = align; ctx.fillText(text, x, y); ctx.textAlign = 'left'; return }
  const total = spacedWidth(ctx, text, spacing)
  let cx = align === 'left' ? x : align === 'center' ? x - total / 2 : x - total
  ctx.textAlign = 'left'
  for (const ch of Array.from(text)) {
    ctx.fillText(ch, cx, y)
    cx += ctx.measureText(ch).width + spacing
  }
}

/** A capo per parole; le parole più larghe della riga vengono spezzate. */
function wrap(text: string, maxW: number, measure: (t: string) => number): string[] {
  const out: string[] = []
  for (const para of text.split(/\r?\n/)) {
    const words = para.trim().split(/\s+/).filter(Boolean)
    if (!words.length) continue
    let line = ''
    for (const word of words) {
      const cand = line ? `${line} ${word}` : word
      if (measure(cand) <= maxW) { line = cand; continue }
      if (line) out.push(line)
      if (measure(word) <= maxW) { line = word; continue }
      // Parola più larga della riga: si spezza carattere per carattere.
      let chunk = ''
      for (const ch of Array.from(word)) {
        if (measure(chunk + ch) > maxW && chunk) { out.push(chunk); chunk = ch }
        else chunk += ch
      }
      line = chunk
    }
    if (line) out.push(line)
  }
  return out
}

// ── Blocchi ──────────────────────────────────────────────────────────────────

interface DishBlock {
  kind:      'dish'
  dish:      Dish
  nameLines: string[]
  price:     string
  /** Posizione effettiva del prezzo (in riga diventa "sotto" se non ci sta). */
  priceAt:   'right' | 'below' | 'inline'
  descLines: string[]
  allergens: string
  /** Se il piatto è stato spezzato: righe di descrizione già usate. */
  descFrom:  number
  descTo:    number
  showHead:  boolean
}
interface CatBlock { kind: 'cat'; name: string; cont: boolean }
/** Animazione di un titolo, già "a gradini" (stesso stato = stesso disegno):
 *  luce (1 accesa), lettera spenta, passo delle lampadine, posizione del
 *  riflesso, fase dell'onda, tinta dell'arcobaleno, disturbo, scintille. */
interface FxState {
  light: number; bad: number; chase: number; sweep: number | null
  wave: number | null; hue: number | null; glitch: number; spark: number | null
}
const STILL: FxState = { light: 1, bad: -1, chase: 0, sweep: null, wave: null, hue: null, glitch: 0, spark: null }
const fxKey = (q: FxState) => `${q.light}|${q.bad}|${q.chase}|${q.sweep}|${q.wave}|${q.hue}|${q.glitch}|${q.spark}`
/** Animazioni con pochi stati che si ripetono: si possono tenere da parte. */
const CACHEABLE: TitleAnimation[] = ['none', 'flicker', 'chase', 'glitch']

/** Stato dell'animazione `anim` (già verificata) al tempo t (assente = fermo). */
function fxState(fx: TitleFx, anim: TitleAnimation, label: string, seedText: string, t?: number): FxState {
  if (t === undefined || anim === 'none') return STILL
  // Ogni titolo ha il suo ritmo: non si muovono tutti insieme.
  const seed = hashOf(seedText)
  const time = t * fx.speed + seed * 7
  switch (anim) {
    case 'pulse': {
      const w = 0.5 + 0.5 * Math.sin((time * Math.PI * 2) / 2.6)
      return { ...STILL, light: 0.5 + 0.5 * Math.round(w * 14) / 14 }
    }
    case 'flicker': {
      // Insegna: tremolio all'accensione, poi ogni tanto una lettera difettosa.
      const P = 6.5, cyc = Math.floor(time / P), u = time - cyc * P
      const light = u < 0.8 && noise(Math.floor(u * 16) + cyc * 31) <= 0.42 ? 0.12 : 1
      let bad = -1
      const idx = Array.from(label).map((ch, i) => (ch.trim() ? i : -1)).filter(i => i >= 0)
      if (idx.length > 2 && u > 3 && u < 4.4 && noise(Math.floor(u * 22) + cyc * 5) > 0.45) {
        bad = idx[Math.floor(noise(cyc * 7.3 + seed * 13) * idx.length)]
      }
      return { ...STILL, light, bad }
    }
    case 'chase': return { ...STILL, chase: Math.floor(time * 7) % 3 }
    case 'shimmer': {
      const P = 3.4, p = ((time % P) / P) * 1.6 - 0.3
      return { ...STILL, sweep: p > -0.2 && p < 1.2 ? Math.round(p * 25) / 25 : null }
    }
    case 'wave': return { ...STILL, wave: Math.round(((time / 1.5) % 1) * 30) / 30 }
    case 'rainbow': return { ...STILL, hue: Math.round(((time / 6) % 1) * 60) / 60 }
    case 'sparkle': return { ...STILL, spark: Math.round(time * 12) / 12 }
    case 'glitch': {
      // Quasi sempre fermo; ogni ~4 s un breve disturbo a scatti.
      const P = 4.2, cyc = Math.floor(time / P), u = time - cyc * P
      if (u > 0.42) return STILL
      const n = noise(Math.floor(u * 12) + cyc * 17)
      return { ...STILL, glitch: n < 0.25 ? 0 : 1 + Math.floor(((n - 0.25) / 0.75) * 4) }
    }
    default: return STILL
  }
}
interface HeadBlock { kind: 'head'; titleSize: number }
/** Una riga di testo ricco già spezzata (pagine informative). */
interface TextLineBlock {
  kind:  'tline'
  segs:  { text: string; font: string; color: string; w: number }[]
  width: number
  size:  number
  align: TextBlock['align']
  from:  'info' | 'legend' | 'cat'
  /** Riquadro delle righe (descrizioni delle categorie); assente = colonna intera. */
  box?:  { x: number; w: number }
}
interface LegendBlock { kind: 'legend'; n: number; name: string; col: number }
/** Ornamento tra titolo e testo della pagina intera di una categoria. */
interface OrnBlock { kind: 'orn'; x: number }
type Block = DishBlock | CatBlock | HeadBlock | TextLineBlock | LegendBlock | OrnBlock

interface Placed { block: Block; y: number; h: number }

export interface Page {
  index:   number
  items:   Placed[]
  /** Pagina intera con foto/video (categoria o promo): niente testo del menu. */
  media?:  MediaView
  /** Pagina intera della descrizione di una categoria (cat = posizione in
   *  data.categories), con la foto della categoria velata sotto, se c'è. */
  intro?:  { cat: number; media: MediaView | null }
  /** Primo piatto della pagina: serve a ritrovare la pagina dopo un resize. */
  anchor:  string | null
}

export interface Layout {
  vp:     Viewport
  pages:  Page[]
  /** t = secondi dell'animazione dei titoli (assente = fotogramma fermo);
   *  skipAnimated: senza i titoli animati (fondo da ridisegnare sotto);
   *  layer: solo la carta o solo i testi (PDF: la carta si salva una volta). */
  paint:  (ctx: Ctx, pageIndex: number, opts?: { t?: number; skipAnimated?: boolean; layer?: 'paper' | 'content' }) => void
  /** Variante della carta di una pagina (sfondo solo sulla prima, o sulle altre). */
  paperKey: (pageIndex: number) => string
  /** Strisce della pagina con un titolo animato (coordinate della pagina). */
  animated: (pageIndex: number) => { x: number; y: number; w: number; h: number }[]
  /** Solo i titoli animati della pagina, al tempo t. */
  paintAnimated: (ctx: Ctx, pageIndex: number, t: number) => void
  /** Firma dello stato animato della pagina al tempo t (uguale = disegno uguale). */
  animKey: (pageIndex: number, t: number) => string
  /** Pochi stati che si ripetono (luce, insegna, lampadine): si possono tenere da parte. */
  animCacheable: boolean
  /** Piatto sotto il punto (x, y) della pagina, in coordinate della pagina. */
  hit:    (pageIndex: number, x: number, y: number) => Dish | null
  /** Riquadri dei piatti di una pagina (bagliore al tocco, invito a toccare). */
  dishRects: (pageIndex: number) => DishRect[]
  /** Pagina in cui inizia ogni categoria (index = posizione in data.categories). */
  categoryStarts: { index: number; name: string; page: number }[]
  /** Elemento sotto il punto (anteprima della Personalizzazione). */
  pick:   (pageIndex: number, x: number, y: number) => PickTarget
  /** Piatti di una pagina (e i loro abbinamenti): per precaricarne le foto. */
  dishesOn: (pageIndex: number) => Dish[]
}

/** Riquadro di un piatto nella pagina; nameH = altezza del nome (0 se il
 *  pezzo è la continuazione di un piatto spezzato). */
export interface DishRect { dish: Dish; x: number; y: number; w: number; h: number; nameH: number }

/** Elementi del menu che si possono toccare nell'anteprima per modificarli. */
export type PickTarget =
  | 'paper' | 'restaurant' | 'title' | 'runningHead' | 'category' | 'name' | 'price'
  | 'description' | 'allergens' | 'pageNumber' | 'text' | 'legend' | 'media' | 'categoryText'

const TEXT_GAP = 14

export interface Assets {
  background: HTMLImageElement | null
  /** Foto/video delle pagine foto/video, già pronti (null = non ancora).
   *  Un video restituito qui è "dal vivo": la pagina si disegna trasparente
   *  dove c'è il video, che il motore del giro pagina mette sotto. */
  media?: (url: string) => HTMLImageElement | HTMLVideoElement | null
}

export function layoutMenu(ctx: Ctx, data: MenuData, vp: Viewport, style: MenuStyle = DEFAULT_STYLE, assets: Assets = { background: null }): Layout {
  const st = style
  const D = st.dish
  const NAME_LH = D.nameLineHeight
  const DARK_PAPER = luminance(st.page.paper) < 0.45
  const ACCENT_SOFT = mix(st.page.accent, st.page.paper, 0.45)
  const m = metrics(vp, st)
  const s = m.s
  const rt = (t: TextStyle, k = 1): RT => ({
    font: cssFont(t, s * k), size: t.size * s * k, color: resolveColor(t.color, st), upper: t.upper, track: t.tracking * t.size * s * k,
  })
  const tx = (r: RT, text: string) => (r.upper ? text.toLocaleUpperCase('it-IT') : text)
  const measure = (c: Ctx, r: RT, text: string) => { c.font = r.font; return spacedWidth(c, text, r.track) }
  const draw = (c: Ctx, r: RT, text: string, x: number, y: number, align: 'left' | 'center' | 'right') => {
    c.font = r.font; c.fillStyle = r.color; drawSpaced(c, text, x, y, r.track, align)
  }
  /** Riduce un testo su una riga finché non sta nella larghezza (fino al 55%). */
  const fit = (t: TextStyle, text: string, maxW: number): RT => {
    let k = 1, r = rt(t)
    while (measure(ctx, r, tx(r, text)) > maxW && k > 0.55) { k -= 0.04; r = rt(t, k) }
    return r
  }

  const NAME = rt(D.name), DESC = rt(D.description), PRICE = rt(D.price), ALG = rt(st.allergens.text)
  const CAT = rt(st.category.text), RUN = rt(st.runningHead.text), PNUM = rt(st.pageNumber.text)
  const REST = rt(st.head.restaurant)
  const CENTER = D.align === 'center'
  // Centrato: il prezzo a destra non avrebbe un allineamento, va sotto.
  const PRICE_POS = CENTER && D.pricePosition === 'right' ? 'below' : D.pricePosition
  const DESC_LH = D.descLineHeight
  // Spazio tra i piatti: con un separatore serve almeno lo spazio per disegnarlo.
  const GAP = Math.max(D.spacing, D.divider === 'none' ? 0 : 16) * s
  const CAT_BEFORE = st.category.before * s, CAT_AFTER = st.category.after * s
  const DESC_GAP = D.descGap * s, ALG_GAP = D.allergenGap * s, INLINE_GAP = (10 + D.priceGap) * s

  // ── Misura dei piatti
  const measureDish = (dish: Dish): DishBlock => {
    const price = formatPrice(dish.price, D.priceSymbol, D.priceDecimals)
    const priceW = price ? measure(ctx, PRICE, price) : 0
    // Prezzo a destra: il nome e la descrizione gli lasciano spazio.
    const reserve = price && PRICE_POS === 'right' ? priceW + 22 * s : 0
    const nameLines = wrap(tx(NAME, dish.name), m.cw - reserve, t => measure(ctx, NAME, t))
    let priceAt: DishBlock['priceAt'] = PRICE_POS
    if (price && PRICE_POS === 'inline') {
      const last = nameLines[nameLines.length - 1] ?? ''
      if (measure(ctx, NAME, last) + INLINE_GAP + priceW > m.cw) priceAt = 'below'
    }
    const descW = Math.min(PRICE_POS === 'right' ? m.cw - Math.max(reserve, 18 * s) : m.cw, m.cw * D.descWidth)
    const descLines = dish.description ? wrap(tx(DESC, dish.description), descW, t => measure(ctx, DESC, t)) : []
    const nums = dish.allergens?.map(a => a.n).join(' · ') ?? ''
    const allergens = st.allergens.show && nums
      ? tx(ALG, st.allergens.label ? `${data.labels.allergens}  ${nums}` : nums)
      : ''
    return { kind: 'dish', dish, nameLines, price, priceAt, descLines, allergens, descFrom: 0, descTo: descLines.length, showHead: true }
  }
  const nameH = (b: DishBlock) => b.nameLines.length * NAME.size * NAME_LH
  const priceBelowH = () => D.priceGap * s + PRICE.size * 1.25
  const dishHeight = (b: DishBlock) => {
    let hh = 0
    if (b.showHead) hh += nameH(b)
    if (b.showHead && b.price && b.priceAt === 'below') hh += priceBelowH()
    const n = b.descTo - b.descFrom
    if (n) hh += DESC_GAP + n * DESC.size * DESC_LH
    if (b.allergens && b.descTo === b.descLines.length) hh += ALG_GAP + ALG.size * 1.4
    return hh
  }

  // ── Testata della prima pagina: nome del ristorante, titolo, ornamento.
  const H = st.head
  // Cornice attorno al titolo: spazio ai lati e sopra/sotto.
  const TF = H.titleFrame
  const TF_PX = TF === 'none' ? 0 : (TF === 'marquee' ? 18 : 14) * s
  const TF_PY = TF === 'none' ? 0 : (TF === 'marquee' ? 12 : 9) * s
  const TITLE_FIT = fit(H.title, data.menuName, m.cw - TF_PX * 2)
  const restBase = H.showRestaurant ? REST.size + 3.5 * s : 0
  const titleBase = restBase + (H.showRestaurant ? TITLE_FIT.size * 1.21 + H.titleGap * s : TITLE_FIT.size * 0.95) + TF_PY
  const ornY = titleBase + H.ornamentGap * s + TF_PY
  const REST_ANIM: TitleAnimation = H.showRestaurant && fxAnimates(H.restaurantFx, false) ? H.restaurantFx.animation : 'none'
  const TITLE_ANIM: TitleAnimation = fxAnimates(H.titleFx, TF === 'marquee') ? H.titleFx.animation : 'none'
  const HEAD_ANIM = REST_ANIM !== 'none' || TITLE_ANIM !== 'none'
  const HEAD_H = (H.ornament === 'none' ? titleBase + 30 * s : ornY + (24 + 10 * H.ornamentSize) * s) + H.space * s

  // ── Titolo di categoria
  const CC = st.category
  const CS = CC.style
  const CAT_PAD = CS === 'marquee' ? 12 * s : CS === 'frame' || CS === 'pill' || CS === 'band' ? 8 * s : 0
  const CAT_H = CAT.size * 1.4 + CAT_PAD * 2 + (CS === 'underline' ? 7 * s : 0)
  const CONT = rt({ ...D.description, size: 12, italic: true, color: st.category.text.color, upper: false, tracking: 0 })
  // Luce, filetti e animazione dei titoli.
  const CAT_ANIM: TitleAnimation = categoryAnimates(CC) ? CC.animation : 'none'
  const CAT_LINE = CC.lineColor !== 'auto' ? resolveColor(CC.lineColor, st)
    : CC.effect === 'neon' ? CAT.color : CS === 'marquee' ? st.page.accent : ACCENT_SOFT
  const CAT_FILL = resolveColor(CC.fill, st)
  const CAT_GLOW_PAD = (CC.effect === 'glow' || CC.effect === 'neon' || CS === 'marquee' ? 26 : CAT_ANIM !== 'none' ? 18 : 10) * s

  // ── Testo ricco → righe (a capo per parole, con caratteri diversi nella riga)
  const TP = st.textPages
  const LHK = TP.lineHeight, PG = TP.paraGap
  const textStyleOf = (k: Exclude<TextBlock['kind'], 'gap'>): { t: TextStyle; lh: number; after: number } =>
    k === 'h1' ? { t: TP.title, lh: 1.18 * LHK, after: PG + 4 }
    : k === 'h2' ? { t: { ...TP.title, size: TP.title.size * 0.78 }, lh: 1.25 * LHK, after: PG + 2 }
    : k === 'h3' ? { t: { ...TP.body, italic: true, color: 'soft' }, lh: 1.32 * LHK, after: PG }
    : { t: TP.body, lh: 1.36 * LHK, after: PG }
  type Piece = { block: Block | null; h: number }   // null = spazio vuoto
  /** Righe di un paragrafo di testo ricco, a capo per parole (caratteri
   *  diversi nella riga). k: riduzione; toggle: il *corsivo* inverte quello
   *  del testo (descrizioni delle categorie, spesso già in corsivo). */
  const runLines = (runs: TextRun[], t: TextStyle, lh: number, align: TextBlock['align'], maxW: number,
    from: TextLineBlock['from'], k: number, box?: TextLineBlock['box'], toggle = false): Piece[] => {
    const out: Piece[] = []
    const base = rt(t, k)
    const size = base.size
    const fontOf = (r: TextRun) => cssFont({ ...t, italic: toggle ? t.italic !== !!r.italic : t.italic || !!r.italic, weight: r.bold ? 700 : t.weight }, s * k)
    // Parole con il loro carattere; '\n' = a capo forzato.
    const words: { text: string; font: string; br: boolean; space: boolean }[] = []
    for (const r of runs) {
      const f = fontOf(r)
      const parts = tx(base, r.text).split(/(\n|\s+)/)
      for (const part of parts) {
        if (!part) continue
        if (part === '\n') { words.push({ text: '', font: f, br: true, space: false }); continue }
        if (/^\s+$/.test(part)) { if (words.length) words[words.length - 1].space = true; continue }
        words.push({ text: part, font: f, br: false, space: false })
      }
    }
    let line: TextLineBlock['segs'] = []
    let lw = 0
    const flush = () => {
      if (!line.length) return
      out.push({ block: { kind: 'tline', segs: line, width: lw, size, align, from, box }, h: size * lh })
      line = []; lw = 0
    }
    let pendingSpace = 0
    for (let i = 0; i < words.length; i++) {
      const wd = words[i]
      if (wd.br) { flush(); pendingSpace = 0; continue }
      ctx.font = wd.font
      const w = ctx.measureText(wd.text).width
      const sp = line.length ? pendingSpace : 0
      if (line.length && lw + sp + w > maxW) { flush() }
      const lead = line.length ? pendingSpace : 0
      line.push({ text: wd.text, font: wd.font, color: base.color, w: lead + w })
      lw += lead + w
      ctx.font = wd.font
      pendingSpace = wd.space ? ctx.measureText(' ').width : 0
    }
    flush()
    return out
  }
  /** k: riduzione (testo e spazi) per far stare il testo in una pagina. */
  const textPieces = (blocks: TextBlock[], from: TextLineBlock['from'], k = 1): Piece[] => {
    const out: Piece[] = []
    for (const b of blocks) {
      if (b.kind === 'gap') { out.push({ block: null, h: TEXT_GAP * s * k }); continue }
      const ts = textStyleOf(b.kind)
      const ps = runLines(b.runs, ts.t, ts.lh, b.align, m.cw, from, k)
      if (ps.length) ps[ps.length - 1].h += ts.after * s * k
      out.push(...ps)
    }
    // Niente spazi vuoti in testa o in coda.
    while (out.length && !out[0].block) out.shift()
    while (out.length && !out[out.length - 1].block) out.pop()
    return out
  }
  const piecesHeight = (ps: Piece[]) => ps.reduce((a, p) => a + p.h, 0)
  /** Testo che sta per forza in `avail` px (una pagina, mai due): se serve,
   *  testo e spazi si riducono quanto basta. */
  const fitPieces = (blocks: TextBlock[], from: TextLineBlock['from'], avail: number): Piece[] => {
    let k = 1, ps = textPieces(blocks, from, k)
    while (piecesHeight(ps) > avail && k > 0.36) { k *= 0.95; ps = textPieces(blocks, from, k) }
    return ps
  }

  // ── Descrizioni delle categorie (breve sotto il titolo, o a pagina intera)
  const CT = st.categoryText
  const catTextAlign = (page: boolean): 'center' | 'left' => {
    const a = page ? CT.page.align : CT.align
    return a === 'title' ? CC.align : a
  }
  /** Righe della descrizione, ridotte (fino al 40%) per stare in `avail` px. */
  const catTextPieces = (body: string, page: boolean, avail: number): Piece[] => {
    const cfg = page ? CT.page : CT
    const al = catTextAlign(page)
    const w = m.cw * cfg.width
    // A sinistra: dove comincia il titolo (che ha il suo rientro).
    const x = al === 'left' ? m.x0 + (CC.align === 'left' && cfg.align === 'title' ? CAT_PAD * 1.5 : 0) : m.x0 + (m.cw - w) / 2
    const paras = categoryTextRuns(body)
    const build = (k: number) => {
      const out: Piece[] = []
      paras.forEach((runs, i) => {
        const ps = runLines(runs, cfg.text, cfg.lineHeight, al, w, 'cat', k, { x, w }, true)
        if (i < paras.length - 1 && ps.length) ps[ps.length - 1].h += cfg.text.size * s * k * 0.65
        out.push(...ps)
      })
      return out
    }
    let k = 1, ps = build(k)
    while (piecesHeight(ps) > avail && k > 0.4) { k *= 0.94; ps = build(k) }
    return ps
  }
  const PAGE_ORN = CT.page.ornament !== 'none'
  const PAGE_ORN_H = PAGE_ORN ? 28 * s : 0

  // ── Impaginazione
  const pages: Page[] = []
  let cur: Placed[] = []
  let y = m.top
  let curIntro: Page['intro'] | undefined
  const newPage = () => {
    pages.push({ index: pages.length, items: cur, anchor: null, ...(curIntro ? { intro: curIntro } : {}) })
    cur = []; y = m.top; curIntro = undefined
  }
  // Pagine foto/video: sempre intere. Se la pagina in corso ha solo il titolo
  // del menu, la pagina foto/video va prima di lei (il titolo resta sopra la
  // categoria); altrimenti la pagina in corso si chiude.
  const mediaPages = data.media ?? []
  /** Inserisce le pagine; restituisce l'indice della prima (-1 se nessuna). */
  const putMedia = (list: MediaView[]): number => {
    if (!list.length) return -1
    const onlyHead = cur.length > 0 && cur.every(it => it.block.kind === 'head')
    if (cur.length && !onlyHead) newPage()
    const first = pages.length
    for (const mp of list) pages.push({ index: pages.length, items: [], anchor: `media:${mp.id}`, media: mp })
    return first
  }
  const mediaAt = (where: MediaView['where'], cat?: string) =>
    mediaPages.filter(mp => mp.where === where && (cat === undefined || mp.category === cat))
  putMedia(mediaAt('start'))
  const room = () => m.bottom - y
  const contHead = (name: string) => {
    cur.push({ block: { kind: 'cat', name, cont: st.category.continued }, y, h: CAT_H }); y += CAT_H + CAT_AFTER
  }

  cur.push({ block: { kind: 'head', titleSize: TITLE_FIT.size }, y, h: HEAD_H }); y += HEAD_H

  /** Mette i pezzi di testo (già ridotti per starci) a partire da y, tutti
   *  nella pagina in corso: centrati un po' più in alto del centro. */
  const placeText = (ps: Piece[]) => {
    if (!ps.length) return
    const total = piecesHeight(ps)
    if (total <= room()) y += (room() - total) * 0.42
    for (const pc of ps) {
      if (pc.block) cur.push({ block: pc.block, y, h: pc.h })
      y += pc.h
    }
  }

  // Pagina informativa: sempre in una sola pagina (ridotta se serve). In
  // testa sta sotto il titolo del menu, poi i piatti da una pagina nuova; in
  // fondo ha una pagina sua.
  const infoBlocks = data.info?.blocks.length ? data.info.blocks : null
  if (infoBlocks && data.info!.position === 'first') {
    y += 10 * s
    placeText(fitPieces(infoBlocks, 'info', room()))
    newPage()
  }

  const categoryStarts: Layout['categoryStarts'] = []
  for (let ci = 0; ci < data.categories.length; ci++) {
    const cat = data.categories[ci]
    if (!cat.dishes.length) continue
    // Prima della categoria: le sue foto/video, poi le promo legate a lei.
    // Dalla barra delle categorie si arriva alla foto/video della categoria.
    const catMedia = mediaAt('before', cat.name).filter(mp => mp.kind === 'category')
    const promos = mediaAt('before', cat.name).filter(mp => mp.kind === 'promo')
    const ctext = cat.text?.body ? cat.text : null
    let firstMedia = -1
    if (ctext?.mode === 'page') {
      // Pagina intera della descrizione: la prima foto/video della categoria
      // le fa da sfondo (velata); prima le altre foto e le promo.
      firstMedia = putMedia(catMedia.slice(1))
      const p2 = putMedia(promos)
      if (firstMedia < 0) firstMedia = p2
      // Sulla copertina (solo il titolo del menu) resta sotto il titolo.
      const onlyHead = cur.length > 0 && cur.every(it => it.block.kind === 'head')
      if (cur.length && !onlyHead) newPage()
      const introPage = pages.length
      const gap = CT.page.gap * s
      const fixed = CAT_H + gap + PAGE_ORN_H
      const ps = catTextPieces(ctext.body, true, Math.max(60 * s, room() - fixed))
      const total = fixed + piecesHeight(ps)
      const free = Math.max(0, room() - total)
      y += CT.page.position === 'center' ? free * 0.44 : Math.min(free, room() * 0.08)
      cur.push({ block: { kind: 'cat', name: cat.name, cont: false }, y, h: CAT_H }); y += CAT_H
      if (PAGE_ORN) {
        y += gap / 2
        const left = catTextAlign(true) === 'left'
        cur.push({ block: { kind: 'orn', x: left ? m.x0 + 26 * s : m.x0 + m.cw / 2 }, y, h: PAGE_ORN_H })
        y += PAGE_ORN_H + gap / 2
      } else y += gap
      for (const pc of ps) { if (pc.block) cur.push({ block: pc.block, y, h: pc.h }); y += pc.h }
      curIntro = { cat: ci, media: catMedia[0] ?? null }
      newPage()
      categoryStarts.push({ index: ci, name: cat.name, page: firstMedia >= 0 ? firstMedia : introPage })
    } else {
      firstMedia = putMedia(catMedia)
      putMedia(promos)
    }
    // Descrizione breve: sotto il titolo, insieme al titolo e al primo piatto.
    const shortText = ctext?.mode === 'short' ? catTextPieces(ctext.body, false, (m.bottom - m.top) * 0.45) : []
    const TXT_H = shortText.length ? CT.gap * s + piecesHeight(shortText) : 0
    const dishes = cat.dishes.map(measureDish)
    // Titolo + primo piatto devono stare insieme.
    const firstH = dishes.length ? dishHeight(dishes[0]) : 0
    // A scelta: ogni categoria comincia su una pagina nuova (la prima resta
    // sotto il titolo del menu).
    if (st.category.newPage && cur.some(it => it.block.kind !== 'head')) newPage()
    const afterHead = !cur.length || cur[cur.length - 1].block.kind === 'head'
    const before = afterHead ? 0 : CAT_BEFORE
    if (before + CAT_H + TXT_H + CAT_AFTER + Math.min(firstH, m.bottom - m.top - CAT_H - TXT_H - CAT_AFTER) > room()) newPage()
    y += cur.length && cur[cur.length - 1].block.kind !== 'head' ? CAT_BEFORE : 0
    if (ctext?.mode !== 'page') categoryStarts.push({ index: ci, name: cat.name, page: firstMedia >= 0 ? firstMedia : pages.length })
    cur.push({ block: { kind: 'cat', name: cat.name, cont: false }, y, h: CAT_H }); y += CAT_H
    if (shortText.length) {
      y += CT.gap * s
      for (const pc of shortText) { if (pc.block) cur.push({ block: pc.block, y, h: pc.h }); y += pc.h }
    }
    y += CAT_AFTER

    for (let i = 0; i < dishes.length; i++) {
      const b = dishes[i]
      let h = dishHeight(b)
      const gap = cur.length && cur[cur.length - 1].block.kind === 'dish' ? GAP : 0
      if (gap + h <= room()) { y += gap; cur.push({ block: b, y, h }); y += h; continue }

      const full = m.bottom - m.top - CAT_H - CAT_AFTER
      if (h <= full) {
        newPage()
        contHead(cat.name)
        cur.push({ block: b, y, h }); y += h
        continue
      }
      // Piatto più alto di una pagina intera: si spezza tra le righe di descrizione.
      let from = 0
      while (from < b.descLines.length || from === 0) {
        if (room() < NAME.size * 2) { newPage(); contHead(cat.name) }
        else y += gap
        const part: DishBlock = { ...b, descFrom: from, showHead: from === 0, descTo: from }
        while (part.descTo < b.descLines.length) {
          const next = { ...part, descTo: part.descTo + 1 }
          if (dishHeight(next) > room()) break
          part.descTo++
        }
        if (part.descTo === from && from !== 0) part.descTo++ // garantisce avanzamento
        h = dishHeight(part)
        cur.push({ block: part, y, h }); y += h
        from = part.descTo
        if (from >= b.descLines.length) break
        newPage()
        contHead(cat.name)
      }
    }
    putMedia(mediaAt('after', cat.name))
  }
  putMedia(mediaAt('end'))
  // Pagina informativa in fondo.
  if (infoBlocks && data.info!.position === 'last') {
    if (cur.length) newPage()
    placeText(fitPieces(infoBlocks, 'info', room()))
  }

  // Legenda degli allergeni: ultima pagina, numeri e nomi in colonna centrata.
  // Sempre in una sola pagina: righe e caratteri si riducono quanto basta.
  const legend = data.allergenLegend ?? []
  let legK = 1
  let LEG_NAME = rt(TP.legendName)
  let LEG_NUM = rt(TP.legendNum)
  const LEG_LH = 1.62
  if (legend.length) {
    if (cur.length) newPage()
    cur.push({ block: { kind: 'cat', name: data.labels.allergens, cont: false }, y, h: CAT_H }); y += CAT_H + CAT_AFTER
    const note = data.labels.allergenNote
      ? textPieces([{ kind: 'h3', align: 'center', runs: [{ text: data.labels.allergenNote }] }], 'legend') : []
    const noteH = note.length ? piecesHeight(note) + 14 * s : 0
    const rowsH = legend.length * LEG_NAME.size * LEG_LH
    if (noteH + rowsH > room()) {
      legK = Math.max(0.4, (room() - noteH) / rowsH)
      LEG_NAME = rt(TP.legendName, legK)
      LEG_NUM = rt(TP.legendNum, legK)
    }
    for (const pc of note) { if (pc.block) cur.push({ block: pc.block, y, h: pc.h }); y += pc.h }
    if (note.length) y += 14 * s
    const nameW = Math.max(...legend.map(a => measure(ctx, LEG_NAME, tx(LEG_NAME, a.name))))
    const col = Math.min(m.cw, nameW + 34 * s * legK)
    for (const a of legend) {
      const h = LEG_NAME.size * LEG_LH
      cur.push({ block: { kind: 'legend', n: a.n, name: a.name, col }, y, h }); y += h
    }
  }

  if (cur.length) newPage()
  for (const p of pages) {
    if (p.media) continue   // àncora già data (media:<id>)
    if (p.intro) { p.anchor = `intro:${p.intro.cat}`; continue }
    const d = p.items.find(it => it.block.kind === 'dish')
    // Àncora per ritrovare la pagina (resize, lingua): primo piatto, oppure
    // il tipo di pagina di testo.
    p.anchor = d ? (d.block as DishBlock).dish.id
      : p.items.some(it => it.block.kind === 'legend') ? 'allergens'
      : p.items.some(it => it.block.kind === 'tline' && it.block.from === 'info') ? 'info'
      : null
  }

  // ── Testatina e numeri di pagina
  const RUN_TEXT = tx(RUN, st.runningHead.content === 'restaurant' ? data.restaurantName
    : st.runningHead.content === 'menu' ? data.menuName
    : `${data.restaurantName} · ${data.menuName}`)
  const pageLabel = (i: number) => {
    const n = String(i + 1)
    return st.pageNumber.format === 'plain' ? n : st.pageNumber.format === 'dashes' ? `— ${n} —` : `${n}  /  ${pages.length}`
  }

  /** Disegna la pagina `index`; fuori dall'intervallo disegna carta vuota
   *  (es. la destra dell'ultima doppia pagina quando le pagine sono dispari). */
  const paint = (c: Ctx, index: number, opts: { t?: number; skipAnimated?: boolean; layer?: 'paper' | 'content' } = {}) => {
    const page = pages[index] as Page | undefined
    const { w, h } = vp
    if (page?.media) { if (opts.layer !== 'content') paintMedia(c, page.media); return }
    if (opts.layer !== 'content') paintPaperLayer(c, index)
    if (opts.layer === 'paper') return
    c.textBaseline = 'alphabetic'
    if (!page) return
    paintContent(c, page, index, opts)
  }

  /** Carta della pagina: tinta, luce, superficie, immagine di sfondo. */
  const paintPaperLayer = (c: Ctx, index: number) => {
    const { w, h } = vp
    // Carta: tinta scelta, luce appena più chiara al centro, superficie.
    c.fillStyle = st.page.paper
    c.fillRect(0, 0, w, h)
    const L = st.page.light
    if (L > 0) {
      // Su carta scura la luce bianca la sbiadirebbe: luce appena accennata e
      // bordi un filo più scuri.
      const g = c.createRadialGradient(w * 0.5, h * 0.42, 0, w * 0.5, h * 0.42, Math.hypot(w, h) * 0.62)
      if (DARK_PAPER) {
        g.addColorStop(0, `rgba(255,255,255,${0.06 * L})`)
        g.addColorStop(1, `rgba(0,0,0,${0.22 * L})`)
      } else {
        g.addColorStop(0, `rgba(255,255,255,${0.55 * L})`)
        g.addColorStop(1, `rgba(150,130,100,${0.12 * L})`)
      }
      c.fillStyle = g
      c.fillRect(0, 0, w, h)
    }
    paintPaper(c, st.page.texture, st.page.textureStrength, w, h)
    // Pagina intera della descrizione di una categoria: la sua foto (dei
    // video l'immagine d'attesa), velata col colore della carta, così titolo
    // e testo restano quelli del menu e si leggono.
    const intro = pages[index]?.intro
    if (intro?.media) {
      const src = introStill(intro.media)
      const im = src ? assets.media?.(src) ?? null : null
      if (im instanceof HTMLImageElement && im.naturalWidth) {
        coverPhoto(c, im, intro.media)
        c.globalAlpha = CT.page.veil
        c.fillStyle = st.page.paper
        c.fillRect(0, 0, w, h)
        c.globalAlpha = 1
      }
      return
    }
    // Sfondo scelto dal ristoratore, sopra la carta e sotto il testo.
    const BG = st.page.background
    const bgOn = BG.pages === 'all' || (BG.pages === 'first' ? index === 0 : index > 0)
    if (assets.background && BG.url && bgOn) {
      const im = assets.background
      c.globalAlpha = BG.opacity
      if (BG.fit === 'tile') {
        // Motivo ripetuto, alla scala del telefono (~ 240 px di lato).
        const k = (240 * s) / Math.max(im.naturalWidth, im.naturalHeight)
        const tw = im.naturalWidth * k, th = im.naturalHeight * k
        for (let ty = 0; ty < h; ty += th) for (let tx0 = 0; tx0 < w; tx0 += tw) c.drawImage(im, tx0, ty, tw, th)
      } else {
        const k = Math.max(w / im.naturalWidth, h / im.naturalHeight)
        const iw = im.naturalWidth * k, ih = im.naturalHeight * k
        c.drawImage(im, (w - iw) / 2, (h - ih) / 2, iw, ih)
      }
      c.globalAlpha = 1
    }
  }

  /** Testi e decorazioni della pagina (sopra la carta). */
  const paintContent = (c: Ctx, page: Page, index: number, opts: { t?: number; skipAnimated?: boolean }) => {
    const { w } = vp
    // Testatina (dalla seconda pagina) e numero di pagina.
    if (index > 0 && st.runningHead.show) {
      const r = measure(c, RUN, RUN_TEXT) > m.cw ? fit(st.runningHead.text, RUN_TEXT, m.cw) : RUN
      draw(c, r, RUN_TEXT, w / 2, m.headY, 'center')
    }
    if (st.pageNumber.show) draw(c, PNUM, tx(PNUM, pageLabel(index)), w / 2, m.footY, 'center')

    let prev: Placed | null = null
    for (const it of page.items) {
      const b = it.block
      if (b.kind === 'head') { if (!(opts.skipAnimated && HEAD_ANIM)) paintHead(c, b, it.y, opts.t) }
      else if (b.kind === 'cat') { if (!(opts.skipAnimated && CAT_ANIM !== 'none')) paintCat(c, b, it.y, opts.t) }
      else if (b.kind === 'tline') paintTextLine(c, b, it.y)
      else if (b.kind === 'legend') paintLegend(c, b, it.y)
      else if (b.kind === 'orn') ornament(c, CT.page.ornament, b.x, it.y + it.h / 2, 0.8)
      else {
        if (prev?.block.kind === 'dish' && b.showHead) paintDivider(c, (prev.y + prev.h + it.y) / 2)
        paintDish(c, b, it.y)
      }
      prev = it
    }
  }

  // ── Pagina foto/video: immagine a tutta pagina, sfumatura scura in basso e
  // testi chiari (etichetta, titolo, descrizione, prezzi). Con un video dal
  // vivo la pagina resta trasparente sotto i testi: il video lo mette il
  // motore del giro pagina.
  function paintMedia(c: Ctx, mp: MediaView) {
    const { w, h } = vp
    const src = mp.url ?? mp.dish?.image ?? null
    const live = src ? assets.media?.(src) ?? null : null
    const still = live instanceof HTMLVideoElement ? null
      : live ?? (mp.poster ? assets.media?.(mp.poster) ?? null : null) as HTMLImageElement | null
    if (live instanceof HTMLVideoElement) c.clearRect(0, 0, w, h)
    else {
      c.fillStyle = '#16120e'
      c.fillRect(0, 0, w, h)
      if (still instanceof HTMLImageElement && still.naturalWidth) coverPhoto(c, still, mp)
    }
    const title = mp.title ?? (mp.kind === 'category' ? mp.category : mp.dish?.name ?? null)
    const hasText = !!(title || mp.description || mp.badge || mp.promoPrice !== null || mp.price !== null)
    // Sfumatura: in alto appena (barre del telefono), in basso sotto i testi.
    const top = c.createLinearGradient(0, 0, 0, h * 0.22)
    top.addColorStop(0, 'rgba(0,0,0,0.28)'); top.addColorStop(1, 'rgba(0,0,0,0)')
    c.fillStyle = top; c.fillRect(0, 0, w, h * 0.22)
    if (hasText) {
      const g = c.createLinearGradient(0, h * 0.42, 0, h)
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(0.55, 'rgba(0,0,0,0.42)'); g.addColorStop(1, 'rgba(0,0,0,0.74)')
      c.fillStyle = g; c.fillRect(0, h * 0.42, w, h * 0.58)
    }
    if (!hasText) return
    const WHITE = '#ffffff', SOFT_W = 'rgba(255,255,255,0.84)'
    const left = m.x0, cw = m.cw, cx = left + cw / 2
    const T = { ...rt(D.name, mp.kind === 'category' ? 1.75 : 1.55), color: WHITE }
    const Dsc = { ...rt(D.description, 1.02), color: SOFT_W }
    const B = { ...fit(st.category.text, tx(rt(st.category.text), mp.badge ?? ''), cw * 0.62), color: WHITE }
    const P = { ...rt(D.price, 1.35), color: WHITE }
    const Po = { ...rt(D.price, 1), color: SOFT_W }
    const titleLines = title ? wrap(tx(T, title), cw, t => measure(c, T, t)).slice(0, 3) : []
    const descLines = mp.description ? wrap(mp.description, cw * 0.92, t => measure(c, Dsc, t)).slice(0, 4) : []
    const list = mp.price ?? mp.dish?.price ?? null
    const promo = mp.promoPrice
    const fmt = (v: number) => formatPrice(v, D.priceSymbol, D.priceDecimals)
    // Dal basso verso l'alto.
    let yb = m.bottom - 6 * s
    if (promo !== null || (mp.kind === 'promo' && list !== null)) {
      const main = fmt(promo ?? list!)
      const old = promo !== null && list !== null && list !== promo && mp.priceMode === 'strikethrough' ? fmt(list) : null
      const mw = measure(c, P, main), ow = old ? measure(c, Po, old) : 0, gap = old ? 12 * s : 0
      let x = cx - (mw + ow + gap) / 2
      if (old) {
        draw(c, Po, old, x, yb - (P.size - Po.size) * 0.15, 'left')
        c.strokeStyle = SOFT_W; c.lineWidth = Math.max(1, 1.2 * s)
        c.beginPath(); c.moveTo(x - 1, yb - Po.size * 0.36); c.lineTo(x + ow + 1, yb - Po.size * 0.36); c.stroke()
        x += ow + gap
      }
      draw(c, P, main, x, yb, 'left')
      yb -= P.size + 16 * s
    }
    for (let i = descLines.length - 1; i >= 0; i--) {
      draw(c, Dsc, descLines[i], cx, yb, 'center')
      yb -= Dsc.size * 1.32
    }
    if (descLines.length) yb -= 8 * s
    for (let i = titleLines.length - 1; i >= 0; i--) {
      draw(c, T, titleLines[i], cx, yb, 'center')
      yb -= T.size * 1.08
    }
    if (mp.badge) {
      yb -= 10 * s
      const label = tx(B, mp.badge)
      const bw = measure(c, B, label) + 26 * s, bh = B.size + 16 * s
      const bx = cx - bw / 2, by = yb - bh + 4 * s
      c.strokeStyle = 'rgba(255,255,255,0.75)'; c.lineWidth = Math.max(1, 1 * s)
      c.beginPath()
      const r = bh / 2
      c.moveTo(bx + r, by); c.arcTo(bx + bw, by, bx + bw, by + bh, r); c.arcTo(bx + bw, by + bh, bx, by + bh, r)
      c.arcTo(bx, by + bh, bx, by, r); c.arcTo(bx, by, bx + bw, by, r); c.closePath(); c.stroke()
      draw(c, B, label, cx, by + bh / 2 + B.size * 0.36, 'center')
    }
  }

  /** Foto a tutta pagina; quella del piatto collegato con la sua inquadratura (centro). */
  function coverPhoto(c: Ctx, im: HTMLImageElement, mp: MediaView) {
    const { w, h } = vp
    const iw = im.naturalWidth, ih = im.naturalHeight
    const k = Math.max(w / iw, h / ih)
    const fr = !mp.url ? (mp.dish?.frame ?? mp.dish?.focus ?? null) : null
    const cx = fr ? (fr.x + fr.w / 2) * iw * k : (iw * k) / 2
    const cy = fr ? (fr.y + fr.h / 2) * ih * k : (ih * k) / 2
    const ox = Math.max(w - iw * k, Math.min(0, w / 2 - cx))
    const oy = Math.max(h - ih * k, Math.min(0, h / 2 - cy))
    c.drawImage(im, ox, oy, iw * k, ih * k)
  }

  function paintTextLine(c: Ctx, b: TextLineBlock, top: number) {
    const bx = b.box?.x ?? m.x0, bw = b.box?.w ?? m.cw
    let x = b.align === 'left' ? bx : b.align === 'right' ? bx + bw - b.width : bx + (bw - b.width) / 2
    const base = top + b.size * 0.95
    c.textAlign = 'right'
    for (const sg of b.segs) {
      c.font = sg.font
      c.fillStyle = sg.color
      x += sg.w
      c.fillText(sg.text, x, base)   // allineata a destra: lo spazio iniziale resta a sinistra
    }
    c.textAlign = 'left'
  }

  function paintLegend(c: Ctx, b: LegendBlock, top: number) {
    const left = m.x0 + (m.cw - b.col) / 2
    const base = top + LEG_NAME.size * 0.95
    draw(c, LEG_NUM, String(b.n), left + 20 * s * legK, base - 1 * s * legK, 'right')
    draw(c, LEG_NAME, tx(LEG_NAME, b.name), left + 34 * s * legK, base, 'left')
  }

  function paintHead(c: Ctx, b: HeadBlock, top: number, t?: number) {
    const cx = vp.w / 2
    const dpr = dprOf(c)
    if (H.showRestaurant) {
      const name = tx(REST, data.restaurantName)
      const r = measure(c, REST, name) > m.cw ? fit(H.restaurant, data.restaurantName, m.cw) : REST
      const q = fxState(H.restaurantFx, REST_ANIM, name, `r:${name}`, t)
      const w = measure(c, r, name), y = top + restBase
      paintTitle(c, r, name, cx, y, 'center', H.restaurantFx, REST_ANIM, q, dpr,
        { x0: cx - w / 2, x1: cx + w / 2, top: y - r.size * 0.9, h: r.size * 1.2 }, `r:${name}`)
    }
    const title = tx(TITLE_FIT, data.menuName)
    const q = fxState(H.titleFx, TITLE_ANIM, title, `t:${title}`, t)
    const tw = measure(c, TITLE_FIT, title), ty = top + titleBase
    const box = { x0: cx - tw / 2 - TF_PX, x1: cx + tw / 2 + TF_PX, top: ty - TITLE_FIT.size * 0.82 - TF_PY, h: TITLE_FIT.size * 1.06 + TF_PY * 2 }
    if (TF !== 'none') {
      const line = H.titleFx.effect === 'neon' ? TITLE_FIT.color : TF === 'marquee' ? st.page.accent : ACCENT_SOFT
      paintBox(c, TF, box.x0, box.top, box.x1 - box.x0, box.h, Math.min(H.titleFrameRadius * s, box.h / 2), line, 0.8 * s, H.titleFx, TITLE_ANIM, q, dpr)
    }
    paintTitle(c, TITLE_FIT, title, cx, ty, 'center', H.titleFx, TITLE_ANIM, q, dpr, box, `t:${title}`)
    if (H.ornament !== 'none') ornament(c, H.ornament, cx, top + ornY, H.ornamentSize)
  }

  const ornament = (c: Ctx, kind: Ornament, cx: number, cy: number, k: number) =>
    drawOrnament(c, kind, cx, cy, s * k, st.page.accent, ACCENT_SOFT)

  const lit = (fx: TitleFx) => fx.effect === 'glow' || fx.effect === 'neon'
  const glowOff = (c: Ctx) => { c.shadowColor = 'transparent'; c.shadowBlur = 0; c.shadowOffsetX = 0; c.shadowOffsetY = 0 }

  // ── Bagliori già pronti: le ombre sfocate costano, quindi bagliore di ogni
  // lettera, cornici, fondi e filetti si disegnano una volta (in bianco, poi
  // colorati) e a ogni fotogramma si copiano soltanto. Memoria limitata.
  const sprites = new Map<string, { c: HTMLCanvasElement; px: number }>()
  let spritePx = 0
  const SPRITE_BUDGET = 8e6
  function sprite(key: string, w: number, h: number, dpr: number, paintFn: (x: Ctx) => void): HTMLCanvasElement | null {
    const hit = sprites.get(key)
    if (hit) { sprites.delete(key); sprites.set(key, hit); return hit.c }
    if (typeof document === 'undefined') return null
    const cv = document.createElement('canvas')
    cv.width = Math.max(1, Math.ceil(w * dpr)); cv.height = Math.max(1, Math.ceil(h * dpr))
    const x = cv.getContext('2d')
    if (!x) return null
    x.setTransform(dpr, 0, 0, dpr, 0, 0)
    x.textBaseline = 'alphabetic'
    paintFn(x)
    const px = cv.width * cv.height
    sprites.set(key, { c: cv, px }); spritePx += px
    while (spritePx > SPRITE_BUDGET && sprites.size > 1) {
      const [k0, e] = sprites.entries().next().value as [string, { c: HTMLCanvasElement; px: number }]
      sprites.delete(k0); spritePx -= e.px
    }
    return cv
  }
  /** Disegno in (x, y, w, h) con margine `pad`, preso dalla memoria se c'è già. */
  function blit(c: Ctx, key: string, x: number, y: number, w: number, h: number, pad: number, dpr: number, paintFn: (x: Ctx) => void) {
    const sp = sprite(`${key}|${w.toFixed(1)}|${h.toFixed(1)}|${dpr}`, w + pad * 2, h + pad * 2, dpr, xc => { xc.translate(pad, pad); paintFn(xc) })
    if (sp) c.drawImage(sp, x - pad, y - pad, w + pad * 2, h + pad * 2)
    else { c.save(); c.translate(x, y); paintFn(c); c.restore() }
  }
  /** Bagliore (luce o neon) di un testo, colorato e con trasparenza `alpha`. */
  function haloAt(c: Ctx, r: RT, t: string, px: number, py: number, kind: 'glow' | 'neon', g: number, dpr: number, color: string, alpha: number) {
    c.font = r.font
    const w = c.measureText(t).width
    const P = (kind === 'neon' ? 46 : 18) * g * s + 2 * s
    const asc = r.size * 1.05, desc = r.size * 0.4
    const W = w + P * 2, Hh = asc + desc + P * 2
    const passes = (x: Ctx, col: string, k: number) => {
      x.font = r.font; x.fillStyle = col; x.strokeStyle = col; x.shadowColor = col
      if (kind === 'neon') {
        // Il tubo ha spessore: il contorno dà più "materia" all'alone.
        x.lineWidth = Math.max(1, r.size * 0.08); x.lineJoin = 'round'
        x.shadowBlur = 40 * g * s * k; x.fillText(t, P, P + asc); x.strokeText(t, P, P + asc); x.fillText(t, P, P + asc)
        x.shadowBlur = 12 * g * s * k; x.fillText(t, P, P + asc)
        x.shadowBlur = 3 * s * k; x.fillText(t, P, P + asc)
      } else {
        x.shadowBlur = 14 * g * s * k; x.fillText(t, P, P + asc)
      }
    }
    // Il bagliore è sfocato: basta mezza risoluzione (il testo nitido va sopra).
    const hd = Math.min(dpr, 1.25)
    const key = `halo|${kind}|${r.font}|${t}|${g}|${s}|${hd}`
    const base = sprite(key, W, Hh, hd, x => passes(x, '#ffffff', hd))
    const tint = base && sprite(`${key}|${color}`, W, Hh, hd, x => {
      x.drawImage(base, 0, 0, W, Hh)
      x.globalCompositeOperation = 'source-in'
      x.fillStyle = color; x.fillRect(0, 0, W, Hh)
    })
    c.globalAlpha = Math.max(0, Math.min(1, alpha))
    if (tint) c.drawImage(tint, px - P, py - asc - P, W, Hh)
    else { c.save(); c.translate(px - P, py - asc - P); passes(c, color, dpr); c.restore() }
    c.globalAlpha = 1
    glowOff(c)
  }

  /** Cornice o insegna a lampadine (anche per il titolo della copertina). */
  function paintBox(c: Ctx, kind: 'frame' | 'marquee', x: number, y: number, w: number, h: number, rad: number,
    line: string, lw: number, fx: TitleFx, anim: TitleAnimation, q: FxState, dpr: number) {
    const chase = anim === 'chase' ? q.chase : -1
    blit(c, `box|${kind}|${rad}|${line}|${lw}|${fx.effect}|${fx.glow}|${q.light}|${chase}`, x, y, w, h, 30 * s, dpr, b => {
      b.strokeStyle = line
      b.lineWidth = Math.max(0.5, lw)
      if (kind === 'frame') {
        if (lit(fx)) { b.shadowColor = withAlpha(line, Math.min(1, 0.95 * q.light)); b.shadowBlur = (fx.effect === 'neon' ? 24 : 12) * fx.glow * s * dpr }
        roundRectPath(b, 0, 0.5, w, h - 1, rad); b.stroke()
        if (fx.effect === 'neon') b.stroke()
        glowOff(b)
        return
      }
      // Insegna a lampadine: cornice sottile e lampadine lungo il bordo.
      b.globalAlpha = 0.5
      roundRectPath(b, 0, 0.5, w, h - 1, rad); b.stroke()
      b.globalAlpha = 1
      const pts = roundRectPoints(0, 0.5, w, h - 1, rad, 9 * s)
      const dim = mix(line, st.page.paper, 0.6)
      const core = mix(line, '#ffffff', 0.55)
      pts.forEach(([px, py], i) => {
        const on = chase < 0 || (((i - chase) % 3) + 3) % 3 === 0
        b.beginPath(); b.arc(px, py, 2.1 * s, 0, Math.PI * 2)
        if (on) {
          b.shadowColor = withAlpha(line, 0.9); b.shadowBlur = 7 * fx.glow * s * dpr
          b.fillStyle = line; b.fill()
          glowOff(b)
          b.beginPath(); b.arc(px, py, 0.9 * s, 0, Math.PI * 2); b.fillStyle = core; b.fill()
        } else { b.fillStyle = dim; b.fill() }
      })
    })
  }

  /** Titolo con effetto e animazione, più riflesso e scintille attorno a `box`. */
  function paintTitle(c: Ctx, r: RT, label: string, x: number, y: number, align: 'left' | 'center', fx: TitleFx,
    anim: TitleAnimation, q: FxState, dpr: number, box: { x0: number; x1: number; top: number; h: number }, seedText: string,
    fill?: { x: number; w: number; rad: number }) {
    paintFxText(c, r, label, x, y, align, fx, anim, q, dpr)
    // Riflesso di luce che attraversa il titolo (e il suo fondo), ogni ~3 s.
    if (q.sweep !== null) {
      const x0 = box.x0 - 40 * s, x1 = box.x1 + 40 * s
      const bx = x0 + (x1 - x0) * q.sweep, bw = 34 * s
      const g = c.createLinearGradient(bx - bw, box.top, bx + bw, box.top + box.h)
      g.addColorStop(0, 'rgba(255,255,255,0)')
      g.addColorStop(0.5, 'rgba(255,255,255,0.85)')
      g.addColorStop(1, 'rgba(255,255,255,0)')
      if (fill) {
        c.fillStyle = g; c.globalAlpha = 0.55
        roundRectPath(c, fill.x, box.top, fill.w, box.h, fill.rad)
        c.fill(); c.globalAlpha = 1
      }
      paintFxText(c, r, label, x, y, align, fx, anim, q, dpr, g)
    }
    // Scintille: piccole stelle che nascono e svaniscono attorno al titolo.
    if (q.spark !== null) {
      const seed = hashOf(seedText)
      const N = 6, P = 1.7
      const star = mix(r.color.startsWith('#') ? r.color : st.page.accent, '#ffffff', 0.6)
      for (let j = 0; j < N; j++) {
        const ph = q.spark / P + j / N + seed
        const cyc = Math.floor(ph), u = ph - cyc
        if (u > 0.6) continue
        const k = Math.sin((u / 0.6) * Math.PI)
        const px = box.x0 - 8 * s + noise(cyc * 13 + j * 7 + seed * 50) * (box.x1 - box.x0 + 16 * s)
        const py = box.top - 6 * s + noise(cyc * 29 + j * 3 + seed * 90) * (box.h + 12 * s)
        const R = (2 + 2.6 * noise(j * 11 + cyc)) * s * k
        c.fillStyle = star
        c.shadowColor = withAlpha(star, 0.9 * k); c.shadowBlur = 6 * s * dpr
        c.beginPath()
        for (let a = 0; a < 8; a++) {
          const rr = a % 2 ? R * 0.28 : R, ang = (a * Math.PI) / 4
          c.lineTo(px + Math.cos(ang) * rr, py + Math.sin(ang) * rr)
        }
        c.closePath(); c.fill()
        glowOff(c)
      }
    }
  }

  function paintCat(c: Ctx, b: CatBlock, top: number, t?: number) {
    const left = CC.align === 'left'
    const cx = m.x0 + m.cw / 2
    const label = tx(CAT, b.name)
    const r = measure(c, CAT, label) > m.cw - 24 * s ? fit(CC.text, b.name, m.cw - 24 * s) : CAT
    const base = top + CAT_PAD + r.size
    const tw = measure(c, r, label)
    const tx0 = left ? m.x0 + CAT_PAD * 1.5 : cx - tw / 2
    const dpr = dprOf(c)
    const q = fxState(CC, CAT_ANIM, label, b.name, t)

    // Riquadro del titolo (cornice, pillola, lampadine) e fascia.
    const fx = tx0 - CAT_PAD * 1.5, fw = tw + CAT_PAD * 3
    const boxR = CS === 'pill' ? CAT_H / 2 : Math.min(CC.radius * s, CAT_H / 2)
    const bandR = Math.min(CC.radius * s, CAT_H / 2)

    // Fondi (pillola, fascia).
    const glowK = (k: number) => (lit(CC) ? `${CC.effect}|${CC.glow}|${q.light}|${k}` : 'flat')
    const shine = (b: Ctx, color: string, k: number) => {
      if (lit(CC)) { b.shadowColor = withAlpha(color, Math.min(1, k * q.light)); b.shadowBlur = (CC.effect === 'neon' ? 24 : 12) * CC.glow * s * dpr }
    }
    if (CS === 'pill' || CS === 'band') {
      const bx = CS === 'band' ? m.x0 : fx, bw = CS === 'band' ? m.cw : fw, br = CS === 'band' ? bandR : boxR
      blit(c, `fill|${CAT_FILL}|${br}|${glowK(0.76)}`, bx, top, bw, CAT_H, 30 * s, dpr, b => {
        b.fillStyle = CAT_FILL; shine(b, CAT_FILL, 0.76)
        roundRectPath(b, 0, 0, bw, CAT_H, br); b.fill()
        glowOff(b)
      })
    }

    // Filetti (sotto il titolo: il suo alone resta sopra).
    const ly = base - r.size * 0.36
    const pad = 12 * s
    const lw = Math.max(0.5, CC.lineWidth * s)
    if (CS === 'rules' || CS === 'underline') {
      const segs: [number, number, number][] = CS === 'underline' ? [[tx0, tx0 + tw, base + 7 * s]]
        : [...(left ? [] : [[m.x0, tx0 - pad, ly] as [number, number, number]]), [tx0 + tw + pad, m.x0 + m.cw, ly]]
      for (const [a, z, yy] of segs) {
        if (z - a < 1) continue
        blit(c, `line|${CAT_LINE}|${lw}|${glowK(0.85)}`, a, yy - lw, z - a, lw * 2, 30 * s, dpr, b => {
          b.strokeStyle = CAT_LINE; b.lineWidth = lw; shine(b, CAT_LINE, 0.85)
          b.beginPath(); b.moveTo(0, lw); b.lineTo(z - a, lw); b.stroke()
          glowOff(b)
        })
      }
    }
    if (CS === 'frame' || CS === 'marquee') paintBox(c, CS, fx, top, fw, CAT_H, boxR, CAT_LINE, CC.lineWidth * s, CC, CAT_ANIM, q, dpr)
    else if (CS === 'ornament' && !b.cont) {
      // Ornamento piccolo sotto il titolo (a sinistra: sotto l'inizio).
      ornament(c, CC.ornament, left ? tx0 + 46 * 0.55 * s : cx, base + 9 * s, 0.55)
    }

    // Titolo (con riflesso e scintille).
    const box = CS === 'band' ? { x0: m.x0, x1: m.x0 + m.cw, top, h: CAT_H } : { x0: fx, x1: fx + fw, top, h: CAT_H }
    const fill = CS === 'pill' ? { x: fx, w: fw, rad: boxR } : CS === 'band' ? { x: m.x0, w: m.cw, rad: bandR } : undefined
    paintTitle(c, r, label, left ? tx0 : cx, base, left ? 'left' : 'center', CC, CAT_ANIM, q, dpr, box, b.name, fill)

    if (b.cont) draw(c, CONT, data.labels.cont, left ? tx0 : cx, top + CAT_H + 12 * s, left ? 'left' : 'center')
  }

  /** Testo di un titolo con l'effetto scelto. `paintWith`: riempimento al
   *  posto dell'effetto (riflesso). */
  function paintFxText(c: Ctx, r: RT, label: string, x: number, y: number, align: 'left' | 'center', fx: TitleFx,
    anim: TitleAnimation, q: FxState, dpr: number, paintWith?: CanvasGradient) {
    c.font = r.font
    const chars = Array.from(label)
    // Lettera per lettera (onda, arcobaleno, neon con lettera difettosa) o
    // tutto insieme. Sempre allo stesso modo per la stessa animazione, così
    // il fotogramma fermo e quelli animati coincidono.
    const perLetter = anim === 'wave' || anim === 'rainbow' || (fx.effect === 'neon' && anim === 'flicker')
    const amp = r.size * 0.12
    const each = (fn: (text: string, x: number, y: number, i: number) => void) => {
      c.textAlign = 'left'
      if (!perLetter) {
        if (!r.track) { fn(label, align === 'left' ? x : x - c.measureText(label).width / 2, y, -1); return }
        const total = spacedWidth(c, label, r.track)
        let px = align === 'left' ? x : x - total / 2
        chars.forEach((ch, i) => { fn(ch, px, y, i); px += c.measureText(ch).width + r.track })
        return
      }
      const total = chars.reduce((w, ch) => w + c.measureText(ch).width, 0) + r.track * (chars.length - 1)
      let px = align === 'left' ? x : x - total / 2
      chars.forEach((ch, i) => {
        const dy = q.wave === null ? 0 : -Math.sin(q.wave * Math.PI * 2 - i * 0.55) * amp
        fn(ch, px, y + dy, i)
        px += c.measureText(ch).width + r.track
      })
    }
    const lv = (i: number) => q.light * (q.bad >= 0 && i === q.bad ? 0.1 : 1)
    // Arcobaleno: ogni lettera la sua tinta, che scorre.
    const colorAt = (i: number) => q.hue === null ? r.color
      : hslHex(Math.round(((q.hue * 360 + Math.max(0, i) * 24) % 360) / 15) * 15, 0.85, DARK_PAPER ? 0.62 : 0.45)
    if (paintWith) { c.fillStyle = paintWith; each((t, px, py) => c.fillText(t, px, py)); return }

    // Disturbo: due copie colorate spostate, sotto il testo.
    if (q.glitch) {
      const dx = [-2.2, 1.6, -1.1, 2.6][q.glitch - 1] * s * Math.max(1, r.size / 16)
      c.globalAlpha = 0.75
      c.fillStyle = '#ff2a6d'; each((t, px, py) => c.fillText(t, px - dx, py))
      c.fillStyle = '#05d9e8'; each((t, px, py) => c.fillText(t, px + dx, py + (q.glitch % 2 ? 0.6 * s : -0.6 * s)))
      c.globalAlpha = 1
    }

    switch (fx.effect) {
      case 'shadow':
        c.shadowColor = `rgba(0,0,0,${(0.5 * fx.glow).toFixed(3)})`
        c.shadowOffsetY = 2 * s * dpr * fx.glow
        c.shadowBlur = 5 * s * dpr * fx.glow
        each((t, px, py, i) => { c.fillStyle = colorAt(i); c.fillText(t, px, py) })
        break
      case 'outline':
        c.lineWidth = Math.max(0.6, r.size * 0.055)
        c.lineJoin = 'round'
        each((t, px, py, i) => { c.strokeStyle = colorAt(i); c.strokeText(t, px, py) })
        break
      case 'glow':
        each((t, px, py, i) => {
          const k = lv(i), color = colorAt(i)
          haloAt(c, r, t, px, py, 'glow', fx.glow, dpr, color, 0.9 * k)
          c.font = r.font
          c.fillStyle = mix(mix(color, st.page.paper, 0.5), color, k)
          c.fillText(t, px, py)
        })
        break
      case 'neon':
        // Tubo: alone largo e stretto (già pronti), anima chiara. Spento: tubo opaco.
        each((t, px, py, i) => {
          const k = lv(i), color = colorAt(i)
          const off = mix(color, st.page.paper, 0.55)
          if (k > 0.2) haloAt(c, r, t, px, py, 'neon', fx.glow, dpr, color, k)
          c.font = r.font
          c.fillStyle = mix(off, mix(color, '#ffffff', 0.55), k)
          c.fillText(t, px, py)
        })
        break
      case 'foil':
        // Lamina: riflessi metallici dall'alto in basso (oro con un accento oro).
        each((t, px, py, i) => {
          const color = colorAt(i)
          const g = c.createLinearGradient(0, py - r.size * 0.85, 0, py + r.size * 0.2)
          g.addColorStop(0, mix(color, '#ffffff', 0.25 + 0.4 * fx.glow))
          g.addColorStop(0.45, color)
          g.addColorStop(0.55, mix(color, '#000000', 0.15 + 0.25 * fx.glow))
          g.addColorStop(1, mix(color, '#ffffff', 0.2 + 0.3 * fx.glow))
          c.fillStyle = g
          c.fillText(t, px, py)
        })
        break
      case 'letterpress':
        // Inciso nella carta: luce sotto (carta chiara) o ombra sopra (scura).
        each((t, px, py, i) => {
          c.fillStyle = DARK_PAPER ? `rgba(0,0,0,${(0.7 * fx.glow).toFixed(3)})` : `rgba(255,255,255,${(0.95 * fx.glow).toFixed(3)})`
          c.fillText(t, px, py + (DARK_PAPER ? -1 : 1) * Math.max(0.8, r.size * 0.05))
          c.fillStyle = mix(colorAt(i), DARK_PAPER ? '#ffffff' : '#000000', 0.1)
          c.fillText(t, px, py)
        })
        break
      case 'retro': {
        // Rilievo retrò: il testo "estruso" in diagonale, nel secondo colore.
        const depth = Math.round(2 + 5 * fx.glow)
        const step = Math.max(0.5, r.size * 0.035)
        const ext = r.color === st.page.accent ? st.page.ink : st.page.accent
        c.fillStyle = mix(ext, st.page.paper, 0.15)
        for (let k = depth; k >= 1; k--) each((t, px, py) => c.fillText(t, px + k * step, py + k * step))
        each((t, px, py, i) => { c.fillStyle = colorAt(i); c.fillText(t, px, py) })
        break
      }
      default:
        each((t, px, py, i) => { c.fillStyle = colorAt(i); c.fillText(t, px, py) })
    }
    glowOff(c)
  }

  function paintDivider(c: Ctx, yy: number) {
    const kind = D.divider
    if (kind === 'none') return
    const cx = m.x0 + m.cw / 2
    c.strokeStyle = ACCENT_SOFT
    c.fillStyle = ACCENT_SOFT
    c.lineWidth = Math.max(0.5, 0.6 * s)
    if (kind === 'line' || kind === 'short') {
      const half = kind === 'line' ? m.cw / 2 : 22 * s
      const x0 = CENTER || kind === 'short' ? cx - half : m.x0
      const x1 = CENTER || kind === 'short' ? cx + half : m.x0 + m.cw
      c.beginPath(); c.moveTo(x0, yy); c.lineTo(x1, yy); c.stroke()
    } else if (kind === 'dots') {
      for (const dx of [-10, 0, 10]) { c.beginPath(); c.arc(cx + dx * s, yy, 1.1 * s, 0, Math.PI * 2); c.fill() }
    } else ornament(c, D.dividerOrnament, cx, yy, 0.65)
  }

  function paintDish(c: Ctx, b: DishBlock, top: number) {
    let y = top
    const right = m.x0 + m.cw
    const x = CENTER ? m.x0 + m.cw / 2 : m.x0
    const align = CENTER ? 'center' : 'left'
    if (b.showHead) {
      b.nameLines.forEach((line, i) => {
        const base = y + NAME.size * (0.92 + i * NAME_LH)
        const inline = i === b.nameLines.length - 1 && !!b.price && b.priceAt === 'inline'
        // Centrato con prezzo in riga: nome e prezzo si centrano insieme (sotto).
        if (!(inline && CENTER)) draw(c, NAME, line, x, base, align)
        const lw = measure(c, NAME, line)
        if (i === 0 && b.price && b.priceAt === 'right') {
          draw(c, PRICE, b.price, right, base, 'right')
          // Guida tra nome e prezzo, solo se c'è spazio vero.
          const from = m.x0 + lw + 8 * s
          const to = right - measure(c, PRICE, b.price) - 8 * s
          if (D.leader !== 'none' && b.nameLines.length === 1 && to - from > 14 * s) {
            c.fillStyle = ACCENT_SOFT
            c.strokeStyle = ACCENT_SOFT
            if (D.leader === 'dots') {
              const step = 5 * s
              for (let px = Math.ceil(from / step) * step; px <= to; px += step) {
                c.beginPath(); c.arc(px, base - 1.2 * s, 0.75 * s, 0, Math.PI * 2); c.fill()
              }
            } else {
              c.lineWidth = Math.max(0.5, 0.6 * s)
              c.beginPath(); c.moveTo(from, base - 1.4 * s); c.lineTo(to, base - 1.4 * s); c.stroke()
            }
          }
        }
        if (inline) {
          // Prezzo in riga, subito dopo il nome.
          const gap = INLINE_GAP
          const pw = measure(c, PRICE, b.price)
          if (CENTER) {
            const start = x - (lw + gap + pw) / 2
            draw(c, NAME, line, start, base, 'left')
            draw(c, PRICE, b.price, start + lw + gap, base, 'left')
          } else draw(c, PRICE, b.price, x + lw + gap, base, 'left')
        }
      })
      y += nameH(b)
      if (b.price && b.priceAt === 'below') {
        y += D.priceGap * s
        draw(c, PRICE, b.price, x, y + PRICE.size * 0.92, align)
        y += PRICE.size * 1.25
      }
    }
    const n = b.descTo - b.descFrom
    if (n) {
      y += DESC_GAP
      for (let i = b.descFrom; i < b.descTo; i++) {
        draw(c, DESC, b.descLines[i], x, y + DESC.size * 0.95, align)
        y += DESC.size * DESC_LH
      }
    }
    if (b.allergens && b.descTo === b.descLines.length) {
      y += ALG_GAP
      draw(c, ALG, b.allergens, x, y + ALG.size, align)
    }
  }

  // Il bersaglio del tocco è tutto il blocco del piatto, allargato di metà
  // dello spazio tra un piatto e l'altro (nessun buco tra due piatti vicini).
  const hit = (pageIndex: number, x: number, y: number): Dish | null => {
    const page = pages[pageIndex]
    if (page?.media) return page.media.dish   // promo collegata: tutta la pagina
    if (!page || x < m.x0 - 16 * s || x > m.x0 + m.cw + 16 * s) return null
    const pad = GAP / 2
    for (const it of page.items) {
      if (it.block.kind !== 'dish') continue
      if (y >= it.y - pad && y <= it.y + it.h + pad) return it.block.dish
    }
    return null
  }

  const dishRects = (pageIndex: number): DishRect[] => {
    const page = pages[pageIndex]
    if (!page || page.media) return []
    const out: DishRect[] = []
    for (const it of page.items) {
      if (it.block.kind !== 'dish') continue
      const b = it.block
      out.push({ dish: b.dish, x: m.x0 - 12 * s, y: it.y - 9 * s, w: m.cw + 24 * s, h: it.h + 18 * s, nameH: b.showHead ? nameH(b) : 0 })
    }
    return out
  }

  // Anteprima: che cosa c'è sotto il dito (parti del piatto comprese).
  const pick = (pageIndex: number, x: number, y: number): PickTarget => {
    const page = pages[pageIndex]
    if (!page) return 'paper'
    if (page.media) return 'media'
    if (st.pageNumber.show && Math.abs(y - m.footY + PNUM.size * 0.4) < 14 * s) return 'pageNumber'
    if (pageIndex > 0 && st.runningHead.show && Math.abs(y - m.headY + RUN.size * 0.4) < 14 * s) return 'runningHead'
    const pad = GAP / 2
    for (const it of page.items) {
      const b = it.block
      if (y < it.y - (b.kind === 'dish' ? pad : 4 * s) || y > it.y + it.h + (b.kind === 'dish' ? pad : 4 * s)) continue
      if (b.kind === 'head') return H.showRestaurant && y < it.y + restBase + 6 * s ? 'restaurant' : 'title'
      if (b.kind === 'cat') return 'category'
      if (b.kind === 'legend' || (b.kind === 'tline' && b.from === 'legend')) return 'legend'
      if (b.kind === 'orn' || (b.kind === 'tline' && b.from === 'cat')) return 'categoryText'
      if (b.kind === 'tline') return 'text'
      let yy = it.y
      if (b.showHead) {
        const nh = nameH(b)
        if (y <= yy + nh) {
          if (b.price && b.priceAt === 'right' && x > m.x0 + m.cw - measure(ctx, PRICE, b.price) - 12 * s) return 'price'
          if (b.price && b.priceAt === 'inline' && y > yy + nh - NAME.size * NAME_LH) {
            const lw = measure(ctx, NAME, b.nameLines[b.nameLines.length - 1])
            const px = CENTER ? m.x0 + m.cw / 2 + lw / 2 : m.x0 + lw
            if (x > px) return 'price'
          }
          return 'name'
        }
        yy += nh
        if (b.price && b.priceAt === 'below') {
          yy += priceBelowH()
          if (y <= yy) return 'price'
        }
      }
      const n = b.descTo - b.descFrom
      if (n) {
        yy += DESC_GAP + n * DESC.size * DESC_LH
        if (y <= yy) return 'description'
      }
      return b.allergens ? 'allergens' : 'description'
    }
    return 'paper'
  }

  const dishesOn = (pageIndex: number): Dish[] => {
    const out: Dish[] = []
    const md = pages[pageIndex]?.media?.dish
    if (md) out.push(md)
    for (const it of pages[pageIndex]?.items ?? []) {
      if (it.block.kind !== 'dish') continue
      out.push(it.block.dish)
      if (it.block.dish.pairing) out.push(it.block.dish.pairing.dish)
    }
    return out
  }

  // Titoli animati: la loro striscia (con l'alone) si ridisegna da sola.
  const ANIM_ON = CAT_ANIM !== 'none' || HEAD_ANIM
  const animated = (pageIndex: number) => {
    const page = pages[pageIndex]
    if (!ANIM_ON || !page || page.media) return []
    const out: { x: number; y: number; w: number; h: number }[] = []
    for (const it of page.items) {
      if (it.block.kind === 'head' && HEAD_ANIM) {
        const y0 = Math.max(0, it.y - 30 * s), y1 = Math.min(vp.h, it.y + it.h + 10 * s)
        out.push({ x: 0, y: y0, w: vp.w, h: y1 - y0 })
      }
      if (it.block.kind !== 'cat' || CAT_ANIM === 'none') continue
      const b = it.block
      const y0 = Math.max(0, it.y - CAT_GLOW_PAD)
      const y1 = Math.min(vp.h, it.y + CAT_H + CAT_GLOW_PAD + (b.cont ? 18 * s : 0))
      // Filetti e fascia vanno da un margine all'altro; il resto sta attorno al titolo.
      if (CS === 'rules' || CS === 'band') { out.push({ x: 0, y: y0, w: vp.w, h: y1 - y0 }); continue }
      const label = tx(CAT, b.name)
      const r = measure(ctx, CAT, label) > m.cw - 24 * s ? fit(CC.text, b.name, m.cw - 24 * s) : CAT
      const tw = Math.max(measure(ctx, r, label), b.cont ? measure(ctx, CONT, data.labels.cont) : 0)
      const left = CC.align === 'left'
      const tx0 = left ? m.x0 + CAT_PAD * 1.5 : m.x0 + m.cw / 2 - tw / 2
      const x0 = Math.max(0, tx0 - CAT_PAD * 1.5 - CAT_GLOW_PAD - 4 * s)
      const x1 = Math.min(vp.w, tx0 + tw + CAT_PAD * 1.5 + CAT_GLOW_PAD + 4 * s)
      out.push({ x: x0, y: y0, w: x1 - x0, h: y1 - y0 })
    }
    return out
  }
  const paintAnimated = (c: Ctx, pageIndex: number, t: number) => {
    if (!ANIM_ON) return
    c.textBaseline = 'alphabetic'
    for (const it of pages[pageIndex]?.items ?? []) {
      if (it.block.kind === 'head' && HEAD_ANIM) paintHead(c, it.block, it.y, t)
      else if (it.block.kind === 'cat' && CAT_ANIM !== 'none') paintCat(c, it.block, it.y, t)
    }
  }
  // Stesso stato = stesso disegno: si ridisegna (e si ricarica) solo se cambia.
  const animKey = (pageIndex: number, t: number) => {
    if (!ANIM_ON) return ''
    let k = ''
    for (const it of pages[pageIndex]?.items ?? []) {
      if (it.block.kind === 'head' && HEAD_ANIM) {
        const name = tx(REST, data.restaurantName), title = tx(TITLE_FIT, data.menuName)
        k += `h${fxKey(fxState(H.restaurantFx, REST_ANIM, name, `r:${name}`, t))}/${fxKey(fxState(H.titleFx, TITLE_ANIM, title, `t:${title}`, t))};`
      } else if (it.block.kind === 'cat' && CAT_ANIM !== 'none') {
        k += `${fxKey(fxState(CC, CAT_ANIM, tx(CAT, it.block.name), it.block.name, t))};`
      }
    }
    return k
  }
  const animCacheable = [CAT_ANIM, REST_ANIM, TITLE_ANIM].every(a => CACHEABLE.includes(a))

  const paperKey = (index: number) => {
    const BG = st.page.background
    return pages[index]?.media ? `media${index}` : pages[index]?.intro?.media ? `intro${index}` : BG.pages === 'all' ? 'all' : BG.pages === 'first' ? String(index === 0) : String(index > 0)
  }

  return { vp, pages, paint, paperKey, animated, paintAnimated, animKey, animCacheable, hit, dishRects, categoryStarts, pick, dishesOn }
}

/** Immagine ferma di una foto/video di categoria (sfondo della sua pagina
 *  di descrizione): la foto, o l'immagine d'attesa del video, o la foto del
 *  piatto collegato. */
export function introStill(mp: MediaView): string | null {
  if (mp.url && !mp.video) return mp.url
  return mp.poster ?? mp.dish?.image ?? null
}

// ── Titoli di categoria: aiuti ─────────────────────────────────────────────────

/** 0 – 1 stabile per un testo (ritmo diverso per ogni categoria). */
function hashOf(text: string): number {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return (h >>> 0) / 4294967296
}

/** 0 – 1 pseudo-casuale e ripetibile per un intero. */
function noise(k: number): number {
  const x = Math.sin(k * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

/** Fattore pixel/punto del contesto (le ombre non seguono la scala). */
function dprOf(c: Ctx): number {
  return typeof c.getTransform === 'function' ? c.getTransform().a : 1
}

/** Tinta (gradi), saturazione e luminosità (0 – 1) → #rrggbb. */
function hslHex(h: number, sat: number, l: number): string {
  const k = (n: number) => (n + h / 30) % 12
  const a = sat * Math.min(l, 1 - l)
  const f = (n: number) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))))
  return `#${((f(0) << 16) | (f(8) << 8) | f(4)).toString(16).padStart(6, '0')}`
}

function withAlpha(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a)).toFixed(3)})`
}

function roundRectPath(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  r = Math.max(0, Math.min(r, w / 2, h / 2))
  c.beginPath()
  c.moveTo(x + r, y)
  c.arcTo(x + w, y, x + w, y + h, r)
  c.arcTo(x + w, y + h, x, y + h, r)
  c.arcTo(x, y + h, x, y, r)
  c.arcTo(x, y, x + w, y, r)
  c.closePath()
}

/** Punti equidistanti (circa `step`) lungo il bordo di un rettangolo arrotondato. */
function roundRectPoints(x: number, y: number, w: number, h: number, r: number, step: number): [number, number][] {
  r = Math.max(0, Math.min(r, w / 2, h / 2))
  const sw = w - 2 * r, sh = h - 2 * r, arc = (Math.PI / 2) * r
  const L = 2 * (sw + sh) + 4 * arc
  const n = Math.max(8, Math.round(L / step))
  const out: [number, number][] = []
  // Tratti in senso orario dall'angolo in alto a sinistra: lato, angolo, lato…
  const segs: { len: number; at: (d: number) => [number, number] }[] = [
    { len: sw,  at: d => [x + r + d, y] },
    { len: arc, at: d => { const a = -Math.PI / 2 + d / Math.max(r, 1e-6); return [x + w - r + Math.cos(a) * r, y + r + Math.sin(a) * r] } },
    { len: sh,  at: d => [x + w, y + r + d] },
    { len: arc, at: d => { const a = d / Math.max(r, 1e-6); return [x + w - r + Math.cos(a) * r, y + h - r + Math.sin(a) * r] } },
    { len: sw,  at: d => [x + w - r - d, y + h] },
    { len: arc, at: d => { const a = Math.PI / 2 + d / Math.max(r, 1e-6); return [x + r + Math.cos(a) * r, y + h - r + Math.sin(a) * r] } },
    { len: sh,  at: d => [x, y + h - r - d] },
    { len: arc, at: d => { const a = Math.PI + d / Math.max(r, 1e-6); return [x + r + Math.cos(a) * r, y + r + Math.sin(a) * r] } },
  ]
  for (let i = 0; i < n; i++) {
    let d = (i * L) / n
    for (const sg of segs) {
      if (d <= sg.len || sg === segs[segs.length - 1]) { out.push(sg.at(Math.min(d, sg.len))); break }
      d -= sg.len
    }
  }
  return out
}

// ── Ornamenti ────────────────────────────────────────────────────────────────

function diamond(c: Ctx, cx: number, cy: number, r: number) {
  c.beginPath()
  c.moveTo(cx, cy - r); c.lineTo(cx + r, cy); c.lineTo(cx, cy + r); c.lineTo(cx - r, cy); c.closePath()
  c.fill()
}

function star(c: Ctx, cx: number, cy: number, R: number, r: number) {
  c.beginPath()
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5, rr = i % 2 ? r : R
    c.lineTo(cx + Math.cos(a) * rr, cy + Math.sin(a) * rr)
  }
  c.closePath(); c.fill()
}

/** Ornamento centrato in (cx, cy), largo ~92·u: u = unità in px (scala ×
 *  grandezza). Accento pieno per i motivi, accento tenue per i filetti.
 *  Usato dalle pagine e dalle miniature della Personalizzazione. */
export function drawOrnament(c: Ctx, kind: Ornament, cx: number, cy: number, u: number, accent: string, soft: string) {
  c.strokeStyle = soft
  c.fillStyle = accent
  c.lineWidth = Math.max(0.6, 0.75 * u)
  const line = (x0: number, x1: number, yy = cy) => { c.beginPath(); c.moveTo(cx + x0 * u, yy); c.lineTo(cx + x1 * u, yy); c.stroke() }
  // Filetti ai lati di un motivo centrale largo 2·gap.
  const wings = (gap: number) => { line(-46, -gap); line(gap, 46) }
  switch (kind) {
    case 'line': line(-40, 40); break
    case 'double': line(-40, 40, cy - 1.8 * u); line(-40, 40, cy + 1.8 * u); break
    case 'dots':
      for (const dx of [-12, 0, 12]) { c.beginPath(); c.arc(cx + dx * u, cy, 1.6 * u, 0, Math.PI * 2); c.fill() }
      break
    case 'wave': {
      c.beginPath()
      for (let x = -40; x <= 40; x += 1) {
        const yy = cy + Math.sin((x / 10) * Math.PI) * 2.4 * u
        if (x === -40) c.moveTo(cx + x * u, yy); else c.lineTo(cx + x * u, yy)
      }
      c.stroke()
      break
    }
    case 'star': wings(12); star(c, cx, cy, 5 * u, 2 * u); break
    case 'circle':
      wings(9)
      c.beginPath(); c.arc(cx, cy, 3.4 * u, 0, Math.PI * 2); c.lineWidth = Math.max(0.7, 1 * u); c.strokeStyle = accent; c.stroke()
      break
    case 'cross':
      wings(10)
      c.strokeStyle = accent; c.lineWidth = Math.max(0.8, 1.1 * u)
      c.beginPath(); c.moveTo(cx - 4 * u, cy); c.lineTo(cx + 4 * u, cy); c.moveTo(cx, cy - 4 * u); c.lineTo(cx, cy + 4 * u); c.stroke()
      break
    case 'leaf':
      // Rametto: due foglie dal centro, poi i filetti.
      line(-46, -24); line(24, 46)
      for (const sd of [-1, 1]) {
        c.beginPath()
        c.moveTo(cx + sd * 3 * u, cy)
        c.quadraticCurveTo(cx + sd * 12 * u, cy - 6.5 * u, cx + sd * 21 * u, cy)
        c.quadraticCurveTo(cx + sd * 12 * u, cy + 6.5 * u, cx + sd * 3 * u, cy)
        c.fill()
      }
      c.beginPath(); c.arc(cx, cy, 1.5 * u, 0, Math.PI * 2); c.fill()
      break
    case 'flourish':
      // Ricciolo simmetrico (svolazzo calligrafico) con un punto al centro.
      c.strokeStyle = accent
      c.lineWidth = Math.max(0.7, 0.9 * u)
      for (const sd of [-1, 1]) {
        c.beginPath()
        c.moveTo(cx + sd * 4 * u, cy)
        c.bezierCurveTo(cx + sd * 14 * u, cy - 9 * u, cx + sd * 24 * u, cy + 8 * u, cx + sd * 34 * u, cy)
        c.bezierCurveTo(cx + sd * 40 * u, cy - 5 * u, cx + sd * 44 * u, cy - 1 * u, cx + sd * 40 * u, cy + 2.5 * u)
        c.stroke()
      }
      c.beginPath(); c.arc(cx, cy, 1.7 * u, 0, Math.PI * 2); c.fill()
      break
    case 'asterism':
      for (const [dx, dy] of [[0, -3.4], [-4.2, 3], [4.2, 3]]) star(c, cx + dx * u, cy + dy * u, 2.7 * u, 1.1 * u)
      break
    case 'diamond':
      wings(9); diamond(c, cx, cy, 3.2 * u)
      break
    case 'bolt': {
      // Saetta inclinata tra i filetti.
      wings(9)
      const P: [number, number][] = [[2.6, -7], [-3.6, 1], [-0.2, 1], [-2.6, 7], [3.6, -1.6], [0.2, -1.6]]
      c.beginPath()
      P.forEach(([x, y], i) => (i ? c.lineTo(cx + x * u, cy + y * u) : c.moveTo(cx + x * u, cy + y * u)))
      c.closePath(); c.fill()
      break
    }
    case 'none': break
  }
}

/** Luminosità relativa (0 nero – 1 bianco) di un colore #rrggbb. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16)
  return (0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255
}

