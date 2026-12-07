// The classic export: the grid with, beside each row, the names of its albums.

import { Background, ExportAlbum, loadFonts, loadImage, paintBackground } from './exportCommon';

const CELL = 200;
const GAP = 8;
const PADDING = 40;
const HEADER = 58;
const LIST_GAP = 36;
const ARTIST_GAP = 8;

export interface ImageOptions {
    title: string;
    slots: (ExportAlbum | null)[]; // the whole grid, empty slots included
    background: Background;
    numbers: boolean;
    fontFamily: string;
}

export async function drawImageExport({ title, slots, background, numbers, fontFamily }: ImageOptions): Promise<HTMLCanvasElement> {
    const size = slots.length;
    const root = Math.sqrt(size);
    const columns = Number.isInteger(root) ? root : Math.min(size, 5);
    const rows = Math.ceil(size / columns);

    const titleFont = `800 34px ${fontFamily}`;
    const nameFont = `600 14px ${fontFamily}`;
    const textFont = `400 14px ${fontFamily}`;
    const text = title + slots.map(a => a ? a.name + a.artist : '').join('') + '0123456789.';
    await loadFonts([titleFont, nameFont, textFont], text);
    const images = await Promise.all(slots.map(a => loadImage(a?.imageUrl ?? null)));

    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available');

    // Size the list to its longest line, within limits
    ctx.font = textFont;
    const numberWidth = numbers ? ctx.measureText(`${size}.`).width : 0;
    const textOffset = numbers ? numberWidth + 8 : 0;
    const longest = Math.max(0, ...slots.map(a => {
        if (!a) return 0;
        ctx.font = nameFont;
        const name = ctx.measureText(a.name).width;
        ctx.font = textFont;
        return name + ARTIST_GAP + ctx.measureText(a.artist).width;
    }));
    const listWidth = Math.ceil(Math.min(700, Math.max(300, textOffset + longest)));
    const gridWidth = columns * CELL + (columns - 1) * GAP;
    const gridHeight = rows * CELL + (rows - 1) * GAP;
    const gridTop = PADDING + (title ? HEADER : 0);

    // Resizing a canvas resets its context, so set the size before drawing
    canvas.width = PADDING * 2 + gridWidth + LIST_GAP + listWidth;
    canvas.height = gridTop + gridHeight + PADDING;
    paintBackground(ctx, background, canvas.width, canvas.height);

    const textColor = background.light ? '#000000' : '#ffffff';
    const artistColor = background.light ? '#555555' : 'rgba(255, 255, 255, 0.8)';

    if (title) {
        ctx.font = titleFont;
        ctx.fillStyle = textColor;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(title, canvas.width / 2, PADDING + 17, canvas.width - PADDING * 2);
        ctx.textAlign = 'left';
    }

    slots.forEach((album, i) => {
        const x = PADDING + (i % columns) * (CELL + GAP);
        const y = gridTop + Math.floor(i / columns) * (CELL + GAP);
        const img = images[i];
        if (!img) {
            ctx.fillStyle = background.light ? 'rgba(0, 0, 0, 0.08)' : 'rgba(255, 255, 255, 0.08)';
            ctx.fillRect(x, y, CELL, CELL);
            return;
        }
        ctx.save();
        ctx.shadowColor = 'rgba(0, 0, 0, 0.45)';
        ctx.shadowBlur = 20;
        ctx.shadowOffsetY = 6;
        ctx.drawImage(img, x, y, CELL, CELL);
        ctx.restore();
    });

    // Shorten text with "..." until it fits, using the current font
    const fit = (value: string, width: number) => {
        if (ctx.measureText(value).width <= width) return value;
        while (value.length > 0 && ctx.measureText(value + '...').width > width) value = value.slice(0, -1);
        return value + '...';
    };

    // One block of names per grid row, level with that row
    const listX = PADDING + gridWidth + LIST_GAP;
    // One text line per column must fit within a cover's height
    const lineHeight = Math.min(22, Math.floor((CELL - 12) / columns));
    const maxWidth = listWidth - textOffset;
    ctx.textBaseline = 'middle';
    for (let row = 0; row < rows; row++) {
        const entries = slots
            .slice(row * columns, (row + 1) * columns)
            .flatMap((album, i) => album ? [{ album, number: row * columns + i + 1 }] : []);
        const top = gridTop + row * (CELL + GAP) + (CELL - entries.length * lineHeight) / 2;

        entries.forEach(({ album, number }, i) => {
            const y = top + i * lineHeight + lineHeight / 2;
            ctx.fillStyle = textColor;
            ctx.font = textFont;
            if (numbers) {
                // Right-aligned so the names start in the same column
                ctx.textAlign = 'right';
                ctx.fillText(`${number}.`, listX + numberWidth, y);
                ctx.textAlign = 'left';
            }
            ctx.font = nameFont;
            const name = fit(album.name, maxWidth);
            ctx.fillText(name, listX + textOffset, y);
            const used = ctx.measureText(name).width + ARTIST_GAP;

            // The artist gets whatever room the album name leaves
            if (maxWidth - used > 30) {
                ctx.font = textFont;
                ctx.fillStyle = artistColor;
                ctx.fillText(fit(album.artist, maxWidth - used), listX + textOffset + used, y);
            }
        });
    }

    return canvas;
}
