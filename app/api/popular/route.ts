// Releases of a period in AOTY's popularity order, for use without Last.fm.
import Database from 'better-sqlite3';
import path from 'path';
import { findCovers } from '@/lib/lastfmCovers';
import { isPeriod, periodBounds } from '@/lib/period';
import { NextRequest, NextResponse } from 'next/server';

// Each one needs a cover lookup, so results come in batches
const PAGE_SIZE = 200;

interface Row {
    year: number;
    page: number;
    position: number;
    artist: string;
    album_name: string;
    ratings: number | null;
}

function read(type: 'lp' | 'ep', period: string | null) {
    const db = new Database(path.join(process.cwd(), 'public', 'data', type === 'lp' ? 'albums.db' : 'ep.db'), { readonly: true });
    try {
        // The table only exists once popularity has been scraped
        if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'popularity'").get()) return [];
        const bounds = periodBounds(period);
        const rows = (bounds
            ? db.prepare('SELECT * FROM popularity WHERE year >= ? AND year < ?').all(Number(bounds[0].slice(0, 4)), Number(bounds[1].slice(0, 4)))
            : db.prepare('SELECT * FROM popularity').all()) as Row[];
        return rows.map(row => ({ ...row, type }));
    } finally {
        db.close();
    }
}

export async function GET(request: NextRequest) {
    const period = request.nextUrl.searchParams.get('year');
    if (period && period !== 'all' && !isPeriod(period)) {
        return NextResponse.json({ error: 'Invalid year' }, { status: 400 });
    }
    const includeEPs = request.nextUrl.searchParams.get('includeEPs') === 'true';
    const offset = Math.max(0, Math.floor(Number(request.nextUrl.searchParams.get('offset')) || 0));
    const bounded = period === 'all' ? null : period;

    // Number of ratings compares across years, decades and LP/EP. Where it's
    // missing, fall back to the place on the page.
    const rows = [...read('lp', bounded), ...(includeEPs ? read('ep', bounded) : [])]
        .sort((a, b) => (b.ratings ?? -1) - (a.ratings ?? -1)
            || a.page - b.page || a.position - b.position || b.year - a.year);

    const seen = new Set<string>();
    const ranked = rows.filter(r => {
        const key = `${r.artist}\n${r.album_name}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
    const top = ranked.slice(offset, offset + PAGE_SIZE);

    const covers = await findCovers(top);
    const albums = top.map((r, i) => ({
        name: r.album_name,
        artist: { name: r.artist },
        // From Last.fm: AOTY's own covers only load on its site
        images: covers[i] ? [{ url: covers[i] }] : [],
        matchedType: r.type,
        matchConfidence: 'exact',
    }));

    return NextResponse.json({ albums, hasMore: offset + PAGE_SIZE < ranked.length });
}
