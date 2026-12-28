import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'astro/config';
import sitemap from '@astrojs/sitemap';

const site = process.env.ASTRO_SITE ?? 'https://margs-family-history.danparise.workers.dev';
const base = process.env.ASTRO_BASE ?? '/';
const normalizedBase = base.endsWith('/') ? base : `${base}/`;
const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));

/**
 * Prefix root-relative `/images/...` and internal route URLs emitted from Markdown
 * so newly uploaded photos and internal links always work on GitHub Pages subpath hosting.
 */
function rehypePrefixBase() {
  const prefixUrl = (val) => {
    if (typeof val !== 'string' || normalizedBase === '/') return val;
    if (
      val.startsWith('/') &&
      !val.startsWith('//') &&
      !val.startsWith(normalizedBase) &&
      (val.startsWith('/images/') ||
        val.startsWith('/theme/') ||
        val.startsWith('/people/') ||
        val.startsWith('/stories/') ||
        val.startsWith('/family-tree') ||
        val.startsWith('/photos') ||
        val.startsWith('/bibliography') ||
        val.startsWith('/help') ||
        val.startsWith('/admin'))
    ) {
      return normalizedBase + val.slice(1);
    }
    return val;
  };

  const walk = (node) => {
    if (!node || typeof node !== 'object') return;
    if (node.type === 'element' && node.properties) {
      if (node.properties.src) node.properties.src = prefixUrl(node.properties.src);
      if (node.properties.href) node.properties.href = prefixUrl(node.properties.href);
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  };

  return (tree) => walk(tree);
}

/**
 * Tiny dev-only Vite middleware powering instant live saves in `/admin/`
 * while running `astro dev`. Zero impact on static `astro build` output.
 */
function localAdminApiPlugin() {
  const contentRoot = path.resolve(PROJECT_ROOT, 'src', 'content');
  const uploadsRoot = path.resolve(PROJECT_ROOT, 'public', 'images', 'uploads');

  const isInside = (target, parent) => {
    const rel = path.relative(parent, target);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  };

  const parseJsonBody = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      req.on('data', (chunk) => {
        total += chunk.length;
        if (total > 20 * 1024 * 1024) {
          reject(new Error('Payload too large'));
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });
      req.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });

  const sendJson = (res, status, payload) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(payload));
  };

  const slugifyFile = (name) => {
    const ext = path.extname(name || '').toLowerCase().replace(/[^a-z0-9.]/g, '') || '.webp';
    const stem = path.basename(name || 'photo', path.extname(name || ''))
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'photo';
    return `${stem}${ext}`;
  };

  const listDirFiles = (subDir, ext) => {
    const dir = path.join(contentRoot, subDir);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(ext))
      .sort()
      .map((f) => ({
        id: f.slice(0, -ext.length),
        path: `src/content/${subDir}/${f}`,
        raw: fs.readFileSync(path.join(dir, f), 'utf8'),
      }));
  };

  return {
    name: 'margs-local-admin-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const urlPath = (req.url || '').split('?')[0];
        if (!urlPath.startsWith('/__admin-api/')) return next();

        try {
          if (req.method === 'GET' && urlPath === '/__admin-api/ping') {
            return sendJson(res, 200, { ok: true, mode: 'local' });
          }

          if (req.method === 'GET' && urlPath === '/__admin-api/data') {
            const settingsPath = path.join(contentRoot, 'settings', 'site.json');
            const settingsRaw = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath, 'utf8') : '{}';
            return sendJson(res, 200, {
              people: listDirFiles('people', '.md'),
              stories: listDirFiles('stories', '.md'),
              pages: listDirFiles('pages', '.md'),
              settings: {
                id: 'site',
                path: 'src/content/settings/site.json',
                data: JSON.parse(settingsRaw),
              },
              repo: {
                owner: 'MargsWorld',
                name: 'Margs-Family-History',
                branch: 'main',
              },
            });
          }

          if (req.method === 'POST' && urlPath === '/__admin-api/save') {
            const body = await parseJsonBody(req);
            const relPath = String(body.path || '').replace(/\\/g, '/');
            if (!relPath.startsWith('src/content/') || relPath.includes('..')) {
              return sendJson(res, 400, { error: 'Invalid path' });
            }
            const absTarget = path.resolve(PROJECT_ROOT, relPath);
            if (!isInside(absTarget, contentRoot)) {
              return sendJson(res, 403, { error: 'Write path outside src/content' });
            }
            fs.mkdirSync(path.dirname(absTarget), { recursive: true });
            fs.writeFileSync(absTarget, String(body.content ?? ''), 'utf8');
            return sendJson(res, 200, { ok: true, path: relPath });
          }

          if (req.method === 'POST' && urlPath === '/__admin-api/delete') {
            const body = await parseJsonBody(req);
            const relPath = String(body.path || '').replace(/\\/g, '/');
            if (
              (!relPath.startsWith('src/content/people/') && !relPath.startsWith('src/content/stories/')) ||
              relPath.includes('..')
            ) {
              return sendJson(res, 400, { error: 'Only people/stories can be deleted' });
            }
            const absTarget = path.resolve(PROJECT_ROOT, relPath);
            if (!isInside(absTarget, contentRoot)) {
              return sendJson(res, 403, { error: 'Delete path outside allowed directory' });
            }
            if (fs.existsSync(absTarget)) fs.unlinkSync(absTarget);
            return sendJson(res, 200, { ok: true, path: relPath });
          }

          if (req.method === 'POST' && urlPath === '/__admin-api/upload') {
            const body = await parseJsonBody(req);
            const safeName = slugifyFile(String(body.filename || 'photo.webp'));
            const b64 = String(body.base64 || '').replace(/^data:[^;]+;base64,/, '');
            if (!b64) return sendJson(res, 400, { error: 'Empty image data' });
            fs.mkdirSync(uploadsRoot, { recursive: true });
            let outName = safeName;
            let absOut = path.resolve(uploadsRoot, outName);
            if (fs.existsSync(absOut)) {
              const ext = path.extname(safeName);
              const stem = path.basename(safeName, ext);
              outName = `${stem}-${Date.now().toString(36)}${ext}`;
              absOut = path.resolve(uploadsRoot, outName);
            }
            if (!isInside(absOut, uploadsRoot)) {
              return sendJson(res, 403, { error: 'Invalid upload destination' });
            }
            fs.writeFileSync(absOut, Buffer.from(b64, 'base64'));
            return sendJson(res, 200, { ok: true, url: `/images/uploads/${outName}`, filename: outName });
          }

          return sendJson(res, 404, { error: 'Not found' });
        } catch (err) {
          return sendJson(res, 500, { error: err?.message || 'Server error' });
        }
      });
    },
  };
}

export default defineConfig({
  site,
  base,
  output: 'static',
  trailingSlash: 'ignore',
  integrations: [sitemap()],
  vite: {
    plugins: [localAdminApiPlugin()],
  },
  markdown: {
    rehypePlugins: [rehypePrefixBase],
  },
});
