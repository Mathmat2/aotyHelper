// Shared by the image and story exports: cover loading, backgrounds and the
// colours taken from the covers.

export interface ExportAlbum {
    name: string;
    artist: string;
    imageUrl: string | null;
}

export interface Background {
    angle: number;       // CSS linear-gradient angle
    colors: string[];    // one colour = flat background
    light?: boolean;     // light backgrounds need dark text
}

export const PRESETS: Record<string, Background> = {
    Dusk: { angle: 135, colors: ['#2b1055', '#5a6fb0'] },
    Ember: { angle: 160, colors: ['#1f0a0a', '#8e2c1d', '#b8661f'] },
    Forest: { angle: 145, colors: ['#06201b', '#1f6f54'] },
    Ocean: { angle: 170, colors: ['#020c1f', '#0b4f6c', '#12867f'] },
    Plum: { angle: 125, colors: ['#16081f', '#6b1e5c', '#a8446a'] },
    Graphite: { angle: 180, colors: ['#2a2d33', '#0b0c0e'] },
    Black: { angle: 180, colors: ['#000000'] },
    White: { angle: 180, colors: ['#ffffff'], light: true },
};

// Dark, related hues, so that white text stays readable
export function randomBackground(): Background {
    const hue = Math.random() * 360;
    const step = 30 + Math.random() * 60;
    const stop = (i: number, saturation: number, lightness: number) =>
        `hsl(${Math.round((hue + step * i) % 360)}, ${saturation}%, ${lightness}%)`;
    return { angle: Math.round(100 + Math.random() * 100), colors: [stop(0, 60, 10), stop(1, 55, 22), stop(2, 60, 32)] };
}

export function paintBackground(ctx: CanvasRenderingContext2D, { angle, colors }: Background, width: number, height: number) {
    if (colors.length === 1) {
        ctx.fillStyle = colors[0];
    } else {
        const radians = angle * Math.PI / 180;
        const dx = Math.sin(radians);
        const dy = -Math.cos(radians);
        const half = (Math.abs(width * dx) + Math.abs(height * dy)) / 2;
        const gradient = ctx.createLinearGradient(
            width / 2 - dx * half, height / 2 - dy * half, width / 2 + dx * half, height / 2 + dy * half);
        colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
        ctx.fillStyle = gradient;
    }
    ctx.fillRect(0, 0, width, height);
}

// Kept between redraws, so that the live preview doesn't download covers again
const images = new Map<string, Promise<HTMLImageElement | null>>();

export function loadImage(url: string | null): Promise<HTMLImageElement | null> {
    if (!url) return Promise.resolve(null);
    let image = images.get(url);
    if (!image) {
        image = new Promise(resolve => {
            const img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = () => resolve(img);
            img.onerror = () => {
                images.delete(url); // try again next time
                resolve(null);
            };
            img.src = url;
        });
        images.set(url, image);
    }
    return image;
}

export async function loadFonts(fonts: string[], text: string) {
    // allSettled: the fallback font is a local Arial, and loading it fails on
    // devices without Arial. The export must carry on there.
    await Promise.allSettled(fonts.map(font => document.fonts.load(font, text)));
}

/**
 * Gradients made of the most prominent colours of the covers, darkened. The
 * first one uses the three strongest colours; the others rotate through the
 * rest. Covers without colour give a single grey gradient.
 */
export async function coverBackgrounds(urls: (string | null)[]): Promise<Background[]> {
    const loaded = await Promise.all(urls.map(loadImage));
    // Twelve 30-degree hue buckets, weighted by how colourful each pixel is
    const buckets = Array.from({ length: 12 }, () => ({ weight: 0, x: 0, y: 0, saturation: 0 }));
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 24;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    for (const img of loaded) {
        if (!img || !ctx) continue;
        ctx.drawImage(img, 0, 0, 24, 24);
        const data = ctx.getImageData(0, 0, 24, 24).data;
        for (let i = 0; i < data.length; i += 4) {
            const [r, g, b] = [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255];
            const max = Math.max(r, g, b);
            const chroma = max - Math.min(r, g, b);
            if (chroma < 0.12 || max < 0.15) continue; // greys and near-blacks
            const hue = 60 * (max === r ? ((g - b) / chroma + 6) % 6 : max === g ? (b - r) / chroma + 2 : (r - g) / chroma + 4);
            const bucket = buckets[Math.floor(hue / 30) % 12];
            const weight = chroma * chroma;
            bucket.weight += weight;
            bucket.x += weight * Math.cos(hue * Math.PI / 180);
            bucket.y += weight * Math.sin(hue * Math.PI / 180);
            bucket.saturation += weight * (chroma / max);
        }
    }

    const total = buckets.reduce((sum, b) => sum + b.weight, 0);
    const found = buckets
        .filter(b => b.weight > 0)
        .sort((a, b) => b.weight - a.weight)
        .filter((b, i) => i < 3 || b.weight / total > 0.05)
        .slice(0, 6)
        .map(b => ({
            hue: Math.round((Math.atan2(b.y, b.x) * 180 / Math.PI + 360) % 360),
            saturation: Math.round(Math.min(65, Math.max(30, 100 * b.saturation / b.weight))),
        }));
    if (!found.length) return [PRESETS.Graphite];

    return Array.from({ length: Math.min(4, found.length) }, (_, variant) => ({
        angle: [135, 160, 115, 200][variant],
        colors: [10, 20, 30].map((lightness, i) => {
            const { hue, saturation } = found[(i + variant) % found.length];
            return `hsl(${hue}, ${saturation}%, ${lightness}%)`;
        }),
    }));
}
