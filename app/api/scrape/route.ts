import { NextRequest, NextResponse } from 'next/server';
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';

// Receives pages scraped by the browser extension (see /extension) and stores
// them in the scraper DBs, mirroring aotyScrapper/aoty_scrapper_common.py.
// The scraper DBs are the source of truth; "sync" copies them to public/data,
// which is where the app reads from.
export const runtime = 'nodejs';

// This route writes to the databases, so it only answers on localhost: on a
// deployed site (any other Host) it returns 404, as if it didn't exist.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function hostname(host: string | null) {
    return host ? host.replace(/:\d+$/, '').toLowerCase() : '';
}

function isLocalRequest(req: NextRequest) {
    if (!LOCAL_HOSTS.has(hostname(req.headers.get('host')))) return false;
    // A request from a web page must come from a local page; only the browser
    // extension (moz-/chrome-extension:// origin) may call from elsewhere.
    const origin = req.headers.get('origin');
    if (!origin || origin === 'null') return true;
    try {
        const url = new URL(origin);
        return url.protocol === 'moz-extension:' || url.protocol === 'chrome-extension:'
            || LOCAL_HOSTS.has(url.hostname);
    } catch {
        return false;
    }
}

// Only echo back the (already validated) caller's origin instead of '*'.
function corsHeaders(req: NextRequest) {
    return {
        'Access-Control-Allow-Origin': req.headers.get('origin') ?? 'null',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Allow-Private-Network': 'true',
        'Vary': 'Origin',
    };
}

const notFound = () => new NextResponse(null, { status: 404 });

export function OPTIONS(req: NextRequest) {
    if (!isLocalRequest(req)) return notFound();
    return new NextResponse(null, { status: 204, headers: corsHeaders(req) });
}

const MONTHS = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
];
const TYPES = ['lp', 'ep'] as const;
type ScrapeType = (typeof TYPES)[number];

// Pages of each year's popularity ranking to keep; progress is recorded in
// scraped_months under this name.
const POPULAR_PAGES = 5;
const POPULAR = 'popularity';

const DB_FILE: Record<ScrapeType, string> = { lp: 'albums.db', ep: 'ep.db' };
const SOURCE_DIR = path.join(process.cwd(), 'aotyScrapper');
const PUBLIC_DIR = path.join(process.cwd(), 'public', 'data');

function openDb(type: ScrapeType) {
    const file = path.join(SOURCE_DIR, DB_FILE[type]);
    // Only public/data is committed, so a fresh clone starts from that copy.
    const published = path.join(PUBLIC_DIR, DB_FILE[type]);
    if (!fs.existsSync(file) && fs.existsSync(published)) fs.copyFileSync(published, file);
    const db = new Database(file);
    db.exec(`
        CREATE TABLE IF NOT EXISTS albums (
            release_date TEXT NOT NULL,
            artist TEXT NOT NULL,
            album_name TEXT NOT NULL,
            PRIMARY KEY (release_date, artist, album_name)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS popularity (
            year INTEGER NOT NULL,
            page INTEGER NOT NULL,
            position INTEGER NOT NULL,
            artist TEXT NOT NULL,
            album_name TEXT NOT NULL,
            image_url TEXT,
            ratings INTEGER,
            PRIMARY KEY (year, page, position)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS scraped_months (
            year INTEGER NOT NULL,
            month TEXT NOT NULL,
            last_page INTEGER NOT NULL DEFAULT 0,
            completed INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (year, month)
        );
    `);
    return db;
}

// A month can't gain releases once it's fully in the past; the current month
// keeps changing, so it is never marked complete.
function isMonthFinal(year: number, month: string, now = new Date()) {
    if (year < now.getFullYear()) return true;
    return year === now.getFullYear() && MONTHS.indexOf(month) + 1 < now.getMonth() + 1;
}

const FIRST_YEAR = 2000;

// How much of each year is already scraped, for the extension's year picker
function yearStatus(now: Date) {
    const years = Array.from({ length: now.getFullYear() - FIRST_YEAR + 1 }, (_, i) => {
        const year = now.getFullYear() - i;
        // 12 months for albums and for EPs; fewer so far this year
        const total = TYPES.length * (year === now.getFullYear() ? now.getMonth() : 12);
        return { year, done: 0, total, ranked: true };
    });
    for (const type of TYPES) {
        const db = openDb(type);
        try {
            const months = db.prepare(
                `SELECT year, COUNT(*) AS n FROM scraped_months WHERE completed = 1 AND month != ? GROUP BY year`
            ).all(POPULAR) as { year: number; n: number }[];
            const ranked = new Set((db.prepare('SELECT DISTINCT year FROM popularity').all() as { year: number }[]).map(r => r.year));
            for (const y of years) {
                y.done += months.find(m => m.year === y.year)?.n ?? 0;
                if (!ranked.has(y.year)) y.ranked = false;
            }
        } finally {
            db.close();
        }
    }
    return years;
}

export async function GET(req: NextRequest) {
    if (!isLocalRequest(req)) return notFound();
    const json = (data: unknown, init?: ResponseInit) =>
        NextResponse.json(data, { ...init, headers: corsHeaders(req) });
    const now = new Date();
    const params = req.nextUrl.searchParams;
    if (params.has('status')) return json(yearStatus(now));
    const years = (params.get('years') ?? String(now.getFullYear()))
        .split(',').map(Number).filter(y => Number.isInteger(y) && y <= now.getFullYear());
    const types = (params.get('types') ?? 'lp,ep')
        .split(',').filter((t): t is ScrapeType => (TYPES as readonly string[]).includes(t));

    const plan: { type: ScrapeType; year: number; month: string; startPage: number; maxPages?: number }[] = [];
    for (const type of types) {
        const db = openDb(type);
        try {
            const get = db.prepare('SELECT last_page, completed FROM scraped_months WHERE year = ? AND month = ?');
            for (const year of years) {
                // First, as it's quick. A past year's ranking is fetched once;
                // the current year's is refreshed on every run.
                const ranked = get.get(year, POPULAR) as { completed: number } | undefined;
                if (!ranked?.completed) {
                    plan.push({ type, year, month: POPULAR, startPage: 1, maxPages: POPULAR_PAGES });
                }
                const monthCount = year === now.getFullYear() ? now.getMonth() + 1 : 12;
                for (const month of MONTHS.slice(0, monthCount)) {
                    const p = get.get(year, month) as { last_page: number; completed: number } | undefined;
                    if (p?.completed) continue;
                    plan.push({ type, year, month, startPage: p && p.last_page > 0 ? p.last_page + 1 : 1 });
                }
            }
        } finally {
            db.close();
        }
    }
    return json(plan);
}

interface ScrapedAlbum {
    album_name: string;
    artist: string;
    image_url?: string | null;
    ratings?: number | null;
}

// Replaces one page of a year's ranking
function storePopular(type: ScrapeType, year: number, page: number, albums: ScrapedAlbum[], done: boolean) {
    const db = openDb(type);
    try {
        db.transaction(() => {
            if (albums.length > 0) {
                db.prepare('DELETE FROM popularity WHERE year = ? AND page = ?').run(year, page);
                const insert = db.prepare('INSERT INTO popularity VALUES (?, ?, ?, ?, ?, ?, ?)');
                albums.forEach((a, i) =>
                    insert.run(year, page, i, a.artist, a.album_name, a.image_url ?? null, a.ratings ?? null));
            }
            if (done && year < new Date().getFullYear()) {
                db.prepare(`
                    INSERT INTO scraped_months (year, month, last_page, completed) VALUES (?, ?, 0, 1)
                    ON CONFLICT(year, month) DO UPDATE SET completed = 1
                `).run(year, POPULAR);
            }
        })();
    } finally {
        db.close();
    }
}

export async function POST(req: NextRequest) {
    if (!isLocalRequest(req)) return notFound();
    const json = (data: unknown, init?: ResponseInit) =>
        NextResponse.json(data, { ...init, headers: corsHeaders(req) });
    const body = await req.json();

    if (body.sync) {
        for (const type of TYPES) {
            const tmp = path.join(PUBLIC_DIR, `${DB_FILE[type]}.tmp`);
            // VACUUM INTO writes a compacted copy; it refuses an existing file.
            fs.rmSync(tmp, { force: true });
            const db = openDb(type);
            try {
                db.prepare('VACUUM INTO ?').run(tmp);
            } finally {
                db.close();
            }
            fs.renameSync(tmp, path.join(PUBLIC_DIR, DB_FILE[type]));
        }
        return json({ ok: true });
    }

    const type = body.type as ScrapeType;
    const year = Number(body.year);
    const month = String(body.month);
    const page = Number(body.page);
    if (!(TYPES as readonly string[]).includes(type) || !Number.isInteger(year)
        || !(MONTHS.includes(month) || month === POPULAR) || !Number.isInteger(page) || !Array.isArray(body.albums)) {
        return json({ error: 'bad request' }, { status: 400 });
    }

    if (month === POPULAR) {
        storePopular(type, year, page, body.albums, !!body.end || page >= POPULAR_PAGES);
        return json({ ok: true });
    }

    const releaseDate = `${year}-${String(MONTHS.indexOf(month) + 1).padStart(2, '0')}`;
    const db = openDb(type);
    try {
        db.transaction(() => {
            const insert = db.prepare(
                'INSERT OR IGNORE INTO albums (album_name, artist, release_date) VALUES (?, ?, ?)');
            for (const a of body.albums as { album_name: string; artist: string }[]) {
                insert.run(a.album_name, a.artist, releaseDate);
            }
            if (body.albums.length > 0) {
                db.prepare(`
                    INSERT INTO scraped_months (year, month, last_page, completed) VALUES (?, ?, ?, 0)
                    ON CONFLICT(year, month) DO UPDATE SET last_page = excluded.last_page
                `).run(year, month, page);
            }
            if (body.end && isMonthFinal(year, month)) {
                db.prepare(`
                    INSERT INTO scraped_months (year, month, last_page, completed) VALUES (?, ?, 0, 1)
                    ON CONFLICT(year, month) DO UPDATE SET completed = 1
                `).run(year, month);
            }
        })();
    } finally {
        db.close();
    }
    return json({ ok: true });
}
