/**
 * Provider embeds: which URLs are a provider's player, and the frame the
 * player is loaded in once the reader presses its card (`rich-embeds.ts`).
 *
 * A provider is plain data and two pure functions: `match` reads what the
 * card shows (an id, a label) out of the URL alone, and `src` builds the
 * player's address from that. Neither may fetch anything: the card is drawn
 * from the URL as written, and nothing is asked of the provider until the
 * press (no thumbnail, no oEmbed). A host passes its own list
 * (`createEditor({ embeds: { providers } })`): fewer, more, or none.
 */

/** What a provider read out of a URL: enough to draw its card and build
 *  its player's address, without asking the provider anything. */
export interface EmbedMatch {
    /** The item's id on the provider (a video's, a pen's, a track's path). */
    id: string
    /** What the card names it by; `id` when not given. */
    label?: string
    /** What a later link-preview interface may fill in (stream E's
     *  `linkPreview`); the card shows them when they are there. */
    title?: string
    image?: string
    /** Anything else `src` needs (a start time, an unlisted video's hash). */
    [key: string]: unknown
}

/** A provider whose URLs show as its player, behind a card. */
export interface EmbedProvider {
    /** Its name, as the card shows it ("YouTube"). */
    name: string
    /** The parts of `url` the card and the player need, or null when the
     *  URL is not one of this provider's players. Pure: no request. */
    match(url: URL): EmbedMatch | null
    /** The player's address for a match: what the iframe loads once the
     *  card is pressed (or the tab opens, `opensInTab`). `context` is the
     *  note's theme at the press, for a player that takes colours. */
    src(match: EmbedMatch, context?: EmbedContext): string
    /** Pressed, open `src` in a new tab rather than a frame in the note:
     *  for what cannot be framed safely (a PDF from anywhere: its server
     *  may answer HTML) or would be a whole page (a Bandcamp album's). */
    opensInTab?: boolean | ((match: EmbedMatch) => boolean)
    /** The iframe's `sandbox` tokens; null for no sandbox at all (a PDF:
     *  Chromium will not show one in a sandboxed frame). Default:
     *  `allow-scripts allow-same-origin allow-presentation`. */
    sandbox?: string | null
    /** The iframe's `allow` (permissions policy): fullscreen, autoplay. */
    allow?: string
    /** The iframe's `referrerpolicy`; `no-referrer` by default. */
    referrerPolicy?: ReferrerPolicy
    /** The player's shape: width over height (16 / 9), or a fixed height
     *  in pixels across the column (`{ height: 166 }`); either may depend
     *  on the match (a playlist is taller than a track). */
    aspect?: number | { height: number } | ((match: EmbedMatch) => number | { height: number })
}

/** The note's theme when a card is pressed: colours as six hex digits
 *  (no `#`), for players that take them in their URL. */
export interface EmbedContext {
    dark: boolean
    colors: { background: string; text: string; accent: string }
}

/** Whether a match opens in a tab rather than a frame. */
export function opensInTab(provider: EmbedProvider, match: EmbedMatch): boolean {
    return typeof provider.opensInTab === 'function' ? provider.opensInTab(match) : !!provider.opensInTab
}

/** The sandbox a provider gets when it names none. */
export const DEFAULT_SANDBOX = 'allow-scripts allow-same-origin allow-presentation'

/** The first provider that knows `href`, with what it read; null for a
 *  URL no provider knows (or one that does not parse). */
export function matchProvider(providers: readonly EmbedProvider[], href: string): { provider: EmbedProvider; match: EmbedMatch } | null {
    let url: URL
    try {
        url = new URL(href)
    } catch {
        return null
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    for (const provider of providers) {
        const match = provider.match(url)
        if (match) return { provider, match }
    }
    return null
}

/** The player's shape for a match. */
export function aspectOf(provider: EmbedProvider, match: EmbedMatch): number | { height: number } {
    const aspect = typeof provider.aspect === 'function' ? provider.aspect(match) : provider.aspect
    return aspect ?? 16 / 9
}

// ==============================================================================
// The built-in providers
// ==============================================================================

/** `www.youtube.com`, `youtube.com`, `m.youtube.com`, `music.youtube.com`. */
const host = (url: URL) => url.hostname.toLowerCase().replace(/^(www|m)\./, '')

/** A start time as YouTube writes it (`90`, `90s`, `1m30s`, `1h2m3s`), in seconds. */
function seconds(t: string | null): number | null {
    if (!t) return null
    if (/^\d+s?$/.test(t)) return Number.parseInt(t, 10)
    const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(t)
    if (!m || !t) return null
    return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)
}

const YOUTUBE_ID = /^[\w-]{6,}$/

/**
 * YouTube: `watch?v=`, `youtu.be/`, `shorts/`, `embed/`, `live/`. The
 * player is the privacy-enhanced one (`youtube-nocookie.com`). It sends the
 * page's origin as referrer: YouTube's player refuses to play (error 153)
 * for an embed that sends none.
 */
export const youtube: EmbedProvider = {
    name: 'YouTube',
    match(url) {
        const h = host(url)
        let id: string | null = null
        let shorts = false
        if (h === 'youtu.be') id = url.pathname.slice(1).split('/')[0] ?? null
        else if (h === 'youtube.com' || h === 'music.youtube.com' || h === 'youtube-nocookie.com') {
            const [first, second] = url.pathname.split('/').filter(Boolean)
            if (first === 'watch') id = url.searchParams.get('v')
            else if (first === 'shorts' || first === 'embed' || first === 'live') {
                id = second ?? null
                shorts = first === 'shorts'
            }
        }
        if (!id || !YOUTUBE_ID.test(id)) return null
        const start = seconds(url.searchParams.get('t') ?? url.searchParams.get('start'))
        return { id, shorts, ...(start ? { start, label: `${id} at ${Math.floor(start / 60)}:${String(start % 60).padStart(2, '0')}` } : {}) }
    },
    src(match) {
        const params = new URLSearchParams({ autoplay: '1' })
        if (typeof match.start === 'number') params.set('start', String(match.start))
        return `https://www.youtube-nocookie.com/embed/${encodeURIComponent(match.id)}?${params}`
    },
    sandbox: 'allow-scripts allow-same-origin allow-presentation allow-popups',
    allow: 'autoplay; encrypted-media; picture-in-picture; fullscreen',
    referrerPolicy: 'strict-origin-when-cross-origin',
    aspect: (match) => (match.shorts ? 9 / 16 : 16 / 9),
}

/** Vimeo: `vimeo.com/123`, an unlisted `vimeo.com/123/abcdef`, a channel's
 *  or group's video, `player.vimeo.com/video/123`. With `dnt=1`: no
 *  tracking by the player. */
export const vimeo: EmbedProvider = {
    name: 'Vimeo',
    match(url) {
        const h = host(url)
        if (h !== 'vimeo.com' && h !== 'player.vimeo.com') return null
        const parts = url.pathname.split('/').filter(Boolean)
        const at = parts.findIndex((p) => /^\d+$/.test(p))
        if (at < 0) return null
        if (h === 'player.vimeo.com' && parts[0] !== 'video') return null
        const hash = parts[at + 1] && /^[0-9a-f]{6,}$/i.test(parts[at + 1]) ? parts[at + 1] : url.searchParams.get('h')
        return { id: parts[at], ...(hash ? { hash } : {}) }
    },
    src(match) {
        const params = new URLSearchParams({ dnt: '1', autoplay: '1' })
        if (typeof match.hash === 'string') params.set('h', match.hash)
        return `https://player.vimeo.com/video/${encodeURIComponent(match.id)}?${params}`
    },
    sandbox: 'allow-scripts allow-same-origin allow-presentation allow-popups',
    allow: 'autoplay; fullscreen; picture-in-picture',
}

/** The paths of soundcloud.com that are not someone's track or set. */
const SOUNDCLOUD_RESERVED = new Set(['discover', 'stream', 'search', 'upload', 'you', 'pages', 'charts', 'mobile', 'settings', 'messages', 'notifications', 'terms-of-use', 'imprint', 'jobs', 'people', 'tags', 'popular'])

/** SoundCloud: a track (`soundcloud.com/artist/track`) or a set
 *  (`…/artist/sets/name`). The widget takes the page's URL itself. */
export const soundcloud: EmbedProvider = {
    name: 'SoundCloud',
    match(url) {
        const h = host(url)
        if (h !== 'soundcloud.com') return null
        const parts = url.pathname.split('/').filter(Boolean)
        if (parts.length < 2 || SOUNDCLOUD_RESERVED.has(parts[0])) return null
        const set = parts[1] === 'sets' && parts.length === 3
        if (!set && parts.length !== 2) return null
        if (!set && ['likes', 'tracks', 'albums', 'sets', 'reposts', 'followers', 'following', 'popular-tracks'].includes(parts[1])) return null
        const path = parts.join('/')
        return { id: path, set, label: set ? `${parts[0]} · ${parts[2]}` : `${parts[0]} · ${parts[1]}` }
    },
    src(match) {
        const params = new URLSearchParams({ url: `https://soundcloud.com/${match.id}`, auto_play: 'true', visual: 'false', show_comments: 'false' })
        return `https://w.soundcloud.com/player/?${params}`
    },
    sandbox: 'allow-scripts allow-same-origin allow-popups',
    allow: 'autoplay',
    aspect: (match) => ({ height: match.set ? 450 : 166 }),
}

/**
 * Bandcamp. Its player (`bandcamp.com/EmbeddedPlayer/album=…`) wants the
 * item's number, which an album or track page's URL does not hold (only
 * the page itself does, and reading it would be a request before the
 * press, from a page that does not answer a browser's cross-origin read):
 *
 * - the player's own URL (Share → Embed on Bandcamp gives it) on its own
 *   line is that player, the horizontal one, in the note's colours;
 * - an album or track page (`artist.bandcamp.com/album/name`) shows its
 *   card, and the press opens the page in a tab. A host that can read the
 *   page's number (a link-preview service) can pass a provider of its own
 *   that builds the player instead.
 */
export const bandcamp: EmbedProvider = {
    name: 'Bandcamp',
    match(url) {
        const h = url.hostname.toLowerCase()
        if (h === 'bandcamp.com' || h === 'www.bandcamp.com') {
            const m = /^\/EmbeddedPlayer\/(?:v=2\/)?(album|track)=(\d+)/.exec(url.pathname)
            return m ? { id: m[2], kind: m[1], player: true, label: `${m[1]} ${m[2]}` } : null
        }
        if (!h.endsWith('.bandcamp.com')) return null
        const m = /^\/(album|track)\/([\w-]+)\/?$/.exec(url.pathname)
        if (!m) return null
        const artist = h.slice(0, -'.bandcamp.com'.length)
        return { id: `${artist}/${m[1]}/${m[2]}`, kind: m[1], page: url.href, label: `${artist} · ${m[2].replace(/-/g, ' ')}` }
    },
    src(match, context) {
        if (!match.player) return String(match.page)
        // The horizontal player (small artwork beside the controls), which
        // fits the column at any width; the square one grows as tall as wide.
        const bg = context?.colors.background ?? 'ffffff'
        const link = context?.colors.accent ?? '0687f5'
        return `https://bandcamp.com/EmbeddedPlayer/${match.kind}=${encodeURIComponent(match.id)}/size=large/bgcol=${bg}/linkcol=${link}/artwork=small/tracklist=false/transparent=true/`
    },
    opensInTab: (match) => !match.player,
    sandbox: 'allow-scripts allow-same-origin allow-popups',
    allow: 'autoplay',
    aspect: { height: 120 },
}

/** CodePen: a pen (`codepen.io/user/pen/abcDEF`, a team's
 *  `codepen.io/team/name/pen/abcDEF`, its `full`, `details`
 *  or `embed` views), shown as the result with the code a tab away. */
export const codepen: EmbedProvider = {
    name: 'CodePen',
    match(url) {
        if (host(url) !== 'codepen.io') return null
        // A person's pen (`/user/pen/id`) or a team's (`/team/name/pen/id`).
        const m = /^\/((?:team\/)?[\w-]+)\/(?:pen|full|details|embed(?:\/preview)?)\/(\w+)\/?$/.exec(url.pathname)
        return m ? { id: m[2], user: m[1], label: `${m[1].replace(/^team\//, '')} · ${m[2]}` } : null
    },
    src(match) {
        const user = String(match.user).split('/').map(encodeURIComponent).join('/')
        return `https://codepen.io/${user}/embed/${encodeURIComponent(match.id)}?default-tab=result`
    },
    sandbox: 'allow-scripts allow-same-origin allow-popups allow-forms allow-modals',
    allow: 'fullscreen',
    aspect: { height: 420 },
}

/**
 * A PDF on the web (`https://…/paper.pdf`): a card that opens it in a tab.
 * Not framed in the note: the browser's viewer needs a frame without a
 * sandbox (Chromium shows no PDF in a sandboxed one), and the server may
 * answer the URL with HTML, which would then run unsandboxed.
 */
export const pdf: EmbedProvider = {
    name: 'PDF',
    match(url) {
        if (!/\.pdf$/i.test(url.pathname)) return null
        const name = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf('/') + 1))
        return { id: url.href, label: `${name} · ${url.hostname}` }
    },
    src: (match) => match.id,
    opensInTab: true,
}

/** The providers an editor knows unless the host says otherwise. */
export const DEFAULT_EMBED_PROVIDERS: readonly EmbedProvider[] = [youtube, vimeo, soundcloud, bandcamp, codepen, pdf]
