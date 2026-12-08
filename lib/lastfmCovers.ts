// Cover art from Last.fm, for albums that don't come from a Last.fm library.
import { LASTFM_API_KEY } from './lastfm';

// Last.fm asks for no more than about five requests a second
const PARALLEL = 5;

// Answers are kept while the server runs, "no cover" included
const cache = new Map<string, string | null>();

// AOTY writes "Native [Romanized]" names and joins collaborators; Last.fm may
// know the album under one part only.
function variants(name: string): string[] {
    const m = name.match(/^(.*?)\s*\[([^\[\]]+)\]\s*$/);
    return m ? [m[1], m[2]] : [name];
}

async function getInfo(artist: string, album: string): Promise<string | null> {
    const params = new URLSearchParams({
        method: 'album.getinfo', api_key: LASTFM_API_KEY, artist, album, autocorrect: '1', format: 'json',
    });
    const res = await fetch(`https://ws.audioscrobbler.com/2.0/?${params}`, { signal: AbortSignal.timeout(8000) });
    const data = await res.json();
    // Error 6 means "no such album"; anything else is worth retrying later
    if (data.error === 6) return null;
    if (data.error || !data.album) throw new Error(data.message ?? `Last.fm ${res.status}`);
    const images = (data.album.image ?? []) as { '#text': string }[];
    return images.map(i => i['#text']).filter(Boolean).pop() ?? null;
}

async function findCover(artist: string, album: string): Promise<string | null> {
    const key = `${artist}\n${album}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;

    const artists = variants(artist);
    const first = artist.split(/\s+&\s+|\s*,\s+/)[0];
    if (first !== artist) artists.push(...variants(first));
    try {
        let url: string | null = null;
        for (const a of artists) {
            for (const title of variants(album)) {
                url = await getInfo(a, title);
                if (url) break;
            }
            if (url) break;
        }
        cache.set(key, url);
        return url;
    } catch {
        return null; // not cached, so the next request tries again
    }
}

export async function findCovers(albums: { artist: string; album_name: string }[]): Promise<(string | null)[]> {
    const covers = new Array<string | null>(albums.length).fill(null);
    let next = 0;
    await Promise.all(Array.from({ length: PARALLEL }, async () => {
        while (next < albums.length) {
            const i = next++;
            covers[i] = await findCover(albums[i].artist, albums[i].album_name);
        }
    }));
    return covers;
}
