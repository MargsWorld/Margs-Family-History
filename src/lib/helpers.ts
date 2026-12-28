/**
 * Shared helpers for base-path-safe URLs, formatting life dates, and family labels.
 */

export const BASE = import.meta.env.BASE_URL.endsWith('/')
  ? import.meta.env.BASE_URL
  : `${import.meta.env.BASE_URL}/`;

export function withBase(path: string | null | undefined): string {
  if (!path) return '';
  if (path.startsWith('http://') || path.startsWith('https://') || path.startsWith('mailto:') || path.startsWith('data:')) {
    return path;
  }
  const clean = path.startsWith('/') ? path.slice(1) : path;
  return `${BASE}${clean}`;
}

export function formatDates(birthYear?: string | number | null, deathYear?: string | number | null): string {
  const b = birthYear ? String(birthYear).trim() : '';
  const d = deathYear ? String(deathYear).trim() : '';
  if (b && d) return `${b}–${d}`;
  if (b) return `b. ${b}`;
  if (d) return `d. ${d}`;
  return '';
}

export function generationLabel(gen?: number | null): string {
  switch (gen) {
    case -3: return 'Great-Grandchildren';
    case -2: return 'Grandchildren';
    case -1: return 'Children';
    case 0: return 'Self';
    case 1: return 'Parents';
    case 2: return 'Grandparents';
    case 3: return 'Great-Grandparents';
    case 4: return '2× Great-Grandparents';
    case 5: return '3× Great-Grandparents';
    case 6: return '4× Great-Grandparents';
    default:
      if (gen != null && gen < -3) return `${Math.abs(gen) - 2}× Great-Grandchildren`;
      if (gen != null && gen > 6) return `${gen - 2}× Great-Grandparents`;
      return `Generation ${gen ?? ''}`;
  }
}

export function extractExcerpt(md: string | undefined | null, fallback = '', maxLen = 155): string {
  const raw = (md && md.trim()) || fallback || '';
  const plain = raw
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#+\s+/gm, '')
    .replace(/[*_`>#]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (plain.length <= maxLen) return plain;
  return plain.slice(0, maxLen).replace(/\s+\S*$/, '') + '…';
}
