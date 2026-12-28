import type { CollectionEntry } from 'astro:content';

export type PersonEntry = CollectionEntry<'people'>;

/**
 * Determine automatically whether a person has biographical content or notes.
 * Removes the need for Marg to manually tick a "Has Bio" checkbox in the CMS.
 */
export function hasStoryContent(person: PersonEntry): boolean {
  const bodyLen = (person.body ?? '').trim().length;
  const noteLen = (person.data.sidebarNote ?? '').trim().length;
  return bodyLen > 0 || noteLen > 0 || Boolean(person.data.hasBio);
}

/**
 * Compute each person's generation automatically relative to `rootId` using BFS:
 *   0  = root person
 *  +1  = parents
 *  +2  = grandparents
 *  -1  = children
 *  -2  = grandchildren
 * Falls back to any stored `generation` value only for disconnected people.
 */
export function computeGenerations(
  people: PersonEntry[],
  rootId: string
): Map<string, number> {
  const byId = new Map<string, PersonEntry>(people.map((p) => [p.id, p]));
  const childrenMap = new Map<string, string[]>();

  for (const p of people) {
    for (const parentId of [p.data.father, p.data.mother]) {
      if (parentId && byId.has(parentId)) {
        const list = childrenMap.get(parentId) ?? [];
        if (!list.includes(p.id)) list.push(p.id);
        childrenMap.set(parentId, list);
      }
    }
  }

  const genMap = new Map<string, number>();
  const startId = byId.has(rootId) ? rootId : people[0]?.id;

  if (startId) {
    const queue: Array<{ id: string; gen: number }> = [{ id: startId, gen: 0 }];
    genMap.set(startId, 0);

    while (queue.length > 0) {
      const { id, gen } = queue.shift()!;
      const person = byId.get(id);
      if (!person) continue;

      // Ancestors (upward = +1)
      for (const parentId of [person.data.father, person.data.mother]) {
        if (parentId && byId.has(parentId) && !genMap.has(parentId)) {
          genMap.set(parentId, gen + 1);
          queue.push({ id: parentId, gen: gen + 1 });
        }
      }

      // Descendants (downward = -1)
      for (const childId of childrenMap.get(id) ?? []) {
        if (!genMap.has(childId)) {
          genMap.set(childId, gen - 1);
          queue.push({ id: childId, gen: gen - 1 });
        }
      }

      // Spouses stay in the same generation
      for (const spId of person.data.spouses ?? []) {
        if (byId.has(spId) && !genMap.has(spId)) {
          genMap.set(spId, gen);
          queue.push({ id: spId, gen });
        }
      }
    }
  }

  // Fallback for any disconnected people not yet linked on the tree
  for (const p of people) {
    if (!genMap.has(p.id)) {
      genMap.set(p.id, p.data.generation ?? 0);
    }
  }

  return genMap;
}
