import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';

/**
 * Bulletproof Zod helpers so Sveltia CMS empty strings (""), cleared inputs,
 * or half-finished gallery items can never break a GitHub Actions build.
 */
const optStr = z
  .union([z.string(), z.number(), z.null(), z.undefined()])
  .transform((v) => {
    if (v == null) return null;
    const s = String(v).trim();
    return s.length > 0 ? s : null;
  });

const optInt = z
  .union([z.number(), z.string(), z.null(), z.undefined()])
  .transform((v) => {
    if (v == null || v === '') return null;
    const n = typeof v === 'number' ? v : Number.parseInt(String(v).trim(), 10);
    return Number.isFinite(n) ? Math.trunc(n) : null;
  });

const strList = z
  .union([z.array(z.union([z.string(), z.null(), z.undefined()])), z.null(), z.undefined()])
  .transform((arr) =>
    (arr ?? [])
      .map((item) => (typeof item === 'string' ? item.trim() : ''))
      .filter((s) => s.length > 0)
  );

const galleryItem = z.object({
  image: optStr,
  caption: optStr.transform((v) => v ?? ''),
  year: optStr,
});

const galleryList = z
  .union([z.array(galleryItem), z.null(), z.undefined()])
  .transform((arr) =>
    (arr ?? [])
      .filter((item): item is { image: string; caption: string; year: string | null } => Boolean(item.image))
  );

const people = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/people' }),
  schema: z.object({
    name: z.string().transform((s) => s.trim() || 'Unnamed Family Member'),
    displayName: optStr,
    birthYear: optStr,
    deathYear: optStr,
    birthPlace: optStr,
    familyLine: z.string().optional().nullable().catch('Other').transform((v) => (v && v.trim()) || 'Other'),
    generation: optInt,
    father: optStr,
    mother: optStr,
    spouses: strList,
    portrait: optStr,
    sidebarNote: optStr,
    gallery: galleryList,
    featuredStory: optStr,
    hasBio: z.boolean().optional().nullable().catch(false).transform((v) => Boolean(v)),
    legacySlug: optStr,
  }),
});

const STORY_CATEGORIES = [
  'Couple Biographies',
  'Family Origins',
  'War & Service',
  'Stories & Yarns',
  'Ephemera & Records',
] as const;

const stories = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/stories' }),
  schema: z.object({
    title: z.string().transform((s) => s.trim() || 'Untitled Story'),
    subtitle: optStr,
    category: z.enum(STORY_CATEGORIES).optional().nullable().catch('Stories & Yarns').transform((v) => v ?? 'Stories & Yarns'),
    relatedPeople: strList,
    coverImage: optStr,
    sidebarNote: optStr,
    gallery: galleryList,
    legacySlug: optStr,
  }),
});

const pages = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/pages' }),
  schema: z.object({
    title: z.string().transform((s) => s.trim() || 'Page'),
    subtitle: optStr,
    description: optStr,
    gallery: galleryList,
  }),
});

const settings = defineCollection({
  loader: glob({ pattern: '**/*.json', base: './src/content/settings' }),
  schema: z.object({
    siteTitle: z.string().default('Marg’s Family History'),
    siteTagline: z.string().default('Stories, Ancestors & Photographs'),
    footerText: z.string().default('Preserving our stories since 1997'),
    contactEmail: optStr,
    defaultTreeRoot: z.string().default('margaret-helen-stait'),
  }),
});

export const collections = { people, stories, pages, settings };
