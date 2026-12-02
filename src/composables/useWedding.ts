import { ref, computed, onMounted } from 'vue'
import { resolveSlug, getHome, submitUcapan } from '../lib/api'
import { dateLocale } from '../lib/format'

/** True when the admin set the invitation language to English (`wedding.lang`). */
export const isEnglishLang = (lang?: string | null) => dateLocale(lang) === 'en-GB'

/** The guest-name fallback in both languages, so callers can tell "no real name" apart. */
export const GUEST_PLACEHOLDERS = ['Nama Tamu', 'Guest Name']

const state = ref<{
  loading: boolean
  error: string | null
  data: any | null
}>({
  loading: true,
  error: null,
  data: null,
})

const cleanFont = (value: string) => value.replace(/''/g, "'").replace(/"/g, "'").replace(/\+/g, ' ')

function injectCustomFont(family: string, url: string) {
  const clean = family.replace(/['"]/g, '').replace(/\+/g, ' ').trim()
  const id = `custom-font-${clean.replace(/\s+/g, '-')}`
  if (!clean || document.getElementById(id)) return
  if (url.includes('fonts.googleapis.com')) {
    const link = document.createElement('link')
    link.id = id
    link.rel = 'stylesheet'
    link.href = url
    document.head.appendChild(link)
  } else {
    const style = document.createElement('style')
    style.id = id
    style.textContent = `@font-face { font-family: '${clean}'; src: url('${url}'); font-display: swap; }`
    document.head.appendChild(style)
  }
}

let appliedOverrideVars = new Set<string>()

function applyTheme(themeData: any, weddingData: any) {
  const cfg = themeData?.theme_config
  let override = weddingData?.theme_override
  if (typeof override === 'string') {
    try {
      override = JSON.parse(override)
    } catch {
      override = {}
    }
  }
  override = override || {}

  const root = document.documentElement
  const colors = { ...(cfg?.colors || {}), ...(override?.colors || {}) }
  const fonts = { ...(cfg?.fonts || {}), ...(override?.fonts || {}) }

  // Map Colors
  if (colors.primary) root.style.setProperty('--maroon-title', colors.primary)
  if (colors.secondary) root.style.setProperty('--maroon-text', colors.secondary)
  if (colors.accent) root.style.setProperty('--gold', colors.accent)
  if (colors.bg_body) root.style.setProperty('--bg-body', colors.bg_body)
  if (colors.brown_deep) root.style.setProperty('--brown-deep', colors.brown_deep)
  if (colors.brown_title) root.style.setProperty('--brown-title', colors.brown_title)
  if (colors.brown_mid) root.style.setProperty('--brown-mid', colors.brown_mid)
  if (colors.brown_soft) root.style.setProperty('--brown-soft', colors.brown_soft)
  if (colors.olive) root.style.setProperty('--olive', colors.olive)
  if (colors.paper) root.style.setProperty('--paper', colors.paper)

  // Map Fonts
  if (fonts.script) root.style.setProperty('--font-script', fonts.script)
  if (fonts.serif) root.style.setProperty('--font-serif', fonts.serif)
  if (fonts.serif_alt) root.style.setProperty('--font-serif-alt', fonts.serif_alt)
  if (fonts.serif_bold) root.style.setProperty('--font-serif-bold', fonts.serif_bold)
  const nameFont = fonts.name || fonts.caps || fonts.headline
  if (nameFont) {
    const cleanName = String(nameFont).replace(/Playfair Display SC/g, 'Playfair')
    root.style.setProperty('--font-name', cleanName)
    root.style.setProperty('--font-caps', cleanName)
  }
  if (fonts.hand) root.style.setProperty('--font-hand', fonts.hand)
  if (fonts.sans || fonts.body) root.style.setProperty('--font-sans', fonts.sans || fonts.body)
  if (fonts.arabic) root.style.setProperty('--font-arabic', fonts.arabic)
  if (fonts.quran) root.style.setProperty('--font-quran', fonts.quran)
  if (fonts.eyebrow) root.style.setProperty('--font-eyebrow', fonts.eyebrow)
  if (fonts.serif_soft) root.style.setProperty('--font-serif-soft', fonts.serif_soft)
  if (fonts.guest) root.style.setProperty('--font-guest', fonts.guest)
  if (fonts.quote) root.style.setProperty('--font-quote', fonts.quote)
  if (fonts.thanks) root.style.setProperty('--font-thanks', fonts.thanks)

  // Dynamic Google Font loader if custom font URL is provided
  if (override?.google_fonts_url) {
    const linkId = 'custom-theme-google-font'
    let link = document.getElementById(linkId) as HTMLLinkElement
    if (!link) {
      link = document.createElement('link')
      link.id = linkId
      link.rel = 'stylesheet'
      document.head.appendChild(link)
    }
    link.href = override.google_fonts_url
  }

  // Per-element overrides from admin-dashboard (Tema -> Style): --ov-font-*, --ov-color-*, --ov-scale-*
  const next = new Map<string, string>()
  for (const [key, value] of Object.entries(override.fonts || {})) {
    if (typeof value === 'string' && value.trim()) next.set(`--ov-font-${key}`, cleanFont(value.trim()))
  }
  for (const [key, value] of Object.entries(override.colors || {})) {
    if (typeof value === 'string' && value.trim()) next.set(`--ov-color-${key}`, value.trim())
  }
  for (const [key, value] of Object.entries(override.font_scales || {})) {
    const n = typeof value === 'number' ? value : parseFloat(value as string)
    if (Number.isFinite(n) && n > 0 && n !== 1) next.set(`--ov-scale-${key}`, String(n))
  }
  for (const name of appliedOverrideVars) if (!next.has(name)) root.style.removeProperty(name)
  for (const [name, value] of next) root.style.setProperty(name, value)
  appliedOverrideVars = new Set(next.keys())

  // Custom fonts uploaded/linked in admin-dashboard ("Font Kustom")
  for (const f of Object.values(override.fonts_custom || {}) as any[]) {
    if (f?.url && f?.family) injectCustomFont(f.family, f.url)
  }
}

/*
 * 18 components call useWedding(), and they all mount in the same tick. The old guard
 * checked `state.loading`, which is still true at that point for every one of them, so
 * all 18 fired the same getHome request. Hold the first promise instead: the other 17
 * mounts see it and skip. Only the explicit `refetch` bypasses this.
 */
let inflight: Promise<void> | null = null

function getGuestCode(): string {
  if (typeof window === 'undefined') return ''
  const searchParams = new URLSearchParams(window.location.search)
  return (
    searchParams.get('to') ||
    searchParams.get('guest') ||
    searchParams.get('c') ||
    searchParams.get('code') ||
    ''
  ).trim()
}

function isSystemGuestCode(val: string): boolean {
  if (!val) return false
  return /^[A-Za-z]{2,4}\d{2,6}$/.test(val.trim())
}

function formatDirectName(val: string): string {
  try {
    return decodeURIComponent(val.replace(/\+/g, ' ')).trim()
  } catch {
    return val.replace(/\+/g, ' ').trim()
  }
}

/** Frame 242's own sample quote -- see `demoQuote` in useWedding for when it shows. */
const DEMO_QUOTE = {
  text: 'Di antara tanda-tanda kebesaran-Nya ialah Dia menciptakan pasangan-pasangan untukmu dari jenismu sendiri agar kamu merasa tenteram kepadanya. Dia menjadikan di antaramu rasa cinta dan kasih sayang. Sesungguhnya pada yang demikian itu benar-benar terdapat tanda-tanda kebesaran Allah bagi kaum yang berpikir.',
  verse: 'QS Ar-Rum 21',
  arabic: 'وَمِنْ اٰيٰتِهٖٓ اَنْ خَلَقَ لَكُمْ مِّنْ اَنْفُسِكُمْ اَزْوَاجًا لِّتَسْكُنُوْٓا اِلَيْهَا وَجَعَلَ بَيْنَكُمْ مَّوَدَّةً وَّرَحْمَةًۗ اِنَّ فِيْ ذٰلِكَ لَاٰيٰتٍ لِّقَوْمٍ يَّتَفَكَّرُوْنَ',
}

/** theme_override travels as an object from getHome and as a string from the admin. */
function parseOverride(raw: any): Record<string, any> {
  if (!raw) return {}
  if (typeof raw === 'object') return raw
  try {
    return JSON.parse(raw)
  } catch {
    return {}
  }
}

/*
 * "Mode Imajinasi", realtime. The admin dashboard posts its UNSAVED draft into this
 * iframe on every keystroke and slider drag (QINVI_PREVIEW_UPDATE), so the invitation
 * restyles while the form is being edited instead of only after a save.
 *
 * What arrives is kept here, not only pushed into `state`: the first getHome can land
 * after the first preview message (the dashboard posts one on iframe load), and plain
 * assignment would wipe the draft the admin is still dragging. Every fetch re-merges it.
 */
let previewWedding: Record<string, any> | null = null
let previewTheme: any = null
let refetchFromPreview: (() => Promise<void>) | null = null

function withPreview(data: any) {
  if (!previewWedding && !previewTheme) return data
  return {
    ...(data || {}),
    wedding: {
      ...(data?.wedding || {}),
      ...(previewWedding || {}),
      theme_override: {
        ...parseOverride(data?.wedding?.theme_override),
        ...parseOverride(previewWedding?.theme_override),
      },
    },
    theme: previewTheme || data?.theme,
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.data?.type !== 'QINVI_PREVIEW_UPDATE') return
    const { wedding, theme, content, refetch } = event.data

    if (refetch) {
      // Saved: the API is the truth again, so the draft is dropped rather than merged.
      previewWedding = null
      previewTheme = null
      inflight = null
      refetchFromPreview?.()
      return
    }

    if (wedding) {
      const incoming = { ...wedding, theme_override: parseOverride(wedding.theme_override) }
      previewWedding = {
        ...(previewWedding || {}),
        ...incoming,
        // Each tab sends only the keys it owns, so overrides accumulate instead of swapping.
        theme_override: {
          ...parseOverride(previewWedding?.theme_override),
          ...incoming.theme_override,
        },
      }
    }
    if (theme) previewTheme = theme

    if (content && state.value.data) {
      const data = state.value.data
      state.value.data = data.content
        ? { ...data, content: { ...data.content, ...content } }
        : { ...data, ...content }
    }

    state.value.data = withPreview(state.value.data || {})
    applyTheme(state.value.data?.theme, state.value.data?.wedding)
  })
}

export function useWedding() {
  const slug = ref(resolveSlug())
  const guestCode = ref(getGuestCode())

  async function fetchWeddingData() {
    state.value.loading = true
    state.value.error = null
    try {
      const data = await getHome(slug.value, guestCode.value)
      if (data?.wedding && typeof data.wedding.theme_override === 'string') {
        try {
          data.wedding.theme_override = JSON.parse(data.wedding.theme_override)
        } catch (e) {
          console.error('Failed to parse theme_override string:', e)
        }
      }
      state.value.data = withPreview(data)
      const merged = state.value.data
      if (merged?.theme || merged?.wedding) {
        applyTheme(merged.theme, merged.wedding)
      }
      const en = isEnglishLang(data?.wedding?.lang)
      document.documentElement.lang = en ? 'en' : 'id'
      if (data?.wedding?.title) {
        document.title = `${data.wedding.title} - ${en ? 'Wedding Invitation' : 'Undangan Pernikahan'}`
      }
    } catch (err: any) {
      console.error('Failed to load wedding data:', err)
      state.value.error = err.message
    } finally {
      state.value.loading = false
    }
  }

  refetchFromPreview = fetchWeddingData

  onMounted(() => {
    if (state.value.data) return
    inflight ??= fetchWeddingData().finally(() => {
      inflight = null
    })
  })

  const wedding = computed(() => state.value.data?.wedding ?? null)
  const theme = computed(() => state.value.data?.theme ?? null)
  const guest = computed(() => state.value.data?.guest ?? null)
  /** 'indonesia' | 'english' from the admin's general settings; drives date wording and UI copy. */
  const lang = computed<string | null>(() => wedding.value?.lang ?? null)
  const isEn = computed(() => isEnglishLang(lang.value))
  /** Fixed theme copy in the invitation's language: Indonesian unless the admin chose English. */
  const tx = (id: string, en: string) => (isEn.value ? en : id)

  const themeOverride = computed(() => {
    const raw = wedding.value?.theme_override
    if (!raw) return {}
    if (typeof raw === 'object') return raw
    try {
      return JSON.parse(raw)
    } catch {
      return {}
    }
  })

  const content = computed(() => state.value.data?.content ?? state.value.data ?? null)
  const pengantin = computed(() => content.value?.pengantin ?? [])
  const acara = computed(() => content.value?.acara ?? [])
  const gallery = computed(() => content.value?.gallery ?? [])
  const gift = computed(() => content.value?.rekening ?? content.value?.gift ?? [])
  const wishes = computed(() => content.value?.ucapan ?? content.value?.wishes ?? [])

  function putWishes(list: any[]) {
    const data = state.value.data
    state.value.data = data.content
      ? { ...data, content: { ...data.content, ucapan: list } }
      : { ...data, ucapan: list }
  }

  async function sendWish(body: { guest_name: string; message: string }): Promise<any> {
    const res = await submitUcapan(slug.value, body)
    if (!state.value.data) return res

    const list = Array.isArray(res) ? res : Array.isArray(res?.data) ? res.data : null
    if (list) {
      putWishes(list)
      return res
    }

    const row =
      res?.data && typeof res.data === 'object' && !Array.isArray(res.data)
        ? res.data
        : { id: `local-${Date.now()}`, ...body, created_at: new Date().toISOString() }
    putWishes([row, ...(Array.isArray(wishes.value) ? wishes.value : [])])
    return res
  }

  const isGroomFirst = computed(() => {
    if (themeOverride.value?.order_groom_first !== undefined) {
      const val = themeOverride.value.order_groom_first
      return val !== false && val !== 'false' && val !== 0
    }
    if (!wedding.value) return true
    const val = wedding.value.order_groom_first
    return val !== false && val !== 'false' && val !== 0
  })

  const groom = computed(() => {
    return (
      pengantin.value.find(
        (p: any) => p.type?.toLowerCase() === 'groom' || p.type?.toLowerCase() === 'pria',
      ) ??
      (isGroomFirst.value ? pengantin.value[0] : pengantin.value[1]) ??
      null
    )
  })

  const bride = computed(() => {
    return (
      pengantin.value.find(
        (p: any) => p.type?.toLowerCase() === 'bride' || p.type?.toLowerCase() === 'wanita',
      ) ??
      (isGroomFirst.value ? pengantin.value[1] : pengantin.value[0]) ??
      null
    )
  })

  /*
   * The design's sample quote is only for a render with no wedding at all (local dev,
   * API unreachable). A loaded wedding whose quote fields are blank shows nothing --
   * an invitation must not quote a verse the couple never chose. Blank while loading
   * too, so the desktop column doesn't flash Ar-Rum 21 before the real data lands.
   */
  const demoQuote = computed(() => !state.value.loading && !wedding.value)

  /*
   * Same rule as demoQuote: the sample "Antonio & Allysa" name is only for a render
   * with no wedding at all. While the real wedding is still loading this stays blank,
   * so the cover doesn't flash the sample couple before the actual names land.
   */
  const coupleNickname = computed(() => {
    if (groom.value?.name && bride.value?.name) {
      const gName = (groom.value as any)?.nickname?.trim() || groom.value.name.trim().split(' ')[0]
      const bName = (bride.value as any)?.nickname?.trim() || bride.value.name.trim().split(' ')[0]
      return isGroomFirst.value ? `${gName} & ${bName}` : `${bName} & ${gName}`
    }
    if (wedding.value?.title) return wedding.value.title
    if (!demoQuote.value) return ''
    return isGroomFirst.value ? 'Antonio & Allysa' : 'Allysa & Antonio'
  })

  /*
   * The quote is stored in up to three places: `words.quote_*` (admin form, AI
   * autofill), `quote.*` (seeds, older saves) and a flat `quote_*`. The first one that
   * is SET wins, even when it is an empty string -- chaining with `||` let a cleared
   * `words.quote_text` fall through to a stale `quote.text`, so the verse could never
   * be removed.
   */
  function quoteField(wordKey: string, quoteKey: string, demo: string): string {
    const o = themeOverride.value as any
    for (const v of [o?.words?.[wordKey], o?.quote?.[quoteKey], o?.[wordKey]]) {
      if (typeof v === 'string') return v.trim()
    }
    return demoQuote.value ? demo : ''
  }

  const quoteText = computed(() => quoteField('quote_text', 'text', DEMO_QUOTE.text))
  const quoteVerse = computed(() => quoteField('quote_verse', 'verse', DEMO_QUOTE.verse))
  const quoteArabic = computed(() => quoteField('quote_arabic', 'arabic', DEMO_QUOTE.arabic))

  /*
   * Akad takes acara[0], Resepsi acara[1]. A wedding with a single event gets a
   * single card; with no wedding loaded yet both stay, matching the design.
   */
  const hasSecondEvent = computed(() => (!state.value.loading && !wedding.value) || acara.value.length > 1)

  /*
   * Controlled from admin-dashboard (Tema → Kata-kata → Tampilkan Bagian RSVP).
   * Shown by default unless explicitly switched off (`show_rsvp: false`).
   */
  const showRsvp = computed(() => {
    const o = themeOverride.value as any
    const val = o?.words?.show_rsvp ?? o?.show_rsvp
    return val !== false && val !== 'false' && val !== 0
  })

  const invitePhoto = computed(
    () =>
      (themeOverride.value?.images?.foto_mempelai_setelah_buka as string) ||
      (themeOverride.value?.backgrounds?.cover as string) ||
      (wedding.value?.image_cover as string) ||
      (wedding.value?.image_bg1 as string) ||
      null,
  )

  const spousePhoto = computed(
    () =>
      (wedding.value?.image_spouse as string) ||
      (themeOverride.value?.images?.foto_mempelai_setelah_buka as string) ||
      invitePhoto.value,
  )

  const fotoMempelaiTransform = computed(() => {
    const t = (themeOverride.value as any)?.foto_mempelai_transform
    return {
      scale: typeof t?.scale === 'number' ? t.scale : 1,
      x: typeof t?.x === 'number' ? t.x : 50,
      y: typeof t?.y === 'number' ? t.y : 50,
    }
  })

  /*
   * "Pengaturan Zoom & Posisi Foto Mempelai (Dinamis)" in the admin writes one entry per
   * person: foto_wanita_transform and foto_pria_transform. The portrait plates in
   * BrideSection/GroomSection read these. An unset entry is 1 / 50 / 50, which is exactly
   * the framing the design ships with, so an unconfigured invitation is unchanged.
   */
  const personTransform = (t: any) => ({
    scale: typeof t?.scale === 'number' ? t.scale : 1,
    x: typeof t?.x === 'number' ? t.x : 50,
    y: typeof t?.y === 'number' ? t.y : 50,
  })

  const brideTransform = computed(() =>
    personTransform((themeOverride.value as any)?.foto_wanita_transform),
  )
  const groomTransform = computed(() =>
    personTransform((themeOverride.value as any)?.foto_pria_transform),
  )

  const spousePhotoTransform = computed(() => {
    const t = (themeOverride.value as any)?.spouse_photo_transform
    return {
      scale: typeof t?.scale === 'number' ? t.scale : 1,
      x: typeof t?.x === 'number' ? t.x : 50,
      y: typeof t?.y === 'number' ? t.y : 50,
    }
  })

  const activeSpousePhotoTransform = computed(() => {
    if (wedding.value?.image_spouse) {
      return spousePhotoTransform.value
    }
    return fotoMempelaiTransform.value
  })

  const guestName = computed(() => {
    if (guest.value?.guest_name) return guest.value.guest_name
    if (guest.value?.name) return guest.value.name

    const placeholder = tx('Nama Tamu', 'Guest Name')
    const rawParam = guestCode.value.trim()
    if (!rawParam) return placeholder

    if (isSystemGuestCode(rawParam)) {
      return placeholder
    }

    return formatDirectName(rawParam) || placeholder
  })

  const videoPrewed = computed(() => {
    const override = themeOverride.value as any
    return (
      override?.words?.video_prewed ||
      override?.video_prewed ||
      ''
    )
  })

  const countdownDate = computed(() => {
    const w = wedding.value as any
    const t = themeOverride.value as any

    return (
      t?.TanggalCountdown ||
      t?.words?.TanggalCountdown ||
      t?.countdown_date ||
      t?.words?.countdown_date ||
      w?.TanggalCountdown ||
      w?.countdown_date ||
      null
    )
  })

  return {
    slug,
    guestCode,
    guestName,
    loading: computed(() => state.value.loading),
    error: computed(() => state.value.error),
    wedding,
    lang,
    isEn,
    tx,
    videoPrewed,
    theme,
    themeOverride,
    guest,
    pengantin,
    acara,
    gallery,
    gift,
    wishes,
    sendWish,
    groom,
    bride,
    isGroomFirst,
    invitePhoto,
    spousePhoto,
    fotoMempelaiTransform,
    brideTransform,
    groomTransform,
    spousePhotoTransform,
    activeSpousePhotoTransform,
    coupleNickname,
    quoteText,
    quoteVerse,
    quoteArabic,
    countdownDate,
    hasSecondEvent,
    showRsvp,
    refetch: fetchWeddingData,
  }
}
