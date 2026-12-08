"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { decadesOf } from "@/lib/period";

export type CustomAlbumInput = {
    name: string;
    artist: string;
    year: string;
    type: 'lp' | 'ep';
    imageUrl: string | null;
};

type SearchResult = Omit<CustomAlbumInput, 'imageUrl'>;

interface AddAlbumDialogProps {
    defaultYear: string;
    years: string[];
    includeEPs: boolean;
    customAlbums: CustomAlbumInput[];
    onAdd: (album: CustomAlbumInput) => string | null; // returns an error message, or null on success
    onRemove: (album: CustomAlbumInput) => void;
    onClose: () => void;
}

export default function AddAlbumDialog({ defaultYear, years, includeEPs, customAlbums, onAdd, onRemove, onClose }: AddAlbumDialogProps) {
    const [query, setQuery] = useState("");
    const [year, setYear] = useState(defaultYear);
    const [imageUrl, setImageUrl] = useState("");
    const [results, setResults] = useState<SearchResult[]>([]);
    const [searching, setSearching] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [added, setAdded] = useState<string | null>(null);

    // Debounced search of the AOTY database, limited to the chosen release year
    useEffect(() => {
        if (query.trim().length < 2) {
            setResults([]);
            return;
        }
        const controller = new AbortController();
        const timer = setTimeout(async () => {
            setSearching(true);
            try {
                const params = new URLSearchParams({ q: query.trim(), includeEPs: String(includeEPs) });
                if (year !== 'all') params.set('year', year);
                const res = await fetch(`/api/albums/search?${params}`, { signal: controller.signal });
                const data = res.ok ? await res.json() : { results: [] };
                setResults(data.results);
            } catch {
                // aborted by a newer keystroke, or the request failed: keep the old list
            } finally {
                if (!controller.signal.aborted) setSearching(false);
            }
        }, 250);
        return () => {
            clearTimeout(timer);
            controller.abort();
        };
    }, [query, year, includeEPs]);

    const [adding, setAdding] = useState(false);

    const pick = async (r: SearchResult) => {
        if (adding) return;
        setAdding(true);
        setError(null);
        setAdded(null);
        let cover = imageUrl.trim() || null;
        if (!cover) {
            try {
                const res = await fetch(`/api/cover?${new URLSearchParams({ artist: r.artist, album: r.name })}`);
                if (res.ok) cover = (await res.json()).url;
            } catch { /* no cover: add the album without one */ }
        }
        setAdding(false);
        const problem = onAdd({ ...r, imageUrl: cover });
        if (problem) {
            setError(problem);
            return;
        }
        setAdded(`Added "${r.name}" by ${r.artist}${cover ? '' : ' (no cover found)'}.`);
        setImageUrl("");
    };

    const selectClass = "h-9 w-full rounded-md border border-input bg-transparent px-2 text-sm";

    return (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
            <div
                className="w-full max-w-md max-h-[90vh] overflow-auto rounded-lg border border-border bg-background p-5 shadow-xl"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="flex items-center justify-between mb-1">
                    <h2 className="font-semibold">Add a missing album</h2>
                    <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
                </div>
                <p className="text-xs text-muted-foreground mb-4">
                    Search the AOTY releases of a year for an album Last.fm didn&apos;t pick up. Saved in this browser only.
                </p>

                <div className="space-y-3">
                    <div className="space-y-1">
                        <Label htmlFor="add-album-year">Release year</Label>
                        <select id="add-album-year" className={selectClass} value={year} onChange={(e) => setYear(e.target.value)}>
                            <option value="all">All years</option>
                            {[...decadesOf(years), ...years].map(y => <option key={y} value={y}>{y}</option>)}
                        </select>
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="add-album-search">Album or artist</Label>
                        <Input id="add-album-search" placeholder="Type at least 2 letters..." value={query} onChange={(e) => setQuery(e.target.value)} autoFocus />
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="add-album-image">Cover image URL (optional; otherwise looked up on Last.fm)</Label>
                        <Input id="add-album-image" placeholder="https://..." value={imageUrl} onChange={(e) => setImageUrl(e.target.value)} />
                    </div>

                    {adding && <p className="text-sm text-muted-foreground">Adding...</p>}
                    {error && <p className="text-sm text-destructive">{error}</p>}
                    {added && <p className="text-sm text-green-600 dark:text-green-400">{added}</p>}

                    {query.trim().length >= 2 && (
                        <ul className="max-h-64 overflow-auto rounded-md border border-border divide-y divide-border">
                            {results.map((r) => (
                                <li key={`${r.type}|${r.year}|${r.artist}|${r.name}`}>
                                    <button
                                        type="button"
                                        className="w-full text-left px-3 py-2 text-xs hover:bg-muted/50"
                                        onClick={() => pick(r)}
                                    >
                                        <span className="font-medium">{r.name}</span>
                                        <span className="text-muted-foreground"> - {r.artist} ({r.year}, {r.type.toUpperCase()})</span>
                                    </button>
                                </li>
                            ))}
                            {results.length === 0 && (
                                <li className="px-3 py-2 text-xs text-muted-foreground">
                                    {searching ? "Searching..." : "No release found for that period."}
                                </li>
                            )}
                        </ul>
                    )}
                </div>

                {customAlbums.length > 0 && (
                    <div className="mt-5 border-t border-border pt-3">
                        <h3 className="text-sm font-medium mb-2">Added by you</h3>
                        <ul className="space-y-1">
                            {customAlbums.map((a) => (
                                <li key={`${a.year}|${a.artist}|${a.name}`} className="flex items-center justify-between gap-2 text-xs">
                                    <span className="truncate" title={`${a.name} - ${a.artist}`}>
                                        {a.name} - {a.artist} ({a.year}, {a.type.toUpperCase()})
                                    </span>
                                    <Button variant="ghost" size="sm" onClick={() => onRemove(a)}>Remove</Button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </div>
        </div>
    );
}
