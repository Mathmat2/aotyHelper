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
import DraggableAlbumCard from "@/components/DraggableAlbumCard";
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
import { useTheme } from "next-themes";
import AddAlbumDialog, { CustomAlbumInput } from "@/components/AddAlbumDialog";
import { decadesOf, inPeriod } from "@/lib/period";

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
        if (!username || fetchingRef.current) return;

        try {
            fetchingRef.current = true;
            setLoading(true);
            setError(null);
            const params = new URLSearchParams({
                username: username,
            });

            // Only request EPs if explicitly asked
            params.append('includeEPs', loadEPs.toString());

            // Filter results to a single release year unless "All Years" is selected
            if (selectedYear && selectedYear !== 'all') {
                params.append('year', selectedYear);
            }

            const response = await fetch(`/api/albums?${params.toString()}`);

            if (!response.ok) {
                throw new Error('Failed to fetch albums');
            }

            const data = await response.json();

            setCachedAlbums(data.albums);
            if (loadEPs) setHasLoadedEPs(true);

        } catch (err) {
            setError(err instanceof Error ? err.message : 'An error occurred');
        } finally {
            setLoading(false);
            fetchingRef.current = false;
        }
    }, [username, selectedYear]);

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

    // Theme detection
    const { theme } = useTheme();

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

    // Whether the exported image shows grid numbers (on covers and in the list)
    const [exportNumbers, setExportNumbers] = useState(true);

    // Last name given to an export, offered again next time
    const [exportTitle, setExportTitle] = useState("My Topster");

    // Export handler - Manual canvas approach to avoid lab() color issues
    const handleExport = async () => {
        try {
            // Determine colors based on theme
            const isDark = theme === 'dark';
            const bgColor = isDark ? '#000000' : '#ffffff';
            const textColor = isDark ? '#ffffff' : '#000000';
            const gridBorderColor = isDark ? '#666666' : '#333333';
            const cellBorderColor = isDark ? '#444444' : '#333333';
            const gridBgColor = isDark ? '#1a1a1a' : '#f5f5f5';

            const filledAlbums = gridAlbums
                .map((album, index) => ({ album, index }))
                .filter(({ album }) => album !== null);

            if (filledAlbums.length === 0) {
                alert("Please add some albums to the grid before exporting.");
                return;
            }

            const answer = window.prompt("Name your list", exportTitle);
            if (answer === null) return; // cancelled
            const title = answer.trim();
            setExportTitle(title);

            // Use the app's own font (Geist); the canvas needs it loaded first
            const fontFamily = getComputedStyle(document.body).getPropertyValue('--font-geist-sans').trim() || 'sans-serif';
            const titleFont = `600 28px ${fontFamily}`;
            const listFont = `400 14px ${fontFamily}`;
            const albumFont = `600 14px ${fontFamily}`;
            const badgeFont = `700 12px ${fontFamily}`;
            const names = filledAlbums.map(({ album }) => `${album!.name} - ${album!.artist.name}`);
            // Passing the text makes sure accented characters get their font files too
            await Promise.all([titleFont, albumFont, listFont, badgeFont].map(
                font => document.fonts.load(font, `${title}${names.join('')}0123456789`)
            ));

            // Calculate grid dimensions
            const sqrt = Math.sqrt(gridSize);
            const isSquare = Number.isInteger(sqrt);
            const columns = isSquare ? sqrt : (gridSize <= 5 ? gridSize : 5);
            const rows = Math.ceil(gridSize / columns);

            const cellSize = 200;
            const gridWidth = columns * cellSize;
            const gridHeight = rows * cellSize;
            const padding = 40;
            const headerHeight = title ? 50 : 0;
            const gridTop = padding + headerHeight;
            // One text line per column must fit within a cover's height
            const lineHeight = Math.min(22, Math.floor((cellSize - 12) / columns));

            const canvas = document.createElement('canvas');
            const measure = canvas.getContext('2d');
            if (!measure) return;

            // Size the list to its longest line, within limits
            measure.font = listFont;
            const numberWidth = exportNumbers ? measure.measureText(`${gridSize}.`).width : 0;
            const textOffset = exportNumbers ? numberWidth + 8 : 0;
            // List entries are the album name in semibold, then the artist in grey
            const artistGap = 8;
            const longest = Math.max(...filledAlbums.map(({ album }) => {
                measure.font = albumFont;
                const nameWidth = measure.measureText(album!.name).width;
                measure.font = listFont;
                return nameWidth + artistGap + measure.measureText(album!.artist.name).width;
            }));
            const listWidth = Math.ceil(Math.min(700, Math.max(300, textOffset + longest)));

            // Resizing a canvas resets its context, so set the size before drawing
            canvas.width = gridWidth + listWidth + padding * 3;
            canvas.height = gridTop + gridHeight + padding;

            const ctx = canvas.getContext('2d');
            if (!ctx) return;

            // Background
            ctx.fillStyle = bgColor;
            ctx.fillRect(0, 0, canvas.width, canvas.height);

            // Draw grid background
            ctx.fillStyle = gridBgColor;
            ctx.fillRect(padding, gridTop, gridWidth, gridHeight);

            // Draw grid border
            ctx.strokeStyle = gridBorderColor;
            ctx.lineWidth = 4;
            ctx.strokeRect(padding, gridTop, gridWidth, gridHeight);

            // Draw grid cells and load images
            const imagePromises: Promise<void>[] = [];
            const albumPositions: { x: number; y: number; index: number }[] = [];

            for (let i = 0; i < gridSize; i++) {
                const row = Math.floor(i / columns);
                const col = i % columns;
                const x = padding + col * cellSize;
                const y = gridTop + row * cellSize;

                // Cell border
                ctx.strokeStyle = cellBorderColor;
                ctx.lineWidth = 1;
                ctx.strokeRect(x, y, cellSize, cellSize);

                const album = gridAlbums[i];
                if (album) {
                    const imageUrl = album.images && album.images.length > 0
                        ? album.images[album.images.length - 1].url
                        : null;

                    if (imageUrl) {
                        const promise = new Promise<void>((resolve) => {
                            const img = new Image();
                            img.crossOrigin = 'anonymous';
                            img.onload = () => {
                                ctx.drawImage(img, x, y, cellSize, cellSize);
                                resolve();
                            };
                            img.onerror = () => resolve(); // Continue even if image fails
                            img.src = imageUrl;
                        });
                        imagePromises.push(promise);
                    }

                    // Store position for badge drawing later
                    albumPositions.push({ x, y, index: i });
                }
            }

            // Wait for all images to load
            await Promise.all(imagePromises);

            // Draw rank badges AFTER images are loaded
            if (exportNumbers) albumPositions.forEach(({ x, y, index }) => {
                ctx.fillStyle = 'rgba(0, 0, 0, 0.7)';
                ctx.fillRect(x + 5, y + 5, 30, 20);
                ctx.fillStyle = '#ffffff';
                ctx.font = badgeFont;
                ctx.fillText((index + 1).toString(), x + 12, y + 19);
            });

            // Draw album list: one block per grid row, level with that row
            const listX = padding * 2 + gridWidth;

            ctx.fillStyle = textColor;
            ctx.font = titleFont;
            // Centred over the whole image; the last argument squeezes an overlong name
            if (title) {
                ctx.textAlign = 'center';
                ctx.fillText(title, canvas.width / 2, padding + 30, canvas.width - padding * 2);
                ctx.textAlign = 'left';
            }

            ctx.textBaseline = 'middle';
            const maxWidth = listWidth - textOffset;
            const artistColor = isDark ? '#999999' : '#666666';
            // Shorten text with "..." until it fits, using the current font
            const fit = (text: string, width: number) => {
                if (ctx.measureText(text).width <= width) return text;
                while (text.length > 0 && ctx.measureText(text + '...').width > width) {
                    text = text.slice(0, -1);
                }
                return text + '...';
            };
            for (let row = 0; row < rows; row++) {
                const rowAlbums = filledAlbums.filter(({ index }) => Math.floor(index / columns) === row);
                const blockTop = gridTop + row * cellSize + (cellSize - rowAlbums.length * lineHeight) / 2;

                rowAlbums.forEach(({ album, index }, i) => {
                    const y = blockTop + i * lineHeight + lineHeight / 2;

                    ctx.fillStyle = textColor;
                    ctx.font = listFont;
                    if (exportNumbers) {
                        // Right-aligned so the names start in the same column
                        ctx.textAlign = 'right';
                        ctx.fillText(`${index + 1}.`, listX + numberWidth, y);
                        ctx.textAlign = 'left';
                    }

                    ctx.font = albumFont;
                    const name = fit(album!.name, maxWidth);
                    ctx.fillText(name, listX + textOffset, y);
                    const used = ctx.measureText(name).width + artistGap;

                    // The artist gets whatever room the album name leaves
                    ctx.font = listFont;
                    ctx.fillStyle = artistColor;
                    if (maxWidth - used > 30) {
                        ctx.fillText(fit(album!.artist.name, maxWidth - used), listX + textOffset + used, y);
                    }
                });
            }

            // Download
            const link = document.createElement('a');
            const fileName = title.replace(/[\\/:*?"<>|]+/g, '-');
            link.download = `${fileName || `topster-${gridSize}`}.png`;
            link.href = canvas.toDataURL('image/png');
            link.click();

        } catch (error) {
            console.error("Export failed:", error);
            alert(`Export failed: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
        }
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

                                <div className="flex items-center space-x-2">
                                    <Switch
                                        id="export-numbers"
                                        checked={exportNumbers}
                                        onCheckedChange={setExportNumbers}
                                    />
                                    <Label htmlFor="export-numbers" className="text-sm font-medium cursor-pointer">Numbers in export</Label>
                                </div>

                                <Button onClick={handleExport} variant="outline" size="sm">
                                    Export Image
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
                    <AlbumList albums={filteredAvailableAlbums} width={sidebarWidth} mobileHeight={`${mobileListHeight}vh`} isDesktop={isDesktop} />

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
