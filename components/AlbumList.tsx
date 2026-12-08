
import { useEffect, useRef, useState } from "react";
import { useDroppable } from "@dnd-kit/core";
import DraggableAlbumCard from "./DraggableAlbumCard";
import { LastfmUserTopAlbum } from "@musicorum/lastfm/dist/types/packages/user";
import { ModeToggle } from "./mode-toggle";
import { Input } from "./ui/input";
import { Button } from "./ui/button";

interface AlbumListProps {
    albums: LastfmUserTopAlbum[];
    width?: number;
    mobileHeight?: string; // e.g. "40vh"
    isDesktop?: boolean;
    onLoadMore?: () => void; // set when there are further albums to fetch
    loadingMore?: boolean;
    // Set to look up the cover of any listed album that came without one
    onCover?: (name: string, artist: string, url: string) => void;
    // Set to make the search box cover the whole database, not just the list
    database?: { year: string; includeEPs: boolean; exclude: { name: string; artist: string }[] };
}

// Wait for a pause in typing before searching and looking up covers
const SEARCH_DELAY_MS = 600;
const SEARCH_COVERS = 4;

const albumKey = (name: string, artist: string) => `${name.toLowerCase()}\n${artist.toLowerCase()}`;

export default function AlbumList({ albums, width = 300, mobileHeight = "40vh", isDesktop = true, onLoadMore, loadingMore = false, database, onCover }: AlbumListProps) {
    const { setNodeRef } = useDroppable({
        id: 'album-list'
    });

    const [searchQuery, setSearchQuery] = useState("");
    const [visibleCount, setVisibleCount] = useState(50);

    // Database results for the typed text, tagged with the search they answer
    const [found, setFound] = useState<{ key: string; results: { name: string; artist: string; type: 'lp' | 'ep' }[] }>({ key: '', results: [] });
    const [covers, setCovers] = useState<Record<string, string | null>>({});
    const query = searchQuery.trim();
    const searching = !!database && query.length >= 2;
    const searchKey = searching ? JSON.stringify([query, database.year, database.includeEPs]) : '';

    useEffect(() => {
        if (!searchKey) return;
        const [q, year, includeEPs] = JSON.parse(searchKey);
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            try {
                const params = new URLSearchParams({ q, includeEPs: String(includeEPs) });
                if (year !== 'all') params.set('year', year);
                const res = await fetch(`/api/albums/search?${params}`, { signal: controller.signal });
                const data = res.ok ? await res.json() : { results: [] };
                setFound({ key: searchKey, results: data.results });
            } catch {
                // replaced by a newer search, or the request failed
            }
        }, SEARCH_DELAY_MS);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [searchKey]);

    const matches = albums.filter((album) => {
        if (!searchQuery) return true;
        const text = searchQuery.toLowerCase();
        return (
            album.name.toLowerCase().includes(text) ||
            album.artist.name.toLowerCase().includes(text)
        );
    });

    // Loaded albums come first (they're the popular ones), then the rest of the
    // database, leaving out what is already listed or on the grid.
    let filteredAlbums = matches;
    const resultsReady = searching && found.key === searchKey;
    if (resultsReady) {
        const seen = new Set([
            ...albums.map(a => albumKey(a.name, a.artist.name)),
            ...database.exclude.map(a => albumKey(a.name, a.artist)),
        ]);
        const others = found.results.filter(r => {
            const key = albumKey(r.name, r.artist);
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        }).map(r => {
            const url = covers[albumKey(r.name, r.artist)];
            return {
                name: r.name,
                artist: { name: r.artist },
                images: url ? [{ url }] : [],
                matchedType: r.type,
                matchConfidence: 'exact',
            } as unknown as LastfmUserTopAlbum;
        });
        filteredAlbums = [...matches, ...others];
    }

    // Look up covers for the first few database results only
    const wanted = JSON.stringify(!resultsReady ? [] : filteredAlbums.slice(matches.length, matches.length + SEARCH_COVERS)
        .filter(a => covers[albumKey(a.name, a.artist.name)] === undefined)
        .map(a => [a.name, a.artist.name]));

    // Covers already asked for, so one still loading isn't requested again
    const requested = useRef(new Set<string>());
    useEffect(() => {
        for (const [name, artist] of JSON.parse(wanted) as [string, string][]) {
            const key = albumKey(name, artist);
            if (requested.current.has(key)) continue;
            requested.current.add(key);
            fetch(`/api/cover?${new URLSearchParams({ artist, album: name })}`)
                .then(res => res.ok ? res.json() : { url: null })
                .then(data => setCovers(prev => ({ ...prev, [key]: data.url })))
                .catch(() => requested.current.delete(key)); // may be retried
        }
    }, [wanted]);

    const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
        const { scrollTop, clientHeight, scrollHeight } = e.currentTarget;
        if (scrollHeight - scrollTop <= clientHeight * 1.5) {
            setVisibleCount(prev => Math.min(prev + 50, filteredAlbums.length));
        }
    };

    const visibleAlbums = filteredAlbums.slice(0, visibleCount);

    // Only the albums on screen, as the list grows by scrolling
    const missing = JSON.stringify(!onCover ? [] : visibleAlbums
        .filter(a => !a.images?.[a.images.length - 1]?.url)
        .map(a => [a.name, a.artist.name]));
    const lookedUp = useRef(new Set<string>());
    useEffect(() => {
        const queue = (JSON.parse(missing) as [string, string][])
            .filter(([name, artist]) => !lookedUp.current.has(albumKey(name, artist)));
        queue.forEach(([name, artist]) => lookedUp.current.add(albumKey(name, artist)));
        // A few at a time, to stay within Last.fm's request limit
        const worker = async () => {
            for (let next = queue.shift(); next; next = queue.shift()) {
                const [name, artist] = next;
                try {
                    const res = await fetch(`/api/cover?${new URLSearchParams({ artist, album: name })}`);
                    const url = res.ok ? (await res.json()).url : null;
                    if (url) onCover?.(name, artist, url);
                } catch {
                    lookedUp.current.delete(albumKey(name, artist)); // may be retried
                }
            }
        };
        for (let i = 0; i < 4; i++) worker();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [missing]);

    return (
        <div
            className="w-full md:h-full border-t md:border-t-0 md:border-l border-border flex flex-col bg-background flex-shrink-0 transition-opacity duration-0 ease-linear"
            style={{
                width: isDesktop ? width : '100%',
                height: isDesktop ? '100%' : mobileHeight
            }}
        >
            <div className="p-4 border-b border-border space-y-4">
                <div className="flex items-center justify-between">
                    <div>
                        <h2 className="font-semibold">Available Albums</h2>
                        <p className="text-xs text-muted-foreground">Drag to the grid</p>
                    </div>
                    <ModeToggle />
                </div>
                <Input
                    placeholder="Search albums..."
                    value={searchQuery}
                    onChange={(e) => {
                        setSearchQuery(e.target.value);
                        setVisibleCount(50); // Reset visible count on search
                    }}
                />
            </div>
            <div
                ref={setNodeRef}
                className="flex-1 overflow-y-auto p-4 grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] content-start gap-2"
                onScroll={handleScroll}
            >
                {visibleAlbums.map((album, index) => (
                    <DraggableAlbumCard
                        key={`${album.name}-${album.artist.name}`}
                        id={`list-${album.name}-${album.artist.name}`} // Unique ID for list items
                        album={album}
                        index={index}
                        coverOnly={false}
                    />
                ))}
                {searching && !resultsReady && (
                    <p className="col-span-full text-xs text-muted-foreground">Searching the database...</p>
                )}
                {onLoadMore && !searchQuery && visibleCount >= filteredAlbums.length && (
                    <Button variant="outline" size="sm" className="col-span-full" onClick={onLoadMore} disabled={loadingMore}>
                        {loadingMore ? "Loading..." : "Load more"}
                    </Button>
                )}
            </div>
        </div>
    );
}
