/**
 * Reads the contrast of what a page really paints (WCAG 2.x): the text colour against the background it sits on, worked out from the
 * browser's own computed styles. It runs inside the page (page.evaluate), so it needs nothing from outside: no helper may be used from
 * another file.
 *
 * How the background is found: the element's ancestors are walked from the root down, each one's background colour is laid over what is
 * below (its opacity, and that of its parents, taken into account), and each one's gradient images add one of their colour stops. A glass
 * surface or the sheen of glass is a gradient, so the result is the WORST of the stops: for every ancestor with a gradient the
 * darkest stop, the lightest stop and "none" are tried, and the lowest contrast that any combination gives is the one reported.
 * The exception is a soft light that fades to nothing (the page's lavender light, and the three aurora discs that drift behind the glass): its colour
 * is worked out where the text is (three points along it), because stacking the strongest stop of every light at one place would paint a colour that is
 * never seen. A disc that drifts is taken at the nearest it ever gets to the text (its start, the middle and the end of its 40 s drift).
 *
 * What is measured, each with the WCAG minimum it needs:
 *   text         4.5:1, or 3:1 for large text (24 px, or 18.66 px and bold)
 *   placeholder  4.5:1 (the text in an empty field)
 *   icon         3:1 for an icon that stands alone in a button or link (no words beside it) or has a role of img
 *   border       3:1 for the outline of a text field, a select and a text area (reported: a field's edge is what tells it from the page)
 * Disabled controls are not measured (WCAG leaves them out) and are counted.
 */
export type ContrastKind = 'text' | 'placeholder' | 'icon' | 'border'
export type ContrastRow = { kind: ContrastKind; sig: string; text: string; ratio: number; need: number; fg: string; bg: string; px: number; weight: number; large: boolean }
export type ContrastResult = { rows: ContrastRow[]; skipped: { disabled: number; hidden: number; clear: number }; debug?: string[] }

export function measureContrast(opts: { root?: string; debug?: string } = {}): ContrastResult {
  type RGBA = [number, number, number, number]
  const cv = document.createElement('canvas')
  cv.width = 1
  cv.height = 1
  const cx = cv.getContext('2d', { willReadFrequently: true })!
  const frac = (s: string) => (s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s))
  /** Any CSS colour as sRGB red, green, blue (0 to 255) and alpha (0 to 1). */
  const toRGBA = (css: string): RGBA => {
    const c = (css || '').trim()
    if (!c || c === 'transparent' || c === 'none') return [0, 0, 0, 0]
    let m = c.match(/^rgba?\((.+)\)$/)
    if (m) {
      const p = m[1].split(/\s*[,/]\s*|\s+/).filter(Boolean)
      return [parseFloat(p[0]), parseFloat(p[1]), parseFloat(p[2]), p[3] === undefined ? 1 : frac(p[3])]
    }
    m = c.match(/^color\(srgb\s+(.+)\)$/)
    if (m) {
      const p = m[1].split(/\s*\/\s*|\s+/).filter(Boolean)
      return [parseFloat(p[0]) * 255, parseFloat(p[1]) * 255, parseFloat(p[2]) * 255, p[3] === undefined ? 1 : frac(p[3])]
    }
    // oklab, oklch, lab and the like: the canvas resolves them; drawn over black and over white gives the colour and its alpha.
    cx.clearRect(0, 0, 1, 1)
    cx.fillStyle = '#000'
    cx.fillRect(0, 0, 1, 1)
    cx.fillStyle = c
    cx.fillRect(0, 0, 1, 1)
    const b = cx.getImageData(0, 0, 1, 1).data
    cx.fillStyle = '#fff'
    cx.fillRect(0, 0, 1, 1)
    cx.fillStyle = c
    cx.fillRect(0, 0, 1, 1)
    const w = cx.getImageData(0, 0, 1, 1).data
    const a = Math.min(1, Math.max(0, 1 - (w[0] - b[0] + (w[1] - b[1]) + (w[2] - b[2])) / (3 * 255)))
    return a < 0.004 ? [0, 0, 0, 0] : [b[0] / a, b[1] / a, b[2] / a, a]
  }
  const lin = (v: number) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  }
  const lum = (c: number[]) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
  const ratioOf = (a: number[], b: number[]) => {
    const x = lum(a)
    const y = lum(b)
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
  }
  const over = (top: RGBA, under: number[]): number[] => [top[0] * top[3] + under[0] * (1 - top[3]), top[1] * top[3] + under[1] * (1 - top[3]), top[2] * top[3] + under[2] * (1 - top[3])]
  const hex = (c: number[]) => '#' + c.slice(0, 3).map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')
  const splitTop = (s: string) => {
    const out: string[] = []
    let depth = 0
    let from = 0
    for (let i = 0; i < s.length; i++) {
      if (s[i] === '(') depth++
      else if (s[i] === ')') depth--
      else if (s[i] === ',' && depth === 0) {
        out.push(s.slice(from, i).trim())
        from = i + 1
      }
    }
    out.push(s.slice(from).trim())
    return out.filter(Boolean)
  }
  const colourRe = /(?:rgba?|color|oklab|oklch|lab|lch|hsla?)\((?:[^()]|\([^()]*\))*\)/g
  const styles = new Map<Element, CSSStyleDeclaration>()
  const cs = (el: Element) => {
    let s = styles.get(el)
    if (!s) {
      s = getComputedStyle(el)
      styles.set(el, s)
    }
    return s
  }

  type Fixed = (x: number, y: number) => RGBA
  type Layer = { base: RGBA; cols: RGBA[]; fixed: Fixed[]; who?: string }
  const opacityOf = new Map<Element, number>()
  /** The opacity an element is painted with: its own times its parents'. */
  const cumOpacity = (e: Element | null): number => {
    if (!e) return 1
    let v = opacityOf.get(e)
    if (v === undefined) {
      v = parseFloat(cs(e).opacity || '1') * cumOpacity(e.parentElement)
      opacityOf.set(e, v)
    }
    return v
  }
  const layerOf = (a: Element): Layer | null => {
    const s = cs(a)
    const cum = cumOpacity(a)
    const base = toRGBA(s.backgroundColor)
    base[3] *= cum
    const imgs = splitTop(s.backgroundImage).filter((x) => x !== 'none')
    const fixed: Fixed[] = []
    const rest: string[] = []
    for (const i of imgs) {
      const f = light(a, i, s, cum)
      if (f) fixed.push(f)
      else rest.push(i)
    }
    const cols = rest
      .flatMap((i) => i.match(colourRe) || [])
      .map(toRGBA)
      .filter((c) => c[3] > 0.004)
      .map((c) => [c[0], c[1], c[2], c[3] * cum] as RGBA)
    return base[3] > 0.004 || cols.length || fixed.length ? { base, cols, fixed, who: opts.debug ? sigOf(a).slice(0, 60) : undefined } : null
  }
  /**
   * A linear gradient with an angle (or `to top|right|bottom|left`) and any number of stops, read where the text is: the position along the gradient line
   * and the colour between the two stops around it (alpha and colour mixed the way CSS mixes them: with the colour weighted by its alpha).
   */
  const line = (a: Element, body: string, s: CSSStyleDeclaration, cum: number): Fixed | null => {
    const parts = splitTop(body)
    let deg = 180
    let from = 0
    const dir = parts[0]
    if (/^-?\d+(?:\.\d+)?deg$/.test(dir)) {
      deg = parseFloat(dir)
      from = 1
    } else if (/^to\s/.test(dir)) {
      const map: Record<string, number> = { 'to top': 0, 'to right': 90, 'to bottom': 180, 'to left': 270 }
      if (!(dir in map)) return null
      deg = map[dir]
      from = 1
    }
    const raw = parts.slice(from)
    if (raw.length < 2) return null
    const box = s.backgroundAttachment.includes('fixed') ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : a.getBoundingClientRect()
    const rad = (deg * Math.PI) / 180
    const sin = Math.sin(rad)
    const cos = Math.cos(rad)
    const lineLen = Math.abs(box.width * sin) + Math.abs(box.height * cos)
    if (!(lineLen > 0)) return null
    const stops = stopsOf(raw, lineLen)
    if (!stops) return null
    const cx = box.left + box.width / 2
    const cy = box.top + box.height / 2
    return (x, y) => at(stops, ((x - cx) * sin - (y - cy) * cos) / lineLen + 0.5, cum)
  }
  /** Colour stops ("rgb(..) 20%", "rgb(..) 0 9%", "rgb(..)") with every position as a fraction of `whole`; the ones with none are spread evenly between their neighbours. */
  const stopsOf = (raw: string[], whole: number) => {
    const stops: Array<{ c: RGBA; p: number | null }> = []
    for (const r of raw) {
      const col = r.match(colourRe)?.[0]
      if (!col) return null
      const poss = r.slice(r.indexOf(col) + col.length).trim().split(/\s+/).filter(Boolean)
      if (poss.length > 2) return null
      const ps = poss.map((pos) => (pos.endsWith('%') ? parseFloat(pos) / 100 : pos.endsWith('px') ? parseFloat(pos) / whole : pos === '0' ? 0 : NaN))
      if (ps.some(Number.isNaN)) return null
      if (!ps.length) stops.push({ c: toRGBA(col), p: null })
      for (const p of ps) stops.push({ c: toRGBA(col), p })
    }
    if (stops.length < 2) return null
    if (stops[0].p === null) stops[0].p = 0
    if (stops[stops.length - 1].p === null) stops[stops.length - 1].p = 1
    for (let i = 1; i < stops.length; i++) {
      if (stops[i].p !== null) continue
      let j = i
      while (stops[j].p === null) j++
      const lo = stops[i - 1].p as number
      const hi = stops[j].p as number
      for (let k = i; k < j; k++) stops[k].p = lo + ((hi - lo) * (k - i + 1)) / (j - i + 1)
    }
    for (let i = 1; i < stops.length; i++) stops[i].p = Math.max(stops[i].p as number, stops[i - 1].p as number)
    return stops as Array<{ c: RGBA; p: number }>
  }
  /** The colour of a gradient at `t` along it (alpha and colour mixed the way CSS mixes them: with the colour weighted by its alpha). */
  const at = (stops: Array<{ c: RGBA; p: number }>, t: number, cum: number): RGBA => {
    let i = 0
    while (i < stops.length - 1 && t > stops[i + 1].p) i++
    const lo = stops[i]
    const hi = stops[Math.min(i + 1, stops.length - 1)]
    const span = hi.p - lo.p
    const k = t <= lo.p || span <= 0 ? 0 : t >= hi.p ? 1 : (t - lo.p) / span
    const al = lo.c[3] + (hi.c[3] - lo.c[3]) * k
    if (al <= 0) return [0, 0, 0, 0]
    const w0 = lo.c[3] * (1 - k)
    const w1 = hi.c[3] * k
    const wt = w0 + w1
    return [(lo.c[0] * w0 + hi.c[0] * w1) / wt, (lo.c[1] * w0 + hi.c[1] * w1) / wt, (lo.c[2] * w0 + hi.c[2] * w1) / wt, al * cum]
  }
  /** A round or oval radial gradient of any number of stops: `circle|ellipse [size] [at x y]`, read where the text is. */
  const round = (a: Element, body: string, s: CSSStyleDeclaration, cum: number): Fixed | null => {
    const parts = splitTop(body)
    const head = parts[0].match(colourRe) ? '' : parts[0]
    const raw = parts.slice(head ? 1 : 0)
    const box = s.backgroundAttachment.includes('fixed') ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : a.getBoundingClientRect()
    const len = (v: string, whole: number) => (v.endsWith('%') ? (parseFloat(v) / 100) * whole : parseFloat(v))
    const where = head.match(/(?:^|\s)at\s+(\S+)\s+(\S+)$/)
    const size = (where ? head.slice(0, where.index) : head).trim()
    const ox = where ? box.left + len(where[1], box.width) : box.left + box.width / 2
    const oy = where ? box.top + len(where[2], box.height) : box.top + box.height / 2
    if (size && size !== 'circle' && size !== 'ellipse') return null
    // Farthest corner: a circle reaches it; an oval keeps the proportions of the box.
    const fx = Math.max(ox - box.left, box.right - ox)
    const fy = Math.max(oy - box.top, box.bottom - oy)
    const rx = size === 'ellipse' || !size ? fx * Math.SQRT2 : Math.hypot(fx, fy)
    const ry = size === 'ellipse' || !size ? fy * Math.SQRT2 : rx
    if (!(rx > 0 && ry > 0)) return null
    const stops = stopsOf(raw, rx)
    if (!stops) return null
    return (x, y) => at(stops, Math.hypot((x - ox) / rx, (y - oy) / ry), cum)
  }
  /**
   * A soft light: a radial gradient of two stops, a colour and then nothing, either `closest-side` or `<w>% <h>% at <x>% <y>%`. Its colour at a point
   * is the first colour with its alpha falling in a straight line to nothing at the second stop. One that sits in the aurora is taken at the
   * nearest point to the text of the three places it drifts through.
   */
  const light = (a: Element, img: string, s: CSSStyleDeclaration, cum: number): Fixed | null => {
    const lin = img.match(/^linear-gradient\((.*)\)$/)
    if (lin) return line(a, lin[1], s, cum)
    const m = img.match(/^radial-gradient\((.*)\)$/)
    if (!m) return null
    const parts = splitTop(m[1])
    if (parts.length !== 3) return round(a, m[1], s, cum)
    const [shape, from, to] = parts
    const c1 = toRGBA(from.match(colourRe)?.[0] || '')
    const c2 = toRGBA(to.match(colourRe)?.[0] || '')
    if (!(c1[3] > 0) || c2[3] !== 0 || /^(?:rgba?|color|oklab|oklch|lab|lch|hsla?)\([^)]*\)\s+\S/.test(from)) return round(a, m[1], s, cum)
    const end = /\s(\d+(?:\.\d+)?)%\s*$/.exec(to)
    const reach = end ? parseFloat(end[1]) / 100 : 1
    const fixedTo = s.backgroundAttachment.includes('fixed')
    const box = fixedTo ? new DOMRect(0, 0, window.innerWidth, window.innerHeight) : a.getBoundingClientRect()
    const len = (v: string, whole: number) => (v.endsWith('%') ? (parseFloat(v) / 100) * whole : parseFloat(v))
    const at = shape.match(/(?:^|\s)at\s+(\S+)\s+(\S+)$/)
    const size = (at ? shape.slice(0, at.index) : shape).trim()
    const ox = at ? box.left + len(at[1], box.width) : box.left + box.width / 2
    const oy = at ? box.top + len(at[2], box.height) : box.top + box.height / 2
    let rx = 0
    let ry = 0
    const lens = size.match(/^(\d+(?:\.\d+)?(?:px|%))(?:\s+(\d+(?:\.\d+)?(?:px|%)))?$/)
    if (size === 'closest-side' || size === 'ellipse closest-side') {
      rx = Math.min(ox - box.left, box.right - ox)
      ry = Math.min(oy - box.top, box.bottom - oy)
    } else if (size === 'circle' || size === '') {
      // A circle reaches the farthest corner.
      rx = ry = Math.max(Math.hypot(ox - box.left, oy - box.top), Math.hypot(box.right - ox, oy - box.top), Math.hypot(ox - box.left, box.bottom - oy), Math.hypot(box.right - ox, box.bottom - oy))
    } else if (lens) {
      rx = len(lens[1], box.width)
      ry = lens[2] ? len(lens[2], box.height) : rx
    } else return null
    if (!(rx > 0 && ry > 0)) return null
    const vw = window.innerWidth / 100
    const poses: Array<[number, number, number]> = a.closest('.aurora') ? [[0, 0, 1], [6 * vw, 4 * vw, 1.12], [-4 * vw, 8 * vw, 0.94]] : [[0, 0, 1]]
    return (x, y) => {
      let t = Infinity
      for (const [dx, dy, k] of poses) t = Math.min(t, Math.hypot((x - ox - dx) / (rx * k), (y - oy - dy) / (ry * k)))
      return [c1[0], c1[1], c1[2], c1[3] * cum * Math.max(0, 1 - t / reach)]
    }
  }
  /**
   * The paint under an element, from the bottom up. It is what the browser stacks at the point the text is drawn at (every element under
   * it there, with pointer events switched on for all of them, so a glow or a coloured pill behind the text that is not its parent counts too),
   * and the element's own ancestors when it cannot be found in that stack. `skipSelf` leaves out the element's own paint (the outline of a field is
   * drawn against what is around the field).
   */
  /** Where along the element the paint is read (three points in a line through its middle): set by layersFor, used by worst. */
  let samples: Array<[number, number]> = [[1, 1]]
  const layersFor = (el: Element, at?: DOMRect, skipSelf = false) => {
    let chain: Element[] = []
    samples = [[1, 1]]
    if (at) {
      let r = at
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
        el.scrollIntoView({ block: 'center', inline: 'nearest' })
        r = el.getBoundingClientRect()
      }
      let x = Math.min(window.innerWidth - 1, Math.max(1, r.left + r.width / 2))
      let y = Math.min(window.innerHeight - 1, Math.max(1, r.top + r.height / 2))
      const along = () => { samples = [0.08, 0.5, 0.92].map((f) => [Math.min(window.innerWidth - 1, Math.max(1, r.left + r.width * f)), y] as [number, number]) }
      along()
      let stack = document.elementsFromPoint(x, y)
      let i = stack.indexOf(el)
      if (i < 0 && el.isConnected) {
        // Out of sight inside something that scrolls (a long menu, a table): a person reaches it by scrolling that, so do the same and look again.
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        r = el.getBoundingClientRect()
        x = Math.min(window.innerWidth - 1, Math.max(1, r.left + r.width / 2))
        y = Math.min(window.innerHeight - 1, Math.max(1, r.top + r.height / 2))
        along()
        stack = document.elementsFromPoint(x, y)
        i = stack.indexOf(el)
      }
      if (i >= 0) {
        // The browser's hit test never names table rows and row groups (<tr>, <thead>, <tbody>), yet their backgrounds are painted: put each ancestor the stack
        // lacks back, just above the nearest ancestor it does have (the root-most first, so a row lands above its row group).
        const top = stack.slice(i)
        const missing: Element[] = []
        const holds = (a: Element) => { const b = a.getBoundingClientRect(); return b.width > 0 && b.height > 0 && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom }
        for (let a = el.parentElement; a; a = a.parentElement) if (!top.includes(a) && holds(a)) missing.unshift(a)
        for (const a of missing) {
          let p = a.parentElement
          while (p && !top.includes(p)) p = p.parentElement
          top.splice(p ? top.indexOf(p) : top.length, 0, a)
        }
        chain = top.reverse()
      }
    }
    if (!chain.length) for (let e: Element | null = el; e; e = e.parentElement) chain.unshift(e)
    // The page's own colour is painted over the whole canvas (the root's, or else the body's), whether or not the point lies inside the body's box.
    chain = ([document.documentElement, document.body] as Element[]).filter((e) => !chain.includes(e)).concat(chain)
    const layers: Layer[] = []
    for (const a of chain) {
      if (skipSelf && a === el) continue
      const l = layerOf(a)
      if (l) layers.push(l)
    }
    return { layers, cum: cumOpacity(el) }
  }
  const extremes = (cols: RGBA[]): Array<RGBA | null> => {
    if (!cols.length) return [null]
    const s = [...cols].sort((a, b) => lum(a) - lum(b))
    // A gradient whose every stop is opaque covers what is under it: "none" is not one of its possible paints.
    return cols.every((c) => c[3] >= 0.999) ? [s[0], s[s.length - 1]] : [null, s[0], s[s.length - 1]]
  }
  /** The lowest contrast `fg` has against the paint `layers` can make. */
  const worst = (layers: Layer[], fg: RGBA) => {
    const cand = layers.map((l) => extremes(l.cols))
    const total = cand.reduce((n, c) => n * c.length, 1)
    let min = Infinity
    let at: number[] = [255, 255, 255]
    for (const [px, py] of samples) {
      const lit = layers.map((l) => l.fixed.map((f) => f(px, py)))
      for (let k = 0; k < total; k++) {
        let rem = k
        let bg: number[] = [255, 255, 255]
        for (let i = 0; i < layers.length; i++) {
          const c = cand[i]
          const pick = c[rem % c.length]
          rem = Math.floor(rem / c.length)
          bg = over(layers[i].base, bg)
          // The first image of a list is the top one, so the lights go on from the last to the first.
          for (let j = lit[i].length - 1; j >= 0; j--) bg = over(lit[i][j], bg)
          if (pick) bg = over(pick, bg)
        }
        const ink = fg[3] < 0.999 ? over(fg, bg) : fg
        const r = ratioOf(ink, bg)
        if (r < min) {
          min = r
          at = bg
        }
      }
    }
    return { ratio: min, bg: at }
  }

  // Every element answers a hit test while this runs, so the stack at a point holds the pills and glows that have pointer events off.
  const allowHits = document.createElement('style')
  // Colours and positions are read as they end up: a colour still fading after a change of theme, or a panel still sliding in, would be read half way.
  allowHits.textContent = '* { pointer-events: auto !important } *, *::before, *::after { transition: none !important; animation: none !important }'
  document.head.appendChild(allowHits)
  const root: ParentNode = opts.root ? document.querySelector(opts.root) || document : document
  const rows: ContrastRow[] = []
  const dbg: string[] = []
  const skipped = { disabled: 0, hidden: 0, clear: 0 }
  const sigOf = (el: Element) => {
    const cls = typeof (el as HTMLElement).className === 'string' ? (el as HTMLElement).className : (el.getAttribute('class') || '')
    return `${el.tagName.toLowerCase()}.${cls.split(/\s+/).filter(Boolean).slice(0, 8).join('.')}`
  }
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return false
    for (let e: Element | null = el; e; e = e.parentElement) {
      const s = cs(e)
      if (s.display === 'none' || s.visibility === 'hidden' || parseFloat(s.opacity) === 0) return false
    }
    return true
  }
  const disabled = (el: Element) => !!el.closest(':disabled, [aria-disabled="true"], fieldset:disabled')
  const seen = new Set<Element>()

  // Text
  const walker = document.createTreeWalker(root instanceof Document ? document.body : (root as Node), NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement
    if (!el || seen.has(el) || !(n.textContent || '').trim()) continue
    seen.add(el)
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'OPTION'].includes(el.tagName)) continue
    const s = cs(el)
    if (!visible(el)) {
      skipped.hidden++
      continue
    }
    if (disabled(el)) {
      skipped.disabled++
      continue
    }
    // Text painted with a gradient or a clip (the page title) has no single colour to read.
    const fillCss = s.getPropertyValue('-webkit-text-fill-color') || s.color
    const fill = toRGBA(fillCss)
    if (fill[3] < 0.05) {
      skipped.clear++
      continue
    }
    const range = document.createRange()
    range.selectNodeContents(n)
    const { layers, cum } = layersFor(el, range.getClientRects()[0] || el.getBoundingClientRect())
    const px = parseFloat(s.fontSize)
    const weight = parseInt(s.fontWeight, 10) || 400
    const large = px >= 24 || (px >= 18.66 && weight >= 700)
    const w = worst(layers, [fill[0], fill[1], fill[2], fill[3] * cum])
    if (opts.debug && (n.textContent || '').includes(opts.debug)) dbg.push(`${(n.textContent || '').trim().slice(0, 30)} ${w.ratio.toFixed(2)} at ${hex(w.bg)} samples ${JSON.stringify(samples.map((p) => p.map(Math.round)))} :: ` + layers.map((l) => `[${l.who} base=${l.base.map((v) => Math.round(v * 100) / 100)} cols=${l.cols.map((c) => c.map((v) => Math.round(v))).join('|')} lights=${l.fixed.length}]`).join(' '))
    rows.push({ kind: 'text', sig: sigOf(el), text: (n.textContent || '').trim().slice(0, 48), ratio: Math.round(w.ratio * 100) / 100, need: large ? 3 : 4.5, fg: hex(fill), bg: hex(w.bg), px, weight, large })
  }

  // The text inside an empty field
  for (const el of Array.from((root as ParentNode).querySelectorAll('input[placeholder], textarea[placeholder]')) as HTMLInputElement[]) {
    if (el.value || !visible(el)) continue
    if (disabled(el)) {
      skipped.disabled++
      continue
    }
    const ph = toRGBA(getComputedStyle(el, '::placeholder').color)
    const { layers, cum } = layersFor(el, el.getBoundingClientRect())
    const w = worst(layers, [ph[0], ph[1], ph[2], ph[3] * cum])
    rows.push({ kind: 'placeholder', sig: sigOf(el), text: el.placeholder.slice(0, 48), ratio: Math.round(w.ratio * 100) / 100, need: 4.5, fg: hex(ph), bg: hex(w.bg), px: parseFloat(cs(el).fontSize), weight: 400, large: false })
  }

  // An icon that stands alone in a button or a link (nothing else tells what it is), and an icon with a role of img
  for (const svg of Array.from((root as ParentNode).querySelectorAll('svg')) as SVGElement[]) {
    const host = svg.closest('button, a, [role="button"]')
    const alone = host ? !(host.textContent || '').trim() : false
    if (!(alone || svg.getAttribute('role') === 'img') || !visible(svg)) continue
    if (disabled(svg)) {
      skipped.disabled++
      continue
    }
    const c = toRGBA(cs(svg).color)
    const { layers, cum } = layersFor(svg, svg.getBoundingClientRect())
    const w = worst(layers, [c[0], c[1], c[2], c[3] * cum])
    rows.push({ kind: 'icon', sig: sigOf(host || svg) + ' > svg', text: (host?.getAttribute('aria-label') || svg.getAttribute('aria-label') || '').slice(0, 48), ratio: Math.round(w.ratio * 100) / 100, need: 3, fg: hex(c), bg: hex(w.bg), px: 0, weight: 0, large: false })
  }

  // The outline of a field, against what is around it
  for (const el of Array.from((root as ParentNode).querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=hidden]), select, textarea')) as HTMLElement[]) {
    if (!visible(el)) continue
    if (disabled(el)) {
      skipped.disabled++
      continue
    }
    const s = cs(el)
    if (parseFloat(s.borderTopWidth) < 0.5) continue
    const edge = toRGBA(s.borderTopColor)
    const { layers } = layersFor(el, el.getBoundingClientRect(), true)
    const w = worst(layers, edge)
    rows.push({ kind: 'border', sig: sigOf(el), text: (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName).slice(0, 48), ratio: Math.round(w.ratio * 100) / 100, need: 3, fg: hex(edge), bg: hex(w.bg), px: 0, weight: 0, large: false })
  }
  allowHits.remove()
  return { rows, skipped, ...(opts.debug ? { debug: dbg } : {}) }
}
