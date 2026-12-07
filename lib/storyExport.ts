// Draws the top nine of a grid as an Instagram story (1080x1920). Everything is
// laid out on a 360x640 canvas and scaled up three times.

import { Background, ExportAlbum, loadFonts, loadImage, paintBackground } from './exportCommon';

const WIDTH = 360;
const HEIGHT = 640;
const SCALE = 3;
const CENTER = WIDTH / 2;
const MARGIN = 20;
const GAP = 14;

const TITLE_HEIGHT = 31;
const HERO = 188;
const HERO_TEXT_HEIGHT = 34;
const MEDIUM = 104;
const MEDIUM_BLOCK_HEIGHT = MEDIUM + 4 + 26;
const SMALL = 38;
const SMALL_ROW_GAP = 6;

// Blurs by shrinking the cover to a few pixels and enlarging it again, because
// ctx.filter isn't supported by every mobile browser.
function drawBackdrop(ctx: CanvasRenderingContext2D, img: HTMLImageElement) {
    const shrink = (source: CanvasImageSource, size: number) => {
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const small = canvas.getContext('2d')!;
        small.imageSmoothingQuality = 'high';
        small.drawImage(source, 0, 0, size, size);
        return canvas;
    };
    const blurred = shrink(shrink(shrink(shrink(img, 64), 12), 48), 192);
    const side = HEIGHT + 80;
    ctx.drawImage(blurred, CENTER - side / 2, -40, side, side);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.55)';
    ctx.fillRect(0, 0, WIDTH, HEIGHT);
}

// Without a background, the story uses a blurred copy of the first cover
export async function drawStory(title: string, albums: ExportAlbum[], fontFamily: string,
    background: Background | null = null): Promise<HTMLCanvasElement> {
    const top = albums.slice(0, 9);
    const font = (weight: number, size: number) => `${weight} ${size}px ${fontFamily}`;
    const allText = title + top.map(a => a.name + a.artist).join('');
    await loadFonts([400, 600, 800].map(weight => font(weight, 12)), allText);
    const images = await Promise.all(top.map(a => loadImage(a.imageUrl)));

    const canvas = document.createElement('canvas');
    canvas.width = WIDTH * SCALE;
    canvas.height = HEIGHT * SCALE;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is not available');
    ctx.scale(SCALE, SCALE);
    ctx.imageSmoothingQuality = 'high';

    if (background) {
        paintBackground(ctx, background, WIDTH, HEIGHT);
    } else {
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
        if (images[0]) drawBackdrop(ctx, images[0]);
    }
    const textColor = background?.light ? '#000000' : '#ffffff';

    const cover = (i: number, x: number, y: number, size: number) => {
        const img = images[i];
        if (img) {
            ctx.drawImage(img, x, y, size, size);
        } else {
            ctx.fillStyle = '#333333';
            ctx.fillRect(x, y, size, size);
        }
    };
    // One line of text; a long one gets a smaller font rather than being cut
    const text = (value: string, x: number, y: number, maxWidth: number, weight: number, size: number,
        color: string, align: CanvasTextAlign = 'center') => {
        // Drawn at full resolution: small fonts enlarged by the canvas scale
        // come out with uneven letter spacing.
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        let pixels = size * SCALE;
        ctx.font = font(weight, pixels);
        while (pixels > 6 * SCALE && ctx.measureText(value).width > maxWidth * SCALE) {
            pixels -= 1;
            ctx.font = font(weight, pixels);
        }
        ctx.fillStyle = color;
        ctx.textAlign = align;
        ctx.textBaseline = 'middle';
        ctx.fillText(value, x * SCALE, y * SCALE, maxWidth * SCALE);
        ctx.restore();
    };
    const grey = background?.light ? '#555555' : '#bbbbbb';

    // Stack the sections that have albums, and centre the stack vertically
    const smallRows = Math.ceil(Math.max(0, top.length - 3) / 2);
    const smallHeight = smallRows * SMALL + Math.max(0, smallRows - 1) * SMALL_ROW_GAP;
    const sections = [title ? TITLE_HEIGHT : 0, HERO, HERO_TEXT_HEIGHT,
        top.length > 1 ? MEDIUM_BLOCK_HEIGHT : 0, smallHeight].filter(h => h > 0);
    let y = (HEIGHT - sections.reduce((sum, h) => sum + h, 0) - GAP * (sections.length - 1)) / 2;

    if (title) {
        text(title, CENTER, y + TITLE_HEIGHT / 2, WIDTH - MARGIN * 2, 800, 26, textColor);
        y += TITLE_HEIGHT + GAP;
    }

    // Number one
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
    ctx.shadowBlur = 40 * SCALE;
    ctx.shadowOffsetY = 12 * SCALE;
    ctx.fillStyle = '#000000';
    ctx.fillRect(CENTER - HERO / 2, y, HERO, HERO);
    ctx.restore();
    cover(0, CENTER - HERO / 2, y, HERO);
    y += HERO + GAP;
    text(top[0].name, CENTER, y + 9, WIDTH - MARGIN * 2, 800, 15, textColor);
    text(top[0].artist, CENTER, y + 26, WIDTH - MARGIN * 2, 400, 13, grey);
    y += HERO_TEXT_HEIGHT + GAP;

    // Two and three, side by side (a lone second album is centred)
    const medium = top.slice(1, 3);
    medium.forEach((album, i) => {
        const x = CENTER + (medium.length === 1 ? 0 : (i === 0 ? -1 : 1) * (MEDIUM / 2 + 14));
        cover(i + 1, x - MEDIUM / 2, y, MEDIUM);
        text(album.name, x, y + MEDIUM + 11, MEDIUM, 600, 11, textColor);
        text(album.artist, x, y + MEDIUM + 24, MEDIUM, 400, 10, grey);
    });
    if (medium.length) y += MEDIUM_BLOCK_HEIGHT + GAP;

    // Four to nine: mirrored columns, so the covers meet in the middle
    top.slice(3).forEach((album, i) => {
        const left = i % 2 === 0;
        const rowY = y + Math.floor(i / 2) * (SMALL + SMALL_ROW_GAP);
        const coverX = left ? CENTER - 5 - SMALL : CENTER + 5;
        const textX = left ? coverX - 6 : coverX + SMALL + 6;
        const maxWidth = CENTER - 5 - SMALL - 6 - MARGIN;
        cover(i + 3, coverX, rowY, SMALL);
        text(album.name, textX, rowY + 13, maxWidth, 600, 11, textColor, left ? 'right' : 'left');
        text(album.artist, textX, rowY + 26, maxWidth, 400, 10, grey, left ? 'right' : 'left');
    });

    return canvas;
}
