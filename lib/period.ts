// A "period" is what the Year selector holds: 'all', a year ('2024') or a
// decade ('2020s').

export function isPeriod(value: string): boolean {
    return value === 'all' || /^\d{4}$/.test(value) || /^\d{3}0s$/.test(value);
}

// [first year, year after the last one], or null when unrestricted. Compares
// correctly against 'YYYY-MM' release dates as plain strings.
export function periodBounds(period: string | null): [string, string] | null {
    if (!period || period === 'all') return null;
    const start = parseInt(period, 10);
    return [String(start), String(start + (period.endsWith('s') ? 10 : 1))];
}

export function inPeriod(year: string, period: string): boolean {
    const bounds = periodBounds(period);
    return !bounds || (year >= bounds[0] && year < bounds[1]);
}

export function decadesOf(years: string[]): string[] {
    return Array.from(new Set(years.map(y => `${y.slice(0, 3)}0s`))).sort().reverse();
}
