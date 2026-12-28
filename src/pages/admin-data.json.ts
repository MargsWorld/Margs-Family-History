import type { APIRoute } from 'astro';
import { getCollection, getEntry } from 'astro:content';

export const GET: APIRoute = async () => {
  const people = await getCollection('people');
  const stories = await getCollection('stories');
  const pages = await getCollection('pages');
  const siteEntry = await getEntry('settings', 'site');

  const payload = {
    people: people
      .sort((a, b) => a.data.name.localeCompare(b.data.name))
      .map((p) => ({
        id: p.id,
        path: `src/content/people/${p.id}.md`,
        data: p.data,
        body: p.body ?? '',
      })),
    stories: stories
      .sort((a, b) => a.data.title.localeCompare(b.data.title))
      .map((s) => ({
        id: s.id,
        path: `src/content/stories/${s.id}.md`,
        data: s.data,
        body: s.body ?? '',
      })),
    pages: pages.map((pg) => ({
      id: pg.id,
      path: `src/content/pages/${pg.id}.md`,
      data: pg.data,
      body: pg.body ?? '',
    })),
    settings: {
      id: 'site',
      path: 'src/content/settings/site.json',
      data: siteEntry?.data ?? {
        siteTitle: 'Marg’s Family History',
        siteTagline: 'Stories, Ancestors & Photographs',
        footerText: 'Preserving our stories since 1997',
        contactEmail: 'embrace@westnet.com.au',
        defaultTreeRoot: 'margaret-helen-stait',
      },
    },
    repo: {
      owner: 'MargsWorld',
      name: 'Margs-Family-History',
      branch: 'main',
    },
  };

  return new Response(JSON.stringify(payload), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
};
