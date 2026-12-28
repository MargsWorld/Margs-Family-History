/**
 * Marg's Family History — Cloudflare Worker Auth & GitHub Proxy
 *
 * Keeps the GitHub token completely hidden on Cloudflare so Marg only enters
 * a simple family password once on https://margsworld.github.io/Margs-Family-History/admin/.
 * Uses GitHub GraphQL to read ALL ~106 content files in ONE subrequest (well under
 * the Cloudflare Workers Free tier 50-subrequest limit).
 */

const SESSION_TTL_SECONDS = 60 * 60 * 24 * 180; // 180 days
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

// ---------------- Logging & JSON helpers ----------------
function logEvent(level, event, details = {}) {
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, event, ...details }));
}

function getCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  };
  if (origin && allowed.includes(origin)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

function jsonResponse(request, env, status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...getCorsHeaders(request, env),
    },
  });
}

// ---------------- Base64URL & Web Crypto helpers ----------------
function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(str) {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function utf8ToBase64(str) {
  const bytes = textEncoder.encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

/**
 * Constant-time string comparison via SHA-256 digests so neither length nor
 * prefix mismatches leak timing information.
 */
export async function timingSafeEqualStr(a, b) {
  const hashA = await crypto.subtle.digest('SHA-256', textEncoder.encode(String(a ?? '')));
  const hashB = await crypto.subtle.digest('SHA-256', textEncoder.encode(String(b ?? '')));
  if (typeof crypto.subtle.timingSafeEqual === 'function') {
    return crypto.subtle.timingSafeEqual(hashA, hashB);
  }
  // Fallback constant-time XOR for environments without timingSafeEqual
  const va = new Uint8Array(hashA);
  const vb = new Uint8Array(hashB);
  let diff = va.length ^ vb.length;
  for (let i = 0; i < va.length && i < vb.length; i++) diff |= va[i] ^ vb[i];
  return diff === 0;
}

async function getHmacKey(env) {
  const secretSource =
    env.SESSION_SECRET && String(env.SESSION_SECRET).trim().length > 0
      ? String(env.SESSION_SECRET)
      : `${env.ADMIN_PASSWORD || ''}:${env.GITHUB_TOKEN || ''}`;
  const keyDigest = await crypto.subtle.digest('SHA-256', textEncoder.encode(secretSource));
  return crypto.subtle.importKey('raw', keyDigest, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function signSessionToken(env, nowSec = Math.floor(Date.now() / 1000)) {
  const header = bytesToBase64Url(textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const payload = bytesToBase64Url(
    textEncoder.encode(JSON.stringify({ sub: 'margs-admin', iat: nowSec, exp: nowSec + SESSION_TTL_SECONDS }))
  );
  const signingInput = `${header}.${payload}`;
  const key = await getHmacKey(env);
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, textEncoder.encode(signingInput)));
  return `${signingInput}.${bytesToBase64Url(sig)}`;
}

export async function verifySessionToken(token, env, nowSec = Math.floor(Date.now() / 1000)) {
  if (!token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [header, payload, sigB64] = parts;
  const signingInput = `${header}.${payload}`;
  try {
    const key = await getHmacKey(env);
    const sigBytes = base64UrlToBytes(sigB64);
    const ok = await crypto.subtle.verify('HMAC', key, sigBytes, textEncoder.encode(signingInput));
    if (!ok) return false;
    const data = JSON.parse(textDecoder.decode(base64UrlToBytes(payload)));
    return data.sub === 'margs-admin' && typeof data.exp === 'number' && data.exp > nowSec;
  } catch {
    return false;
  }
}

async function isAuthorized(request, env) {
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  return verifySessionToken(auth.slice(7).trim(), env);
}

// ---------------- Path Validation & Filename Hygiene ----------------
export function validateContentPath(rawPath, { allowDeleteOnly = false } = {}) {
  const p = String(rawPath || '').replace(/\\/g, '/').trim();
  if (!p || p.includes('..') || p.includes('\0') || p.startsWith('/')) return null;
  if (allowDeleteOnly) {
    if (!p.startsWith('src/content/people/') && !p.startsWith('src/content/stories/')) return null;
  } else {
    if (!p.startsWith('src/content/')) return null;
  }
  if (!p.endsWith('.md') && !p.endsWith('.json')) return null;
  return p;
}

export function sanitizeUploadFilename(name) {
  const clean = String(name || 'photo.webp').trim();
  const dot = clean.lastIndexOf('.');
  const rawStem = dot > 0 ? clean.slice(0, dot) : clean;
  const rawExt = dot > 0 ? clean.slice(dot).toLowerCase() : '.webp';
  const ext = /^\.(webp|jpg|jpeg|png|gif)$/.test(rawExt) ? rawExt : '.webp';
  const stem = rawStem.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'photo';
  return `${stem}-${Date.now().toString(36)}${ext}`;
}

// ---------------- GitHub Helpers ----------------
async function ghFetch(env, path, options = {}) {
  if (!env.GITHUB_TOKEN) {
    throw new Error('GITHUB_TOKEN secret has not been added on Cloudflare yet.');
  }
  const url = `https://api.github.com${path}`;
  return fetch(url, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      'User-Agent': 'margs-family-admin-worker/1.0',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
}

export function parseGraphqlContent(gqlJson, repoMeta) {
  const repo = gqlJson?.data?.repository;
  if (!repo) throw new Error('Unexpected GitHub GraphQL response');

  const mapTree = (treeObj, subDir) =>
    (treeObj?.entries || [])
      .filter((e) => e.name.endsWith('.md') && typeof e.object?.text === 'string')
      .map((e) => ({
        id: e.name.slice(0, -3),
        path: `src/content/${subDir}/${e.name}`,
        raw: e.object.text,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));

  let settingsData = {};
  if (typeof repo.settings?.text === 'string') {
    try {
      settingsData = JSON.parse(repo.settings.text);
    } catch {
      settingsData = {};
    }
  }

  return {
    people: mapTree(repo.people, 'people'),
    stories: mapTree(repo.stories, 'stories'),
    pages: mapTree(repo.pages, 'pages'),
    settings: {
      id: 'site',
      path: 'src/content/settings/site.json',
      data: settingsData,
    },
    repo: repoMeta,
  };
}

async function fetchAllContentFromGitHub(env) {
  const owner = env.GITHUB_OWNER;
  const name = env.GITHUB_REPO;
  const branch = env.GITHUB_BRANCH || 'main';

  const query = `
    query($owner: String!, $name: String!, $peopleExpr: String!, $storiesExpr: String!, $pagesExpr: String!, $settingsExpr: String!) {
      repository(owner: $owner, name: $name) {
        people: object(expression: $peopleExpr) { ... on Tree { entries { name object { ... on Blob { text } } } } }
        stories: object(expression: $storiesExpr) { ... on Tree { entries { name object { ... on Blob { text } } } } }
        pages: object(expression: $pagesExpr) { ... on Tree { entries { name object { ... on Blob { text } } } } }
        settings: object(expression: $settingsExpr) { ... on Blob { text } }
      }
    }
  `;

  const res = await ghFetch(env, '/graphql', {
    method: 'POST',
    body: JSON.stringify({
      query,
      variables: {
        owner,
        name,
        peopleExpr: `${branch}:src/content/people`,
        storiesExpr: `${branch}:src/content/stories`,
        pagesExpr: `${branch}:src/content/pages`,
        settingsExpr: `${branch}:src/content/settings/site.json`,
      },
    }),
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`GitHub GraphQL error (${res.status}): ${text.slice(0, 200)}`);
  }
  const gqlJson = await res.json();
  if (gqlJson.errors?.length) {
    throw new Error(gqlJson.errors[0].message || 'GitHub GraphQL query failed');
  }
  return parseGraphqlContent(gqlJson, { owner, name, branch });
}

async function readJsonBody(request, maxBytes = 8 * 1024 * 1024) {
  const len = Number(request.headers.get('Content-Length') || '0');
  if (len > maxBytes) throw new Error('Request payload too large');
  const raw = await request.text();
  if (raw.length > maxBytes) throw new Error('Request payload too large');
  return JSON.parse(raw || '{}');
}

// ---------------- Worker Entrypoint ----------------
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: getCorsHeaders(request, env) });
    }

    try {
      const owner = env.GITHUB_OWNER;
      const repo = env.GITHUB_REPO;
      const branch = env.GITHUB_BRANCH || 'main';

      // Public health check
      if (request.method === 'GET' && path === '/api/ping') {
        return jsonResponse(request, env, 200, {
          ok: true,
          mode: 'worker',
          repo: `${owner}/${repo}`,
          branch,
        });
      }

      // Public login endpoint (checks family password with constant-time compare)
      if (request.method === 'POST' && path === '/api/login') {
        if (!env.ADMIN_PASSWORD) {
          logEvent('error', 'missing_admin_password');
          return jsonResponse(request, env, 500, { error: 'ADMIN_PASSWORD secret is not configured yet.' });
        }
        const body = await readJsonBody(request, 16 * 1024);
        const ok = await timingSafeEqualStr(body.password || '', env.ADMIN_PASSWORD);
        if (!ok) {
          logEvent('warn', 'login_failed');
          return jsonResponse(request, env, 401, { error: 'Incorrect family password.' });
        }
        const token = await signSessionToken(env);
        logEvent('info', 'login_ok');
        return jsonResponse(request, env, 200, { ok: true, token });
      }

      // All remaining routes require valid signed session token
      if (!(await isAuthorized(request, env))) {
        return jsonResponse(request, env, 401, { error: 'Please sign in with the family password.' });
      }

      // Live read-back of ALL content files in 1 GraphQL request
      if (request.method === 'GET' && path === '/api/data') {
        const payload = await fetchAllContentFromGitHub(env);
        logEvent('info', 'data_fetched', { people: payload.people.length, stories: payload.stories.length });
        return jsonResponse(request, env, 200, payload);
      }

      // Save / create Markdown or JSON content file
      if (request.method === 'POST' && path === '/api/save') {
        const body = await readJsonBody(request, 4 * 1024 * 1024);
        const safePath = validateContentPath(body.path);
        if (!safePath) return jsonResponse(request, env, 400, { error: 'Invalid content file path.' });

        let sha;
        const headRes = await ghFetch(env, `/repos/${owner}/${repo}/contents/${safePath}?ref=${encodeURIComponent(branch)}`);
        if (headRes.ok) {
          const existing = await headRes.json();
          sha = existing.sha;
        }

        const commitRes = await ghFetch(env, `/repos/${owner}/${repo}/contents/${safePath}`, {
          method: 'PUT',
          body: JSON.stringify({
            message: String(body.message || `Update ${safePath}`).slice(0, 120),
            content: utf8ToBase64(String(body.content ?? '')),
            branch,
            ...(sha ? { sha } : {}),
          }),
        });
        const commitJson = await commitRes.json().catch(() => ({}));
        if (!commitRes.ok) {
          logEvent('error', 'save_failed', { path: safePath, status: commitRes.status });
          return jsonResponse(request, env, commitRes.status, { error: commitJson.message || 'GitHub save failed.' });
        }
        logEvent('info', 'save_ok', { path: safePath });
        return jsonResponse(request, env, 200, { ok: true, path: safePath, commitSha: commitJson.commit?.sha || null });
      }

      // Delete person or story Markdown file
      if (request.method === 'POST' && path === '/api/delete') {
        const body = await readJsonBody(request, 64 * 1024);
        const safePath = validateContentPath(body.path, { allowDeleteOnly: true });
        if (!safePath) return jsonResponse(request, env, 400, { error: 'Only people or stories can be deleted.' });

        const headRes = await ghFetch(env, `/repos/${owner}/${repo}/contents/${safePath}?ref=${encodeURIComponent(branch)}`);
        if (!headRes.ok) {
          return jsonResponse(request, env, 404, { error: 'File not found on GitHub.' });
        }
        const existing = await headRes.json();
        const delRes = await ghFetch(env, `/repos/${owner}/${repo}/contents/${safePath}`, {
          method: 'DELETE',
          body: JSON.stringify({
            message: String(body.message || `Delete ${safePath}`).slice(0, 120),
            sha: existing.sha,
            branch,
          }),
        });
        const delJson = await delRes.json().catch(() => ({}));
        if (!delRes.ok) {
          logEvent('error', 'delete_failed', { path: safePath, status: delRes.status });
          return jsonResponse(request, env, delRes.status, { error: delJson.message || 'GitHub delete failed.' });
        }
        logEvent('info', 'delete_ok', { path: safePath });
        return jsonResponse(request, env, 200, { ok: true, path: safePath });
      }

      // Upload client-resized photo to public/images/uploads/
      if (request.method === 'POST' && path === '/api/upload') {
        const body = await readJsonBody(request, 8 * 1024 * 1024);
        const b64 = String(body.base64 || '').replace(/^data:[^;]+;base64,/, '').trim();
        if (!b64) return jsonResponse(request, env, 400, { error: 'Empty image payload.' });

        const filename = sanitizeUploadFilename(body.filename);
        const targetPath = `public/images/uploads/${filename}`;
        const upRes = await ghFetch(env, `/repos/${owner}/${repo}/contents/${targetPath}`, {
          method: 'PUT',
          body: JSON.stringify({
            message: `Upload photo ${filename}`,
            content: b64,
            branch,
          }),
        });
        const upJson = await upRes.json().catch(() => ({}));
        if (!upRes.ok) {
          logEvent('error', 'upload_failed', { filename, status: upRes.status });
          return jsonResponse(request, env, upRes.status, { error: upJson.message || 'Image upload failed.' });
        }
        logEvent('info', 'upload_ok', { filename });
        return jsonResponse(request, env, 200, { ok: true, url: `/images/uploads/${filename}`, filename });
      }

      // Check latest GitHub Actions Pages deploy status
      if (request.method === 'GET' && path === '/api/deploy-status') {
        const runsRes = await ghFetch(env, `/repos/${owner}/${repo}/actions/runs?branch=${encodeURIComponent(branch)}&per_page=1`);
        if (!runsRes.ok) {
          return jsonResponse(request, env, 200, { status: 'unknown', conclusion: null, updatedAt: null, htmlUrl: null });
        }
        const runsJson = await runsRes.json();
        const run = runsJson.workflow_runs?.[0];
        if (!run) {
          return jsonResponse(request, env, 200, { status: 'unknown', conclusion: null, updatedAt: null, htmlUrl: null });
        }
        return jsonResponse(request, env, 200, {
          status: run.status,
          conclusion: run.conclusion,
          createdAt: run.created_at,
          updatedAt: run.updated_at,
          htmlUrl: run.html_url,
        });
      }

      return jsonResponse(request, env, 404, { error: 'Endpoint not found.' });
    } catch (err) {
      logEvent('error', 'worker_exception', { message: err?.message || String(err) });
      return jsonResponse(request, env, 500, { error: err?.message || 'Internal Worker error.' });
    }
  },
};
