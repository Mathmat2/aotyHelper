"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Background, ExportAlbum, PRESETS, coverBackgrounds, randomBackground } from "@/lib/exportCommon";
import { drawImageExport } from "@/lib/imageExport";
import { drawStory } from "@/lib/storyExport";

interface ExportDialogProps {
    slots: (ExportAlbum | null)[];
    defaultTitle: string;
    onClose: () => void;
}

type Format = 'image' | 'story';

// Choices are remembered while the page is open
const remembered: { title?: string; format: Format; choice: Record<Format, string>; numbers: boolean } = {
    format: 'image',
    choice: { image: 'covers', story: 'blur' },
    numbers: true,
};

export default function ExportDialog({ slots, defaultTitle, onClose }: ExportDialogProps) {
    const [title, setTitle] = useState(remembered.title ?? defaultTitle);
    const [format, setFormat] = useState<Format>(remembered.format);
    const [choices, setChoices] = useState(remembered.choice);
    const [numbers, setNumbers] = useState(remembered.numbers);
    const [mixes, setMixes] = useState<Background[]>([]);
    const [mix, setMix] = useState(0);
    const [random, setRandom] = useState<Background>(randomBackground);
    const [error, setError] = useState<string | null>(null);
    const [drawing, setDrawing] = useState(true);
    const previewRef = useRef<HTMLDivElement>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);

    const choice = choices[format];
    const albums = slots.filter((a): a is ExportAlbum => a !== null);
    // Colours come from the albums that appear in this format
    const colorSource = JSON.stringify((format === 'story' ? albums.slice(0, 9) : albums).map(a => a.imageUrl));

    useEffect(() => {
        let stale = false;
        coverBackgrounds(JSON.parse(colorSource))
            .then(found => { if (!stale) setMixes(found); })
            .catch(() => { if (!stale) setMixes([PRESETS.Graphite]); });
        return () => { stale = true; };
    }, [colorSource]);

    const background: Background | null =
        choice === 'blur' ? null
            : choice === 'covers' ? (mixes[mix % mixes.length] ?? PRESETS.Graphite)
                : choice === 'random' ? random
                    : PRESETS[choice];

    // Redraw whenever a setting changes; a newer redraw makes older ones stale
    const slotsKey = JSON.stringify(slots);
    const backgroundKey = JSON.stringify(background);
    useEffect(() => {
        let stale = false;
        remembered.format = format;
        remembered.choice = choices;
        remembered.numbers = numbers;
        canvasRef.current = null;
        setDrawing(true);

        const grid: (ExportAlbum | null)[] = JSON.parse(slotsKey);
        const bg: Background | null = JSON.parse(backgroundKey);
        const fontFamily = getComputedStyle(document.body).getPropertyValue('--font-geist-sans').trim() || 'sans-serif';
        const drawn = format === 'story'
            ? drawStory(title.trim(), grid.filter((a): a is ExportAlbum => a !== null), fontFamily, bg)
            : drawImageExport({ title: title.trim(), slots: grid, background: bg ?? PRESETS.Graphite, numbers, fontFamily });

        drawn.then(canvas => {
            if (stale) return;
            canvas.style.cssText = 'max-width:100%;max-height:100%;display:block';
            previewRef.current?.replaceChildren(canvas);
            canvasRef.current = canvas;
            setError(null);
            setDrawing(false);
        }).catch(err => {
            if (stale) return;
            console.error("Export failed:", err);
            setError(`Export failed: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`);
            setDrawing(false);
        });
        return () => { stale = true; };
    }, [title, format, choices, numbers, slotsKey, backgroundKey]);

    const download = () => {
        try {
            canvasRef.current?.toBlob(blob => {
                if (!blob) {
                    setError("Export failed: the image could not be created.");
                    return;
                }
                const link = document.createElement('a');
                const fileName = title.trim().replace(/[\\/:*?"<>|]+/g, '-') || 'topster';
                link.download = format === 'story' ? `${fileName}-story.png` : `${fileName}.png`;
                link.href = URL.createObjectURL(blob);
                link.click();
                setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
            }, 'image/png');
        } catch (err) {
            setError(`Export failed: ${err instanceof Error ? `${err.name}: ${err.message}` : String(err)}`);
        }
    };

    const selectClass = "h-9 w-full rounded-md border border-input bg-background px-2 text-sm";

    return (
        <div className="fixed inset-0 z-[10000] flex items-center justify-center bg-black/60 p-4" onClick={onClose}>
            <div
                role="dialog"
                aria-label="Export"
                className="flex w-full max-w-5xl h-[90dvh] flex-col md:flex-row gap-4 rounded-lg border border-border bg-background p-4 shadow-xl"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="relative flex-1 min-h-0 min-w-0 rounded-md bg-muted/40 p-2">
                    <div ref={previewRef} className="flex h-full w-full items-center justify-center" />
                    {drawing && <p className="absolute left-3 top-2 text-xs text-muted-foreground">Drawing...</p>}
                </div>

                <div className="md:w-64 shrink-0 space-y-3 overflow-auto max-h-[45%] md:max-h-full">
                    <div className="flex items-center justify-between">
                        <h2 className="font-semibold">Export</h2>
                        <Button variant="ghost" size="sm" onClick={onClose}>Close</Button>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                        <Button size="sm" variant={format === 'image' ? 'default' : 'outline'} onClick={() => setFormat('image')}>Image</Button>
                        <Button size="sm" variant={format === 'story' ? 'default' : 'outline'} onClick={() => setFormat('story')}>Story</Button>
                    </div>
                    {format === 'story' && albums.length > 9 && (
                        <p className="text-xs text-muted-foreground">A story shows the first 9 albums of the grid.</p>
                    )}

                    <div className="space-y-1">
                        <Label htmlFor="export-title">Title</Label>
                        <Input id="export-title" value={title} onChange={(e) => { setTitle(e.target.value); remembered.title = e.target.value; }} />
                    </div>

                    <div className="space-y-1">
                        <Label htmlFor="export-background">Background</Label>
                        <select
                            id="export-background"
                            className={selectClass}
                            value={choice}
                            onChange={(e) => setChoices({ ...choices, [format]: e.target.value })}
                        >
                            {format === 'story' && <option value="blur">Blurred first cover</option>}
                            <option value="covers">Colors of the covers</option>
                            <option value="random">Random gradient</option>
                            {Object.keys(PRESETS).map(name => <option key={name} value={name}>{name}</option>)}
                        </select>
                    </div>
                    {choice === 'covers' && mixes.length > 1 && (
                        <Button variant="outline" size="sm" className="w-full" onClick={() => setMix(mix + 1)}>Another color mix</Button>
                    )}
                    {choice === 'random' && (
                        <Button variant="outline" size="sm" className="w-full" onClick={() => setRandom(randomBackground())}>Shuffle</Button>
                    )}

                    {format === 'image' && (
                        <div className="flex items-center space-x-2">
                            <Switch id="export-numbers" checked={numbers} onCheckedChange={setNumbers} />
                            <Label htmlFor="export-numbers" className="cursor-pointer">Numbers</Label>
                        </div>
                    )}

                    {error && <p className="text-sm text-destructive">{error}</p>}

                    <Button className="w-full" onClick={download} disabled={drawing}>Download</Button>
                </div>
            </div>
        </div>
    );
}
