import Database from 'better-sqlite3';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { isPeriod, periodBounds } from '@/lib/period';

const DATA_DIR = path.join(process.cwd(), 'public', 'data');
const SOURCES = [
    { type: 'lp', file: 'albums.db' },
    { type: 'ep', file: 'ep.db' },
] as const;
const MAX_RESULTS = 30;

// Searches the AOTY databases by album or artist name, restricted to a release
// year, so manually added albums are guaranteed to be real releases of that year.
export async function GET(request: NextRequest) {
    const params = request.nextUrl.searchParams;
    const q = params.get('q')?.trim() ?? '';
    const year = params.get('year');
    const includeEPs = params.get('includeEPs') === 'true';

    if (q.length < 2) return NextResponse.json({ results: [] });
    if (year && !isPeriod(year)) {
        return NextResponse.json({ error: 'invalid year' }, { status: 400 });
    }

    // Escape LIKE wildcards so the query is matched literally.
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const [from, to] = periodBounds(year) ?? [null, null];
    const results: { name: string; artist: string; year: string; type: 'lp' | 'ep' }[] = [];

    for (const { type, file } of SOURCES) {
        if (type === 'ep' && !includeEPs) continue;
        const db = new Database(path.join(DATA_DIR, file), { readonly: true });
        try {
            const rows = db.prepare(`
                SELECT album_name, artist, substr(release_date, 1, 4) AS year
                FROM albums
                WHERE (album_name LIKE @like ESCAPE '\\' OR artist LIKE @like ESCAPE '\\')
                  AND (@from IS NULL OR (release_date >= @from AND release_date < @to))
                ORDER BY release_date DESC, artist, album_name
                LIMIT ${MAX_RESULTS}
            `).all({ like, from, to }) as { album_name: string; artist: string; year: string }[];
            for (const r of rows) results.push({ name: r.album_name, artist: r.artist, year: r.year, type });
        } finally {
            db.close();
        }
    }

    return NextResponse.json({ results: results.slice(0, MAX_RESULTS) });
}
