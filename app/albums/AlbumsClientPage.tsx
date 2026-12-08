"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { LastfmUserTopAlbum } from "@musicorum/lastfm/dist/types/packages/user";

type ExtendedAlbum = LastfmUserTopAlbum & {
    matchedType?: 'lp' | 'ep';
    matchConfidence?: 'exact' | 'normalized' | 'fuzzy';
    aotyTitle?: string;
    custom?: boolean;
    customYear?: string;
};
import TopsterGrid from "@/components/TopsterGrid";
import AlbumList from "@/components/AlbumList";
import LoadingAnimation from "@/components/loading-animation";
import {
    DndContext,
    DragOverlay,
    useSensor,
    useSensors,
    MouseSensor,
    TouchSensor,
    DragStartEvent,
    DragEndEvent,
    pointerWithin,
} from "@dnd-kit/core";
import { snapCenterToCursor } from "@dnd-kit/modifiers";
import DraggableAlbumCard, { RemoveCustomAlbumContext } from "@/components/DraggableAlbumCard";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import AddAlbumDialog, { CustomAlbumInput } from "@/components/AddAlbumDialog";
import { decadesOf, inPeriod } from "@/lib/period";
import ExportDialog from '@/components/ExportDialog';

const CUSTOM_ALBUMS_KEY = "aotyhelper.customAlbums";

const sameAlbum = (a: { name: string; artist: string }, b: { name: string; artist: string }) =>
    a.name.toLowerCase() === b.name.toLowerCase() && a.artist.toLowerCase() === b.artist.toLowerCase();

const toExtendedAlbum = (c: CustomAlbumInput): ExtendedAlbum => ({
    name: c.name,
    artist: { name: c.artist, url: "" },
    images: c.imageUrl ? [{ size: "extralarge", url: c.imageUrl }] : [],
    playCount: 0,
    rank: 0,
    matchedType: c.type,
    custom: true,
    customYear: c.year,
} as ExtendedAlbum);

interface AlbumsClientPageProps {
    username: string;
    limit?: number;
    includeEPs?: boolean;
    year?: string;
}

export default function AlbumsClientPage({ username, limit: initialLimit = 9, includeEPs: initialIncludeEPs = false, year: initialYear = "all" }: AlbumsClientPageProps) {
    // Data fetching state
    const [cachedAlbums, setCachedAlbums] = useState<ExtendedAlbum[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [includeEPs, setIncludeEPs] = useState(initialIncludeEPs);
    const [hasLoadedEPs, setHasLoadedEPs] = useState(initialIncludeEPs);
    const fetchingRef = useRef(false);

    // Year filter state
    const [selectedYear, setSelectedYear] = useState<string>(initialYear);
    const [availableYears, setAvailableYears] = useState<string[]>([]);

    // Fetch the list of years present in the DB to populate the selector
    useEffect(() => {
        fetch('/api/years')
            .then(res => res.json())
            .then(data => setAvailableYears(data.years || []))
            .catch(err => console.error('Failed to fetch years:', err));
    }, []);

    // Albums the user added by hand (kept in this browser only)
    const [customAlbums, setCustomAlbums] = useState<CustomAlbumInput[]>([]);
    const [customLoaded, setCustomLoaded] = useState(false);
    const [showAddDialog, setShowAddDialog] = useState(false);

    useEffect(() => {
        try {
            const saved = localStorage.getItem(CUSTOM_ALBUMS_KEY);
            if (saved) setCustomAlbums(JSON.parse(saved));
        } catch { /* unavailable or corrupt storage: start empty */ }
        setCustomLoaded(true);
    }, []);

    useEffect(() => {
        if (!customLoaded) return;
        try {
            localStorage.setItem(CUSTOM_ALBUMS_KEY, JSON.stringify(customAlbums));
        } catch { /* storage unavailable: albums just won't persist */ }
    }, [customAlbums, customLoaded]);

    // Custom albums that belong to the selected year (all of them for "All Years")
    const visibleCustomAlbums = customAlbums.filter(
        c => inPeriod(c.year, selectedYear)
    );

    const handleAddCustomAlbum = (input: CustomAlbumInput): string | null => {
        const exists = [...cachedAlbums, ...customAlbums.map(toExtendedAlbum)].some(
            a => sameAlbum({ name: a.name, artist: a.artist.name }, { name: input.name, artist: input.artist })
        );
        if (exists) return `"${input.name}" by ${input.artist} is already in your list.`;
        setCustomAlbums(prev => [...prev, input]);
        return null;
    };

    const handleRemoveCustomAlbum = (input: CustomAlbumInput) => {
        setCustomAlbums(prev => prev.filter(c => !(c.year === input.year && sameAlbum(c, input))));
        setGridAlbums(prev => prev.map(a => (a?.custom && sameAlbum({ name: a.name, artist: a.artist.name }, input)) ? null : a));
    };

    const removeCustomByName = (name: string, artist: string) => {
        if (!window.confirm(`Delete "${name}" by ${artist}, which you added?`)) return;
        customAlbums
            .filter(c => sameAlbum(c, { name, artist }))
            .forEach(handleRemoveCustomAlbum);
    };

    // Grid state
    const [gridSize, setGridSize] = useState<number>(initialLimit);

    // Initialize grid with the custom size logic, but here we just use the initialLimit
    const [gridAlbums, setGridAlbums] = useState<(ExtendedAlbum | null)[]>(
        Array(initialLimit).fill(null)
    );

    const [availableAlbums, setAvailableAlbums] = useState<ExtendedAlbum[]>([]);
    const [activeAlbum, setActiveAlbum] = useState<ExtendedAlbum | null>(null);

    // Sidebar Resize State (Desktop)
    const [sidebarWidth, setSidebarWidth] = useState(300);
    const isResizingRef = useRef(false);

    // Bottom Sheet Resize State (Mobile)
    const [mobileListHeight, setMobileListHeight] = useState(40); // vh
    const isMobileResizingRef = useRef(false);

    // Layout Mode State for Reset Logic
    const [isDesktop, setIsDesktop] = useState(true);

    useEffect(() => {
        const handleResize = () => {
            const desktop = window.innerWidth >= 768;
            setIsDesktop(prev => {
                if (prev !== desktop) return desktop;
                return prev;
            });
        };

        // Initial check
        handleResize();

        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    // Reset layout dimensions when switching modes
    useEffect(() => {
        if (isDesktop) {
            setSidebarWidth(300);
        } else {
            setMobileListHeight(40);
        }
    }, [isDesktop]);

    const startResizing = useCallback(() => {
        isResizingRef.current = true;
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        // Prevent touch scrolling on body while resizing
        document.body.style.touchAction = 'none';
    }, []);

    const startMobileResizing = useCallback(() => {
        isMobileResizingRef.current = true;
        document.body.style.cursor = 'row-resize';
        document.body.style.userSelect = 'none';
        document.body.style.touchAction = 'none';
    }, []);

    const stopResizing = useCallback(() => {
        isResizingRef.current = false;
        isMobileResizingRef.current = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        document.body.style.touchAction = '';
    }, []);

    const resize = useCallback((e: MouseEvent | TouchEvent) => {
        // Desktop Resize
        if (isResizingRef.current) {
            const clientX = 'touches' in e ? e.touches[0].clientX : e.clientX;
            const newWidth = window.innerWidth - clientX;
            if (newWidth > 200 && newWidth < 800) {
                setSidebarWidth(newWidth);
            }
        }

        // Mobile Resize
        if (isMobileResizingRef.current) {
            const clientY = 'touches' in e ? e.touches[0].clientY : e.clientY;
            // Calculate height from bottom
            const newHeightPixel = window.innerHeight - clientY;
            // Convert to vh
            const newHeightVh = (newHeightPixel / window.innerHeight) * 100;

            if (newHeightVh > 20 && newHeightVh < 80) {
                setMobileListHeight(newHeightVh);
            }
        }
    }, []);

    useEffect(() => {
        window.addEventListener('mousemove', resize);
        window.addEventListener('mouseup', stopResizing);
        window.addEventListener('touchmove', resize);
        window.addEventListener('touchend', stopResizing);
        return () => {
            window.removeEventListener('mousemove', resize);
            window.removeEventListener('mouseup', stopResizing);
            window.removeEventListener('touchmove', resize);
            window.removeEventListener('touchend', stopResizing);
        };
    }, [resize, stopResizing]);

    // The grid is saved in this browser, one per Last.fm user and period
    const gridKey = `aotyhelper.grid:${username.toLowerCase()}:${selectedYear}`;
    const [loadedGridKey, setLoadedGridKey] = useState<string | null>(null);

    useEffect(() => {
        let saved: (ExtendedAlbum | null)[] = [];
        try {
            const parsed = JSON.parse(localStorage.getItem(gridKey) ?? '[]');
            if (Array.isArray(parsed)) saved = parsed;
        } catch { /* unavailable or corrupt storage: start empty */ }
        // Drop hand-added albums that were deleted while another grid was open
        try {
            const custom: CustomAlbumInput[] = JSON.parse(localStorage.getItem(CUSTOM_ALBUMS_KEY) ?? '[]');
            saved = saved.map(a => a?.custom && !custom.some(c => sameAlbum(c, { name: a.name, artist: a.artist.name })) ? null : a);
        } catch { /* keep the grid as it is */ }
        // Grow back to the saved size rather than cutting off placed albums
        const size = saved.slice(gridSize).some(Boolean) ? saved.length : gridSize;
        setGridSize(size);
        setGridAlbums(Array.from({ length: size }, (_, i) => saved[i] ?? null));
        setLoadedGridKey(gridKey);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [gridKey]);

    useEffect(() => {
        // Skip until this key's grid is loaded, so it isn't overwritten
        if (loadedGridKey !== gridKey) return;
        try {
            localStorage.setItem(gridKey, JSON.stringify(gridAlbums));
        } catch { /* storage unavailable: the grid just won't persist */ }
    }, [gridAlbums, loadedGridKey, gridKey]);

    // Filter available albums based on current toggle state
    useEffect(() => {
        const custom = visibleCustomAlbums.map(toExtendedAlbum);
        const all = [...cachedAlbums, ...custom];
        if (includeEPs) {
            setAvailableAlbums(all);
        } else {
            setAvailableAlbums(all.filter(a => a.matchedType === 'lp'));
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [cachedAlbums, includeEPs, customAlbums, selectedYear]);

    // Keep the URL in step with the controls, so reloading or sharing the link
    // restores them. replaceState avoids a history entry per change.
    useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        params.set('limit', String(gridSize));
        if (includeEPs) params.set('includeEPs', 'true');
        else params.delete('includeEPs');
        if (selectedYear !== 'all') params.set('year', selectedYear);
        else params.delete('year');
        window.history.replaceState(null, '', `?${params.toString()}`);
    }, [gridSize, includeEPs, selectedYear]);

    // Fetch albums from API
    const fetchAlbums = useCallback(async (loadEPs: boolean) => {
        if (fetchingRef.current) return;

        try {
            fetchingRef.current = true;
            setLoading(true);
            setError(null);
            // Without a username, list the period's releases by AOTY popularity
            const params = new URLSearchParams(username ? { username } : {});

            // Only request EPs if explicitly asked
            params.append('includeEPs', loadEPs.toString());

            // Filter results to a single release year unless "All Years" is selected
            if (selectedYear && selectedYear !== 'all') {
                params.append('year', selectedYear);
            }

            const response = await fetch(`${username ? '/api/albums' : '/api/popular'}?${params.toString()}`);

            if (!response.ok) {
                throw new Error('Failed to fetch albums');
            }

            const data = await response.json();

            setCachedAlbums(data.albums);
            setHasMore(!!data.hasMore);
            if (loadEPs) setHasLoadedEPs(true);

        } catch (err) {
            setError(err instanceof Error ? err.message : 'An error occurred');
        } finally {
            setLoading(false);
            fetchingRef.current = false;
        }
    }, [username, selectedYear]);

    // AOTY popularity comes in batches; this appends the next one
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const periodRef = useRef(selectedYear);
    periodRef.current = selectedYear;

    const loadMore = async () => {
        const period = selectedYear;
        setLoadingMore(true);
        try {
            // Same EP setting as the list being extended, so the offset lines up
            const params = new URLSearchParams({ includeEPs: String(hasLoadedEPs), offset: String(cachedAlbums.length) });
            if (period !== 'all') params.set('year', period);
            const response = await fetch(`/api/popular?${params}`);
            if (!response.ok) throw new Error('Failed to fetch albums');
            const data = await response.json();
            if (periodRef.current !== period) return; // the period changed meanwhile
            setCachedAlbums(prev => [...prev, ...data.albums]);
            setHasMore(data.hasMore);
        } catch (err) {
            console.error('Failed to load more albums:', err);
            alert('Could not load more albums. Please try again.');
        } finally {
            setLoadingMore(false);
        }
    };

    // Initial fetch on username or year change
    useEffect(() => {
        // Reset state on new username/year
        setHasLoadedEPs(includeEPs);
        setCachedAlbums([]);
        fetchAlbums(includeEPs);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [username, selectedYear, fetchAlbums]); // Intentionally exclude includeEPs to avoid re-fetch on simple toggle

    // Handle Toggle ON to lazy load
    useEffect(() => {
        if (includeEPs && !hasLoadedEPs) {
            fetchAlbums(true);
        }
    }, [includeEPs, hasLoadedEPs, fetchAlbums]);

    // Clean up grid albums when includeEPs is turned off
    useEffect(() => {
        if (!includeEPs) {
            setGridAlbums(prevGrid =>
                prevGrid.map(album =>
                    // If album exists and is an EP, remove it (return null)
                    album?.matchedType === 'ep' ? null : album
                )
            );
        }
    }, [includeEPs]);

    const sensors = useSensors(
        useSensor(MouseSensor, {
            activationConstraint: {
                distance: 10, // Avoid accidental drags
            },
        }),
        useSensor(TouchSensor, {
            activationConstraint: {
                delay: 250,
                tolerance: 5,
            },
        })
    );

    const handleDragStart = (event: DragStartEvent) => {
        const { active } = event;
        // Retrieve album data stored in useDraggable
        if (active.data.current && active.data.current.album) {
            setActiveAlbum(active.data.current.album as ExtendedAlbum);
        }
    };

    const fillCover = async (name: string, artist: string) => {
        try {
            const res = await fetch(`/api/cover?${new URLSearchParams({ artist, album: name })}`);
            const url = res.ok ? (await res.json()).url : null;
            if (url) applyCover(name, artist, url);
        } catch { /* stays without a cover */ }
    };

    // Keep a looked-up cover on the album, wherever it is
    const applyCover = (name: string, artist: string, url: string) => {
        const apply = <T extends ExtendedAlbum | null>(a: T): T =>
            a && !a.images?.[a.images.length - 1]?.url && a.name === name && a.artist.name === artist
                ? { ...a, images: [{ url }] } as unknown as T
                : a;
        setCachedAlbums(prev => prev.map(apply));
        setGridAlbums(prev => prev.map(apply));
    };

    const handleDragEnd = (event: DragEndEvent) => {
        const { active, over } = event;
        setActiveAlbum(null);

        if (!over) return;

        const activeData = active.data.current;
        // const overData = over.data.current; // Not strictly needed if we parse IDs

        // Source info
        const sourceSource = activeData?.source; // 'list' or 'grid'
        const sourceIndex = activeData?.index; // index in list or grid

        // Destination info
        const destId = over.id as string;

        // 1. Drop on Grid Slot
        if (destId.startsWith("topster-slot-")) {
            const destIndex = parseInt(destId.replace("topster-slot-", ""), 10);
            const draggedAlbum = activeData?.album as ExtendedAlbum;

            if (!draggedAlbum) return;

            // Most database search results have no cover yet: fetch it now
            if (!username && sourceSource === 'list' && !draggedAlbum.images?.length) {
                fillCover(draggedAlbum.name, draggedAlbum.artist.name);
            }

            setGridAlbums((prev) => {
                const newGrid = [...prev];
                const existingInSlot = newGrid[destIndex];

                if (sourceSource === 'list') {
                    // List -> Grid
                    newGrid[destIndex] = draggedAlbum;
                } else if (sourceSource === 'grid' && typeof sourceIndex === 'number') {
                    // Grid -> Grid
                    if (existingInSlot) {
                        // Swap
                        newGrid[sourceIndex] = existingInSlot;
                        newGrid[destIndex] = draggedAlbum;
                    } else {
                        // Move to empty
                        newGrid[sourceIndex] = null;
                        newGrid[destIndex] = draggedAlbum;
                    }
                }
                return newGrid;
            });
        }
        // 2. Drop on Album List (Remove from Grid)
        else if (destId === 'album-list') {
            if (sourceSource === 'grid' && typeof sourceIndex === 'number') {
                setGridAlbums((prev) => {
                    const newGrid = [...prev];
                    newGrid[sourceIndex] = null;
                    return newGrid;
                });
            }

        }
    };

    // Derived state: Filter out albums that are already in the grid
    const filteredAvailableAlbums = availableAlbums.filter((album) => {
        return !gridAlbums.some((gridAlbum) =>
            gridAlbum &&
            gridAlbum.name === album.name &&
            gridAlbum.artist.name === album.artist.name
        );
    });

    // Resize handler
    const handleSizeChange = (newSizeStr: string) => {
        const newSize = parseInt(newSizeStr, 10);
        setGridSize(newSize);
        setGridAlbums(prev => {
            if (newSize > prev.length) {
                // Grow: Add nulls
                return [...prev, ...Array(newSize - prev.length).fill(null)];
            } else {
                // Shrink: Slice
                // Warning: Dropping items if shrinking!
                // For now, simple slice is standard behavior.
                return prev.slice(0, newSize);
            }
        });
    };

    const [showExportDialog, setShowExportDialog] = useState(false);

    const openExport = () => {
        if (!gridAlbums.some(Boolean)) {
            alert("Please add some albums to the grid before exporting.");
            return;
        }
        setShowExportDialog(true);
    };

    return (
        <div className="flex flex-col md:flex-row h-screen overflow-hidden">
            {loading && (
                <LoadingAnimation />
            )}

            {error && (
                <div className="flex-1 flex items-center justify-center">
                    <div className="text-center">
                        <p className="text-destructive mb-2">Error: {error}</p>
                        <p className="text-muted-foreground text-sm">Please try again later</p>
                    </div>
                </div>
            )}

            {!loading && !error && (
                <RemoveCustomAlbumContext.Provider value={removeCustomByName}>
                <DndContext
                    sensors={sensors}
                    onDragStart={handleDragStart}
                    onDragEnd={handleDragEnd}
                    collisionDetection={pointerWithin}
                >
                    {/* Left Side: Topster Grid */}
                    <div className="flex-1 bg-secondary/20 h-full overflow-auto block">
                        <div className="w-full min-h-full p-8 flex flex-col items-center justify-center space-y-4">

                            {/* Control Bar */}
                            <div className="bg-background/80 backdrop-blur rounded-lg border border-border p-2 flex flex-wrap gap-4 items-center justify-center md:justify-start mb-4">
                                <span className="text-sm font-medium">Grid Size:</span>
                                <Select
                                    value={gridSize.toString()}
                                    onValueChange={handleSizeChange}
                                >
                                    <SelectTrigger className="w-[100px]">
                                        <SelectValue placeholder="Size" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        <SelectItem value="9">3x3 (9)</SelectItem>
                                        <SelectItem value="16">4x4 (16)</SelectItem>
                                        <SelectItem value="25">5x5 (25)</SelectItem>
                                        <SelectItem value="40">5x8 (40)</SelectItem>
                                        <SelectItem value="42">Topster (42)</SelectItem>
                                        <SelectItem value="49">7x7 (49)</SelectItem>
                                        <SelectItem value="100">10x10 (100)</SelectItem>
                                    </SelectContent>
                                </Select>

                                <div className="flex items-center space-x-2 border-l pl-4 border-border/50">
                                    <span className="text-sm font-medium">Year:</span>
                                    <Select
                                        value={selectedYear}
                                        onValueChange={setSelectedYear}
                                    >
                                        <SelectTrigger className="w-[110px]">
                                            <SelectValue placeholder="Year" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="all">All Years</SelectItem>
                                            {decadesOf(availableYears).map(decade => (
                                                <SelectItem key={decade} value={decade}>{decade}</SelectItem>
                                            ))}
                                            {availableYears.map(year => (
                                                <SelectItem key={year} value={year}>{year}</SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                </div>

                                <div className="flex items-center space-x-2 border-l pl-4 border-border/50">
                                    <Switch
                                        id="include-eps"
                                        checked={includeEPs}
                                        onCheckedChange={setIncludeEPs}
                                    />
                                    <Label htmlFor="include-eps" className="text-sm font-medium cursor-pointer">Include EPs</Label>
                                </div>

                                <Button onClick={() => setShowAddDialog(true)} variant="outline" size="sm" className="ml-auto">
                                    Add album
                                </Button>

                                <Button onClick={openExport} variant="outline" size="sm">
                                    Export
                                </Button>
                            </div>

                            <TopsterGrid albums={gridAlbums} limit={gridSize} />
                        </div>
                    </div>

                    {/* Resize Handle (Desktop) */}
                    <div
                        className="hidden md:flex w-1 h-full cursor-col-resize hover:bg-primary/50 active:bg-primary transition-colors flex-col justify-center items-center group touch-none"
                        onMouseDown={startResizing}
                    >
                        <div className="h-8 w-1 bg-border group-hover:bg-primary rounded-full transition-colors" />
                    </div>

                    {/* Resize Handle (Mobile) */}
                    <div
                        className="flex md:hidden w-full h-6 cursor-row-resize hover:bg-primary/50 active:bg-primary transition-colors flex-row justify-center items-center group touch-none z-10 -mb-2 relative"
                        onMouseDown={startMobileResizing}
                        onTouchStart={startMobileResizing}
                    >
                        <div className="w-12 h-1.5 bg-border group-hover:bg-primary rounded-full transition-colors" />
                    </div>

                    {/* Right Side: Scrollable List (Filtered) */}
                    <AlbumList albums={filteredAvailableAlbums} width={sidebarWidth} mobileHeight={`${mobileListHeight}vh`} isDesktop={isDesktop}
                        onLoadMore={!username && hasMore ? loadMore : undefined} loadingMore={loadingMore}
                        onCover={username ? applyCover : undefined}
                        database={username ? undefined : {
                            year: selectedYear,
                            includeEPs,
                            exclude: gridAlbums.flatMap(a => a ? [{ name: a.name, artist: a.artist.name }] : []),
                        }} />

                    <DragOverlay zIndex={9999} dropAnimation={null} modifiers={[snapCenterToCursor]}>
                        {activeAlbum ? (
                            <div className="pointer-events-none w-[100px] h-[100px] md:w-[200px] md:h-[200px]" style={{ cursor: 'grabbing' }}>
                                <DraggableAlbumCard
                                    album={activeAlbum}
                                    index={0}
                                    coverOnly={true}
                                    id="overlay-item"
                                    priority={true}
                                />
                            </div>
                        ) : null}
                    </DragOverlay>
                </DndContext>
                </RemoveCustomAlbumContext.Provider>
            )}

            {showExportDialog && (
                <ExportDialog
                    slots={gridAlbums.slice(0, gridSize).map(album => album ? {
                        name: album.name,
                        artist: album.artist.name,
                        imageUrl: album.images?.[album.images.length - 1]?.url || null,
                    } : null)}
                    defaultTitle={selectedYear !== 'all' ? `My ${selectedYear}` : "My Topster"}
                    onClose={() => setShowExportDialog(false)}
                />
            )}

            {showAddDialog && (
                <AddAlbumDialog
                    defaultYear={selectedYear !== 'all' ? selectedYear : (availableYears[0] ?? String(new Date().getFullYear()))}
                    years={availableYears.length > 0 ? availableYears : [String(new Date().getFullYear())]}
                    includeEPs={includeEPs}
                    customAlbums={customAlbums}
                    onAdd={handleAddCustomAlbum}
                    onRemove={handleRemoveCustomAlbum}
                    onClose={() => setShowAddDialog(false)}
                />
            )}
        </div>
    );
}
