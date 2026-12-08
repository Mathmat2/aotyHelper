import { createContext, useContext, useState } from "react";
import { useDraggable } from "@dnd-kit/core";
import Image from "next/image";
import { LastfmUserTopAlbum } from "@musicorum/lastfm/dist/types/packages/user";

type MatchableAlbum = LastfmUserTopAlbum & {
    matchConfidence?: 'exact' | 'normalized' | 'fuzzy';
    aotyTitle?: string;
    custom?: boolean;
};

interface DraggableAlbumCardProps {
    album: MatchableAlbum;
    index: number; // Keep index for rank visual, but not for ID
    coverOnly?: boolean;
    id: string; // Explicit ID required for dnd-kit
    priority?: boolean;
}

// Provided by the page: deletes an album the user added by hand
export const RemoveCustomAlbumContext = createContext<((name: string, artist: string) => void) | null>(null);

export default function DraggableAlbumCard({ album, index, coverOnly = false, id, priority = false }: DraggableAlbumCardProps) {
    const removeCustom = useContext(RemoveCustomAlbumContext);
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
        id: id,
        data: { album, index, source: coverOnly ? 'grid' : 'list' } // Pass data for drag events
    });

    // Find the largest image (usually the last one in the array)
    const coverUrl = album.images && album.images.length > 0
        ? album.images[album.images.length - 1].url
        : null;
    // Last.fm covers are already small and some are missing (404): show the
    // "No Image" tile instead of a broken image when one fails to load.
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const imageUrl = coverUrl && coverUrl !== failedUrl ? coverUrl : null;

    // Flag albums matched via a re-release/edition-normalized or fuzzy title
    // match (rather than an exact one), so the user can spot-check them.
    const isUncertainMatch = album.matchConfidence === 'normalized' || album.matchConfidence === 'fuzzy';
    const matchTooltip = isUncertainMatch
        ? `Matched to AOTY listing "${album.aotyTitle}" (${album.matchConfidence === 'fuzzy' ? 'fuzzy match, please verify' : 're-release/edition match'})`
        : undefined;

    return (
        <div
            ref={setNodeRef}
            {...listeners}
            {...attributes}
            // If dragging, we can hide the original or style it. 
            // Usually dnd-kit keeps the original in place but we want it to "move".
            // So we might hide it if isDragging is true (and let Overlay handle the visual).
            // But for now let's just use opacity.
            className={ // Dynamic class based on mode
                coverOnly
                    ? `relative w-full h-full overflow-hidden group touch-manipulation select-none
                   ${isDragging ? "opacity-30" : ""}`
                    : `relative flex flex-col items-center p-2 bg-card rounded-md border border-border shadow-sm touch-manipulation select-none
                   ${isDragging ? "opacity-30" : "hover:bg-muted/50"}`
            }
        >
            {album.custom && removeCustom && (
                <button
                    type="button"
                    className="absolute top-1 right-1 bg-blue-500/90 hover:bg-red-600 text-white text-xs font-bold w-5 h-5 flex items-center justify-center rounded-full z-20 cursor-pointer"
                    title="Added by you. Click to delete"
                    aria-label={`Delete ${album.name}`}
                    // Keep a press on the button from starting a drag
                    onMouseDown={(e) => e.stopPropagation()}
                    onTouchStart={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                    onClick={() => removeCustom(album.name, album.artist.name)}
                >
                    ×
                </button>
            )}
            {coverOnly ? (
                // Cover Only Mode
                <>
                    {imageUrl ? (
                        <Image src={imageUrl} alt={album.name} fill className="object-cover" sizes="200px" priority={priority} unoptimized onError={() => setFailedUrl(coverUrl)} />
                    ) : (
                        <div className="flex items-center justify-center h-full text-xs">No Image</div>
                    )}
                    {/* Rank Badge */}
                    <div className="absolute top-1 left-1 bg-black/70 text-white text-[10px] font-bold px-1.5 py-0.5 rounded-sm z-10">
                        {index + 1}
                    </div>
                    {/* Uncertain-match Badge */}
                    {isUncertainMatch && (
                        <div
                            className="absolute top-1 right-1 bg-amber-500/90 text-white text-[10px] font-bold w-4 h-4 flex items-center justify-center rounded-full z-10"
                            title={matchTooltip}
                        >
                            ~
                        </div>
                    )}
                    {/* Hover Overlay Info */}
                    <div className="absolute inset-0 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center p-2 text-center pointer-events-none">
                        <div>
                            <p className="text-white text-[10px] font-bold">{album.name}</p>
                            <p className="text-white/80 text-[10px]">{album.artist.name}</p>
                            {isUncertainMatch && (
                                <p className="text-amber-300 text-[9px] mt-1">⚠ {matchTooltip}</p>
                            )}
                        </div>
                    </div>
                </>
            ) : (
                // Standard Mode
                <>
                    <div className="relative w-24 h-24 mb-2 overflow-hidden rounded-md pointer-events-none">
                        {imageUrl ? (
                            <Image src={imageUrl} alt={album.name} fill className="object-cover" sizes="96px" priority={priority} unoptimized onError={() => setFailedUrl(coverUrl)} />
                        ) : (
                            <div className="w-full h-full bg-muted flex items-center justify-center text-muted-foreground text-xs">No Image</div>
                        )}
                        {isUncertainMatch && (
                            <div
                                className="absolute top-1 right-1 bg-amber-500/90 text-white text-[10px] font-bold w-4 h-4 flex items-center justify-center rounded-full z-10"
                                title={matchTooltip}
                            >
                                ~
                            </div>
                        )}
                    </div>
                    <div className="text-center w-full pointer-events-none">
                        <h3 className="text-xs font-semibold truncate w-full" title={album.name}>
                            {album.name}
                        </h3>
                        <p className="text-[10px] text-muted-foreground truncate w-full" title={album.artist.name}>
                            {album.artist.name}
                        </p>
                        {isUncertainMatch && (
                            <p className="text-[9px] text-amber-600 dark:text-amber-400 truncate w-full" title={matchTooltip}>
                                ~ matched as &quot;{album.aotyTitle}&quot;
                            </p>
                        )}
                    </div>
                </>
            )}
        </div>
    );
}
