import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { extractExcerpt, formatDates, withBase } from '../lib/helpers';

export const GET: APIRoute = async () => {
  const people = await getCollection('people');
  const stories = await getCollection('stories');

  const items = [
    ...people.map((p) => ({
      type: 'Person',
      title: p.data.displayName || p.data.name,
      dates: formatDates(p.data.birthYear, p.data.deathYear),
      familyLine: p.data.familyLine || '',
      category: p.data.hasBio ? 'Biography' : 'Tree Ancestor',
      snippet: extractExcerpt(p.body, p.data.sidebarNote || `${p.data.familyLine || ''} family line`, 120),
      text: `${p.data.sidebarNote || ''} ${(p.body || '').slice(0, 600)}`,
      url: withBase(`/people/${p.id}/`),
    })),
    ...stories.map((s) => ({
      type: 'Story',
      title: s.data.title,
      dates: '',
      familyLine: '',
      category: s.data.category,
      snippet: extractExcerpt(s.body, s.data.sidebarNote || s.data.category, 120),
      text: `${s.data.sidebarNote || ''} ${(s.body || '').slice(0, 600)}`,
      url: withBase(`/stories/${s.id}/`),
    })),
  ];

  return new Response(JSON.stringify(items), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
