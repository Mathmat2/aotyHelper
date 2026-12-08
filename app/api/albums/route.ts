import { LastClient } from '@musicorum/lastfm'
import { LastfmUserTopAlbum } from '@musicorum/lastfm/dist/types/packages/user';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { LASTFM_API_KEY } from '@/lib/lastfm';
import { isPeriod, periodBounds } from '@/lib/period';
import { NextRequest, NextResponse } from 'next/server';

const api_key = LASTFM_API_KEY;

// Database paths - now in public/data directory
const ALBUMS_DB_PATH = path.join(process.cwd(), 'public', 'data', 'albums.db');
const EPS_DB_PATH = path.join(process.cwd(), 'public', 'data', 'ep.db');

interface AlbumRecord {
    album_name: string;
    artist: string;
}

type MatchConfidence = 'exact' | 'normalized' | 'fuzzy';

// Common re-release/edition qualifiers that show up in parentheses/brackets
// (or after a dash) on one side of a match but not the other, e.g.
// "Discovery" (AOTY) vs "Discovery (20th Anniversary Edition)" (Last.fm).
const EDITION_KEYWORDS = 'deluxe|super\\s*deluxe|remaster(?:ed)?|re-?record(?:ed)?|anniversary|expanded|special|bonus\\s*tracks?|reissue|re-?issue|repack(?:aged)?|limited|extended|complete|collectors?|platinum|legacy|definitive|ultimate|redux|revisited|tour|international';
const EDITION_SUFFIX_IN_BRACKETS = new RegExp(`\\s*[\\(\\[][^\\)\\]]*\\b(?:${EDITION_KEYWORDS})\\b[^\\)\\]]*[\\)\\]]\\s*$`, 'i');
const EDITION_SUFFIX_AFTER_DASH = new RegExp(`\\s*[-–—:]\\s*(?:${EDITION_KEYWORDS})(?:\\s+(?:edition|version))?\\s*$`, 'i');

// Last.fm often labels releases "Title - EP" / "Title - Single"; AOTY doesn't.
const RELEASE_FORMAT_SUFFIX = /\s*(?:[-–—]\s*(?:ep|single)|[\(\[]\s*(?:ep|single)\s*[\)\]])\s*$/i;

/**
 * Normalize an album title for comparison: lowercase, strip diacritics, and
 * repeatedly strip trailing edition/re-release qualifiers so "Album (Deluxe
 * Edition)" and "Album" normalize to the same string.
 */
function normalizeTitle(title: string): string {
    let t = title
        .toLowerCase()
        .normalize('NFKD')
        .replace(/\p{Diacritic}/gu, '')
        .trim();

    let prev: string;
    do {
        prev = t;
        t = t.replace(EDITION_SUFFIX_IN_BRACKETS, '').trim();
        t = t.replace(EDITION_SUFFIX_AFTER_DASH, '').trim();
        t = t.replace(RELEASE_FORMAT_SUFFIX, '').trim();
    } while (t !== prev);

    return t.replace(/\s+/g, ' ').trim();
}

function tokenize(title: string): string[] {
    return title
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean);
}

const ROMAN_NUMERAL_RE = /^(i{1,3}|iv|v|vi{1,3}|ix|x{1,3}|xi{1,3}|xiv|xv|xvi{1,3}|xix|xx)$/i;

/**
 * Extract a trailing sequel/volume index from a title's tokens (e.g. the
 * "iv" in "mariachi el bronx iv", or the "2" in "chapter 2") so distinct
 * numbered installments can be told apart even when the rest of the title is
 * identical. A bare 4-digit year (e.g. "...2020") is deliberately excluded —
 * that reads as a reissue year, not a sequel index.
 */
function extractNumberingToken(tokens: string[]): string | null {
    if (tokens.length === 0) return null;
    const last = tokens[tokens.length - 1];

    if (/^\d+$/.test(last)) {
        const n = parseInt(last, 10);
        // Small integers read as a sequel/volume/part index (e.g. "Chapter 2",
        // "Vol 3"). Anything else — a calendar year, an anniversary number
        // like "25" or "30th" — reads as an edition/reissue marker instead,
        // so it isn't treated as a distinguishing index here.
        if (n >= 1 && n <= 20) return String(n);
        return null;
    }
    if (ROMAN_NUMERAL_RE.test(last)) return last.toLowerCase();
    return null;
}

/**
 * Token-overlap (Dice coefficient) similarity between two already-normalized
 * titles. Token-based rather than character-based so that e.g. "Album I" vs
 * "Album II" (genuinely different albums) score low, while word-order/typo
 * variants of the same title score high.
 */
function titleSimilarity(a: string, b: string): number {
    const tokensA = tokenize(a);
    const tokensB = tokenize(b);
    const setA = new Set(tokensA);
    const setB = new Set(tokensB);
    if (setA.size === 0 || setB.size === 0) return 0;

    // Different (or one-sided) sequel/volume numbering always means a
    // different release, regardless of how similar the rest of the title
    // is — e.g. a short base title plus one appended roman numeral can
    // otherwise still clear a high overlap threshold.
    if (extractNumberingToken(tokensA) !== extractNumberingToken(tokensB)) return 0;

    let intersection = 0;
    for (const t of setA) {
        if (setB.has(t)) intersection++;
    }
    return (2 * intersection) / (setA.size + setB.size);
}

const FUZZY_MATCH_THRESHOLD = 0.8;
// Minimum score gap required over the next-best same-artist candidate before
// a fuzzy match is accepted; too close a tie means the title is genuinely
// ambiguous between two different albums, not confidently one of them.
const FUZZY_AMBIGUITY_MARGIN = 0.1;

// Separators that join collaborating artists ("A & B", "A, B", "A feat. B").
// Deliberately excludes "and"/"with"/"/", which are too often part of a real
// band name. The full name is always tried first, so splitting only adds
// fallback candidates.
const ARTIST_SEPARATORS = /\s+&\s+|\s*,\s+|\s+[x×]\s+|\s+(?:feat\.?|ft\.?|featuring|vs\.?)\s+/i;

// AOTY writes non-Latin names as "青葉市子 [Ichiko Aoba]" or
// "アダンの風 [Windswept Adan]", while Last.fm uses one or the other. Returns the
// name plus both halves. Only splits when the first half has non-Latin letters,
// so "Title [Live]" isn't turned into "Live".
function nameAliases(name: string): string[] {
    const m = name.match(/^(.*?)\s*\[([^\[\]]+)\]\s*$/);
    if (!m || !/(?!\p{Script=Latin})\p{L}/u.test(m[1])) return [name];
    return [name, m[1], m[2]];
}

// Compare artists on letters and digits only, so "BIG|BRAVE", "Big Brave" and
// "Fontaines D.C." / "Fontaines DC" line up. Names made only of symbols
// ("!!!") fall back to the lowercased text.
function normalizeArtist(name: string): string {
    const base = name.toLowerCase().normalize('NFKD').replace(/\p{Diacritic}/gu, '');
    return base.replace(/[^\p{L}\p{N}]+/gu, '') || base.trim();
}

function artistParts(name: string): string[] {
    const parts = name.split(ARTIST_SEPARATORS).map(normalizeArtist).filter(p => p.length > 1);
    return parts.length > 1 ? parts : [];
}

// Order-independent key for a collaboration, so "A & B" meets "B & A".
function collabKey(name: string): string | null {
    const parts = artistParts(name);
    return parts.length > 1 ? [...parts].sort().join('|') : null;
}

interface AotyIndex {
    // normalized full artist name -> that artist's rows
    full: Map<string, AlbumRecord[]>;
    // normalized single collaborator name -> rows of collaborations they appear in
    parts: Map<string, AlbumRecord[]>;
}

// The AOTY DBs are static files that only change when the scraper syncs them,
// so one in-memory index per (file, year) serves every request until then.
const indexCache = new Map<string, { mtimeMs: number; index: AotyIndex }>();

/**
 * Index every AOTY row of a DB (optionally restricted to a release year or decade) by
 * artist, under both the full artist string and each collaborator in it.
 * Indexing both sides is what lets "By Storm & Injury Reserve" (Last.fm) meet
 * "By Storm" (AOTY), and the reverse.
 */
function getAotyIndex(dbPath: string, year: string | null): AotyIndex {
    const mtimeMs = fs.statSync(dbPath).mtimeMs;
    const cacheKey = `${dbPath}|${year ?? ''}`;
    const cached = indexCache.get(cacheKey);
    if (cached && cached.mtimeMs === mtimeMs) return cached.index;

    const db = new Database(dbPath, { readonly: true });
    const index: AotyIndex = { full: new Map(), parts: new Map() };
    try {
        const bounds = periodBounds(year);
        const rows = (bounds
            ? db.prepare('SELECT album_name, artist FROM albums WHERE release_date >= ? AND release_date < ?').all(...bounds)
            : db.prepare('SELECT album_name, artist FROM albums').all()) as AlbumRecord[];
        const add = (map: Map<string, AlbumRecord[]>, key: string, row: AlbumRecord) => {
            const list = map.get(key);
            if (list) list.push(row); else map.set(key, [row]);
        };
        for (const row of rows) {
            for (const alias of nameAliases(row.artist)) add(index.full, normalizeArtist(alias), row);
            const collab = collabKey(row.artist);
            if (collab) add(index.full, collab, row);
            for (const part of row.artist.split(ARTIST_SEPARATORS).length > 1 ? row.artist.split(ARTIST_SEPARATORS) : []) {
                for (const alias of nameAliases(part)) add(index.parts, normalizeArtist(alias), row);
            }
        }
    } finally {
        db.close();
    }
    indexCache.set(cacheKey, { mtimeMs, index });
    return index;
}

interface MatchResult {
    matchedType: 'lp' | 'ep';
    matchConfidence: MatchConfidence;
    aotyTitle: string;
    aotyKey: string;       // identifies the matched AOTY row, for de-duplication
    viaArtistVariant: boolean;
}

type Candidate = { type: 'lp' | 'ep'; row: AlbumRecord };

/**
 * Best title match for a Last.fm album among already-selected candidate rows:
 * exact title first, then a re-release/edition-suffix-normalized match, then a
 * conservative fuzzy fallback. Earlier candidates win ties (LPs before EPs).
 */
function matchTitle(album: LastfmUserTopAlbum, candidates: Candidate[]): (Candidate & { confidence: MatchConfidence }) | null {
    if (candidates.length === 0) return null;

    const lastfmTitleLower = album.name.toLowerCase();
    const exact = candidates.find(c => nameAliases(c.row.album_name).some(t => t.toLowerCase() === lastfmTitleLower));
    if (exact) return { ...exact, confidence: 'exact' };

    const normalizedLastfm = normalizeTitle(album.name);
    const normalized = candidates.find(c => nameAliases(c.row.album_name).some(t => normalizeTitle(t) === normalizedLastfm));
    if (normalized) return { ...normalized, confidence: 'normalized' };

    // Conservative fuzzy fallback: token-overlap must clear a high bar, so
    // genuinely different albums by the same artist (sequels, numbered
    // volumes, etc.) don't get matched to each other.
    const scored = candidates
        .map(c => ({ ...c, score: titleSimilarity(normalizedLastfm, normalizeTitle(c.row.album_name)) }))
        .sort((a, b) => b.score - a.score);

    const [top, runnerUp] = scored;
    if (top && top.score >= FUZZY_MATCH_THRESHOLD) {
        // If a second candidate from the same artist scores nearly as well,
        // there's no confident way to tell which one the Last.fm title
        // actually refers to, e.g. an artist with several similarly-worded
        // albums. Skip rather than guess.
        const ambiguous = runnerUp && (top.score - runnerUp.score) < FUZZY_AMBIGUITY_MARGIN;
        if (!ambiguous) return { ...top, confidence: 'fuzzy' };
    }

    return null;
}

/**
 * Find the AOTY match for a Last.fm album. Rows whose artist equals the Last.fm
 * artist are tried first; only if none match does it fall back to collaboration
 * variants ("By Storm & Injury Reserve" on Last.fm vs "By Storm" on AOTY, or
 * the reverse). Those artist-variant matches are never reported as exact, so
 * the UI flags them for a second look.
 */
function findMatch(
    album: LastfmUserTopAlbum,
    lp: AotyIndex,
    ep: AotyIndex,
    includeEPs: boolean
): MatchResult | null {
    const key = normalizeArtist(album.artist.name);
    const parts = artistParts(album.artist.name);

    const collect = (pick: (index: AotyIndex) => AlbumRecord[]): Candidate[] => {
        const seen = new Set<AlbumRecord>();
        const out: Candidate[] = [];
        for (const [type, index] of [['lp', lp], ...(includeEPs ? [['ep', ep]] : [])] as ['lp' | 'ep', AotyIndex][]) {
            for (const row of pick(index)) {
                if (!seen.has(row)) {
                    seen.add(row);
                    out.push({ type, row });
                }
            }
        }
        return out;
    };

    const collab = collabKey(album.artist.name);
    const sameArtist = matchTitle(album, collect(index => [
        ...(index.full.get(key) ?? []),
        ...(collab ? index.full.get(collab) ?? [] : []), // same collaborators, other order
    ]));
    if (sameArtist) {
        return {
            matchedType: sameArtist.type,
            matchConfidence: sameArtist.confidence,
            aotyTitle: sameArtist.row.album_name,
            aotyKey: `${sameArtist.type}|${sameArtist.row.artist}|${sameArtist.row.album_name}`,
            viaArtistVariant: false,
        };
    }

    const variant = matchTitle(album, collect(index => [
        ...parts.flatMap(part => index.full.get(part) ?? []), // AOTY lists only one of the collaborators
        ...(index.parts.get(key) ?? []),                      // AOTY lists a collaboration including this artist
    ]));
    if (variant) {
        return {
            matchedType: variant.type,
            matchConfidence: variant.confidence === 'exact' ? 'normalized' : variant.confidence,
            aotyTitle: `${variant.row.album_name} (${variant.row.artist})`,
            aotyKey: `${variant.type}|${variant.row.artist}|${variant.row.album_name}`,
            viaArtistVariant: true,
        };
    }

    return null;
}

const MAX_PAGES = 20; // 1000 albums per page; Last.fm libraries can run past 10k albums
const PAGE_BATCH_SIZE = 7;

// Downloading a library takes most of a request, so keep it for a while:
// switching year or decade then only has to redo the matching.
const LIBRARY_TTL_MS = 10 * 60 * 1000;
const MAX_CACHED_LIBRARIES = 20;
const libraryCache = new Map<string, { at: number; library: Promise<LastfmUserTopAlbum[]> }>();

async function fetchLibrary(username: string, onIncomplete: () => void): Promise<LastfmUserTopAlbum[]> {
    const client = new LastClient(api_key);
    const firstPage = await client.user.getTopAlbumsPaginated(username, {
        period: "overall",
        limit: 1000,
        page: 1
    });
    const albums: LastfmUserTopAlbum[] = [...firstPage.getPage(1)];
    const totalPages = Math.min(firstPage.totalPages, MAX_PAGES);

    // Last.fm sometimes answers a page with nearly every cover blank
    const lostCovers = (page: LastfmUserTopAlbum[]) =>
        page.filter(a => !a.images?.[a.images.length - 1]?.url).length > page.length * 0.8;

    // Helper for safe fetching with retry
    const fetchPageSafe = async (page: number, retries = 3): Promise<LastfmUserTopAlbum[]> => {
        try {
            const result = await firstPage.fetchPage(page);
            // One more try; the browser looks up whatever is still missing
            if (retries === 3 && lostCovers(result)) return fetchPageSafe(page, retries - 1);
            return result;
        } catch (err) {
            if (retries > 0) {
                // Wait 1s before retry
                await new Promise(resolve => setTimeout(resolve, 1000));
                return fetchPageSafe(page, retries - 1);
            }
            console.error(`Failed to fetch page ${page} after retries:`, err);
            onIncomplete();
            return [];
        }
    };

    for (let start = 2; start <= totalPages; start += PAGE_BATCH_SIZE) {
        const count = Math.min(PAGE_BATCH_SIZE, totalPages - start + 1);
        const pages = await Promise.all(Array.from({ length: count }, (_, i) => fetchPageSafe(start + i)));
        for (const page of pages) albums.push(...page);
    }
    return albums;
}

function getLibrary(username: string): Promise<LastfmUserTopAlbum[]> {
    const key = username.toLowerCase();
    const now = Date.now();
    for (const [k, entry] of libraryCache) {
        if (now - entry.at >= LIBRARY_TTL_MS) libraryCache.delete(k);
    }
    const cached = libraryCache.get(key);
    if (cached) return cached.library;

    // Cache the promise, so simultaneous requests share one download. A failed
    // or partial download is dropped so that the next request tries again.
    let incomplete = false;
    const drop = () => {
        if (libraryCache.get(key)?.library === library) libraryCache.delete(key);
    };
    const library: Promise<LastfmUserTopAlbum[]> = fetchLibrary(username, () => { incomplete = true; })
        .then(albums => {
            if (incomplete) drop();
            return albums;
        }, err => {
            drop();
            throw err;
        });
    if (libraryCache.size >= MAX_CACHED_LIBRARIES) {
        libraryCache.delete(libraryCache.keys().next().value!);
    }
    libraryCache.set(key, { at: now, library });
    return library;
}

async function getAlbumsData(username: string, includeEPs: boolean, year: string | null) {
    const result: any[] = [];
    // Last.fm lists each single with its featured artists as a separate album
    // ("Joji & Yeat - X", "Joji & Don Toliver - X"), which would all match the
    // same AOTY release. Track them so only one entry per release is kept.
    const variantMeta = new Map<any, { aotyKey: string; rank: number }>();
    const exactKeys = new Set<string>();

    // Helper to process a batch of albums
    const processBatch = (albums: LastfmUserTopAlbum[]) => {
        if (albums.length === 0) return;

        const lpIndex = getAotyIndex(ALBUMS_DB_PATH, year);
        const epIndex = includeEPs ? getAotyIndex(EPS_DB_PATH, year) : lpIndex;

        for (const album of albums) {
            const match = findMatch(album, lpIndex, epIndex, includeEPs);

            if (match) {
                const entry = {
                    name: album.name,
                    artist: { name: album.artist.name },
                    // Keep only the largest image to save bandwidth
                    images: album.images && album.images.length > 0 ? [album.images[album.images.length - 1]] : [],
                    matchedType: match.matchedType,
                    matchConfidence: match.matchConfidence,
                    // Only include the AOTY-side title when it actually differs
                    // from the Last.fm one, so the UI can show what it matched to.
                    ...(match.matchConfidence !== 'exact' ? { aotyTitle: match.aotyTitle } : {}),
                };
                if (match.viaArtistVariant) {
                    variantMeta.set(entry, { aotyKey: match.aotyKey, rank: album.rank });
                } else {
                    exactKeys.add(match.aotyKey);
                }
                result.push(entry);
            }
        }
    };

    processBatch(await getLibrary(username));

    // Drop artist-variant matches whose release is already matched directly,
    // and keep only the best-ranked of the rest per release.
    const bestVariantRank = new Map<string, number>();
    for (const { aotyKey, rank } of variantMeta.values()) {
        bestVariantRank.set(aotyKey, Math.min(rank, bestVariantRank.get(aotyKey) ?? Infinity));
    }
    return result.filter(entry => {
        const meta = variantMeta.get(entry);
        if (!meta) return true;
        return !exactKeys.has(meta.aotyKey) && bestVariantRank.get(meta.aotyKey) === meta.rank;
    });
}

export async function GET(request: NextRequest) {
    try {
        const searchParams = request.nextUrl.searchParams;
        const username = searchParams.get('username');

        if (!username) {
            return NextResponse.json(
                { error: 'Username is required' },
                { status: 400 }
            );
        }

        const includeEPs = searchParams.get('includeEPs') === 'true';
        const year = searchParams.get('year');
        if (year && !isPeriod(year)) {
            return NextResponse.json({ error: 'Invalid year' }, { status: 400 });
        }

        const albums = await getAlbumsData(username, includeEPs, year);

        return NextResponse.json({ albums }, { status: 200 });
    } catch (error) {
        console.error('Error fetching albums:', error);
        return NextResponse.json(
            { error: 'Failed to fetch albums' },
            { status: 500 }
        );
    }
}
