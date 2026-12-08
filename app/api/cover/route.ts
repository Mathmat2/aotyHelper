// Finds the cover of one album, for releases added by hand
import { findCovers } from '@/lib/lastfmCovers';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(request: NextRequest) {
    const artist = request.nextUrl.searchParams.get('artist');
    const album = request.nextUrl.searchParams.get('album');
    if (!artist || !album || artist.length > 300 || album.length > 300) {
        return NextResponse.json({ error: 'artist and album are required' }, { status: 400 });
    }
    const [url] = await findCovers([{ artist, album_name: album }]);
    return NextResponse.json({ url });
}
