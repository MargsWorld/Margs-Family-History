/**
 * Marg's Family History — Custom Visual Admin Panel App
 * Dual-mode storage:
 *   1. Local Live Mode (when running `astro dev` on localhost): reads/writes src/content/*
 *      and public/images/uploads/* instantly via /__admin-api/* middleware.
 *   2. GitHub Pages Mode (when hosted on margsworld.github.io): reads snapshot JSON and
 *      commits Markdown + resized WebP images directly via GitHub Contents API (PAT in localStorage).
 */

const FAMILY_LINES = [
  'Stait', 'Benson', 'Edgar', 'Leckey', 'Lewis', 'Brimble', 'McKeown',
  'Moran', 'McManus', 'Bradley', 'Thompson', 'Cudbold', 'Hayward', 'Walker', 'Other',
];

const STORY_CATEGORIES = [
  'Couple Biographies',
  'Family Origins',
  'War & Service',
  'Stories & Yarns',
  'Ephemera & Records',
];

const cfg = JSON.parse(document.getElementById('adm-config')?.textContent || '{}');
const BASE = (cfg.base || '/').endsWith('/') ? cfg.base : `${cfg.base}/`;
const WORKER_URL = String(cfg.workerUrl || '').replace(/\/+$/, '');
const TOKEN_KEY = 'margs_fh_github_pat';
const SESSION_KEY = 'margs_fh_worker_session';

const state = {
  mode: 'checking', // 'local' | 'worker' | 'github'
  ghToken: localStorage.getItem(TOKEN_KEY) || '',
  workerToken: localStorage.getItem(SESSION_KEY) || '',
  deployPollTimer: null,
  people: [],   // [{ id, path, data, body }]
  stories: [],  // [{ id, path, data, body }]
  pages: [],    // [{ id, path, data, body }]
  settings: { id: 'site', path: 'src/content/settings/site.json', data: {} },
  repo: { owner: cfg.repoOwner || 'MargsWorld', name: cfg.repoName || 'Margs-Family-History', branch: cfg.repoBranch || 'main' },
  activeTab: 'tree',
  selectedPersonId: null,
  selectedStoryId: null,
  selectedPageId: 'welcome',
  treeRootId: 'margaret-helen-stait',
  treeSelectedId: null,
  treeTx: 40,
  treeTy: 40,
  treeScale: 0.72,
  treeWorldW: 1200,
  treeWorldH: 900,
  treeNodePos: new Map(),
};

// ---------------- Utility Helpers ----------------
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const slugify = (s) =>
  String(s || '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || `item-${Date.now().toString(36)}`;

const withBase = (p) => {
  if (!p) return '';
  if (/^(https?:|mailto:|data:|blob:)/.test(p)) return p;
  return BASE + String(p).replace(/^\/+/, '');
};

const formatDates = (b, d) => {
  const bs = (b || '').toString().trim();
  const ds = (d || '').toString().trim();
  if (bs && ds) return `${bs}–${ds}`;
  if (bs) return `b. ${bs}`;
  if (ds) return `d. ${ds}`;
  return '';
};

const initials = (name) =>
  String(name || '?').split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();

let toastTimer;
function showToast(msg, kind = 'ok') {
  const el = document.getElementById('adm-toast');
  if (!el) return;
  el.textContent = msg;
  el.className = `adm-toast is-${kind}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, kind === 'error' ? 6000 : 3800);
}

// Simple YAML frontmatter parser & serializer tailored to our clean schemas
function parseFrontmatter(raw) {
  const norm = String(raw || '').replace(/\r\n/g, '\n');
  if (!norm.startsWith('---\n')) return { data: {}, body: norm };
  const end = norm.indexOf('\n---', 4);
  if (end === -1) return { data: {}, body: norm };
  const fmText = norm.slice(4, end);
  const body = norm.slice(end + 4).replace(/^\n+/, '');
  const data = {};
  const lines = fmText.split('\n');
  let i = 0;

  const parseScalar = (s) => {
    const t = s.trim();
    if (t === '' || t === 'null' || t === '~') return null;
    if (t === 'true') return true;
    if (t === 'false') return false;
    if (t === '[]') return [];
    if (t.startsWith('"') && t.endsWith('"')) {
      try { return JSON.parse(t); } catch { return t.slice(1, -1); }
    }
    if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
    if (/^-?\d+$/.test(t)) return Number.parseInt(t, 10);
    return t;
  };

  while (i < lines.length) {
    const line = lines[i];
    const m = line.match(/^([A-Za-z0-9_]+):(.*)$/);
    if (!m) { i++; continue; }
    const key = m[1];
    const rest = m[2].trim();

    if (rest === '|-' || rest === '|') {
      const buf = [];
      i++;
      while (i < lines.length && (lines[i].startsWith('  ') || lines[i].trim() === '')) {
        buf.push(lines[i].startsWith('  ') ? lines[i].slice(2) : '');
        i++;
      }
      data[key] = buf.join('\n').trimEnd();
      continue;
    }

    if (rest === '') {
      const arr = [];
      i++;
      while (i < lines.length && lines[i].startsWith('  - ')) {
        const firstPart = lines[i].slice(4).trim();
        const objM = firstPart.match(/^([A-Za-z0-9_]+):(.*)$/);
        if (objM) {
          const obj = { [objM[1]]: parseScalar(objM[2]) };
          i++;
          while (i < lines.length && lines[i].startsWith('    ') && !lines[i].startsWith('  - ')) {
            const subM = lines[i].trim().match(/^([A-Za-z0-9_]+):(.*)$/);
            if (subM) obj[subM[1]] = parseScalar(subM[2]);
            i++;
          }
          arr.push(obj);
        } else {
          arr.push(parseScalar(firstPart));
          i++;
        }
      }
      data[key] = arr;
      continue;
    }

    data[key] = parseScalar(rest);
    i++;
  }
  return { data, body };
}

function serializeFrontmatter(data, body) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(data)) {
    if (v === undefined || v === null || v === '') continue;
    if (Array.isArray(v)) {
      if (v.length === 0) {
        lines.push(`${k}: []`);
      } else if (typeof v[0] === 'object' && v[0] !== null) {
        lines.push(`${k}:`);
        for (const item of v) {
          const entries = Object.entries(item).filter(([, iv]) => iv !== undefined && iv !== null);
          entries.forEach(([ik, iv], idx) => {
            lines.push(`${idx === 0 ? '  - ' : '    '}${ik}: ${JSON.stringify(iv)}`);
          });
        }
      } else {
        lines.push(`${k}:`);
        for (const item of v) lines.push(`  - ${JSON.stringify(item)}`);
      }
    } else if (typeof v === 'string' && v.includes('\n')) {
      lines.push(`${k}: |-`);
      for (const ln of v.split('\n')) lines.push(`  ${ln}`);
    } else if (typeof v === 'boolean' || typeof v === 'number') {
      lines.push(`${k}: ${v}`);
    } else {
      lines.push(`${k}: ${JSON.stringify(String(v))}`);
    }
  }
  lines.push('---');
  const trimmedBody = String(body || '').trim();
  return trimmedBody ? `${lines.join('\n')}\n\n${trimmedBody}\n` : `${lines.join('\n')}\n`;
}

// Simple client-side Markdown preview renderer
function renderMarkdownPreview(md) {
  let html = esc(md || '');
  html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, alt, src) => `<img src="${esc(withBase(src))}" alt="${esc(alt)}" style="max-width:100%;border:2px solid #fff;border-radius:3px;margin:10px 0;" />`);
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, text, href) => `<a href="${esc(withBase(href))}" target="_blank" rel="noopener">${text}</a>`);
  html = html.replace(/^### (.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^## (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^# (.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  const blocks = html.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
  return blocks
    .map((b) => {
      if (b.startsWith('<h') || b.startsWith('<blockquote') || b.startsWith('<img')) return b;
      if (b.split('\n').every((l) => l.startsWith('- '))) {
        return `<ul>${b.split('\n').map((l) => `<li>${l.slice(2)}</li>`).join('')}</ul>`;
      }
      return `<p>${b.replace(/\n/g, '<br/>')}</p>`;
    })
    .join('\n');
}

// Client-side image resize & WebP optimization (max 1800px, quality 0.85)
async function optimizeImageFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = reject;
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => resolve({ filename: file.name, base64: reader.result });
      img.onload = () => {
        const maxDim = 1800;
        let { width, height } = img;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        const dataUrl = canvas.toDataURL('image/webp', 0.85);
        const stem = (file.name || 'photo').replace(/\.[^.]+$/, '');
        resolve({ filename: `${slugify(stem)}.webp`, base64: dataUrl });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// ---------------- Dual-Mode Storage Adapter ----------------
function setStatus(kind, text) {
  const el = document.getElementById('adm-status');
  const tx = document.getElementById('adm-status-text');
  if (el) el.className = `adm-status is-${kind}`;
  if (tx) tx.textContent = text;
}

function applyLoadedRawPayload(payload) {
  state.people = (payload.people || [])
    .map((f) => ({ id: f.id, path: f.path, ...parseFrontmatter(f.raw) }))
    .sort((a, b) => String(a.data.name || a.id).localeCompare(String(b.data.name || b.id)));
  state.stories = (payload.stories || [])
    .map((f) => ({ id: f.id, path: f.path, ...parseFrontmatter(f.raw) }))
    .sort((a, b) => String(a.data.title || a.id).localeCompare(String(b.data.title || b.id)));
  state.pages = (payload.pages || []).map((f) => ({ id: f.id, path: f.path, ...parseFrontmatter(f.raw) }));
  state.settings = payload.settings || state.settings;
  state.repo = payload.repo || state.repo;
  state.treeRootId = state.settings.data?.defaultTreeRoot || 'margaret-helen-stait';
}

function setDeployPill(kind, text) {
  const pill = document.getElementById('adm-deploy-pill');
  const txt = document.getElementById('adm-deploy-text');
  if (!pill || !txt) return;
  pill.className = `adm-deploy-pill is-${kind}`;
  txt.textContent = text;
  pill.hidden = false;
}

async function fetchDeployStatus() {
  if (state.mode === 'worker' && state.workerToken) {
    const res = await fetch(`${WORKER_URL}/api/deploy-status`, {
      headers: { Authorization: `Bearer ${state.workerToken}` },
      cache: 'no-store',
    });
    if (!res.ok) return { status: 'unknown' };
    return res.json();
  }
  if (state.mode === 'github' && state.ghToken) {
    const runs = await ghApi(`actions/runs?branch=${encodeURIComponent(state.repo.branch)}&per_page=1`).catch(() => null);
    const run = runs?.workflow_runs?.[0];
    if (!run) return { status: 'unknown' };
    return {
      status: run.status,
      conclusion: run.conclusion,
      createdAt: run.created_at,
      updatedAt: run.updated_at,
    };
  }
  return { status: 'unknown' };
}

function startDeployPolling(savedAtMs = Date.now()) {
  if (state.mode === 'local') return;
  clearInterval(state.deployPollTimer);
  setDeployPill('publishing', 'Publishing to live site… (~1 min)');

  let attempts = 0;
  state.deployPollTimer = setInterval(async () => {
    attempts++;
    if (attempts > 24) {
      clearInterval(state.deployPollTimer);
      setDeployPill('live', 'Saved on GitHub — check site shortly');
      return;
    }
    try {
      const st = await fetchDeployStatus();
      if (st.status === 'unknown') {
        if (attempts >= 2) {
          clearInterval(state.deployPollTimer);
          setDeployPill('live', 'Saved on GitHub! Rebuilding (~1 min)');
        }
        return;
      }
      const runCreatedMs = st.createdAt ? Date.parse(st.createdAt) : 0;
      if (runCreatedMs >= savedAtMs - 15000 && st.status === 'completed') {
        clearInterval(state.deployPollTimer);
        if (st.conclusion === 'success') {
          setDeployPill('live', '✓ Live on website!');
        } else {
          setDeployPill('error', `Build finished: ${st.conclusion || 'check GitHub Actions'}`);
        }
      }
    } catch { /* retry next tick */ }
  }, 8000);
}

async function workerApi(apiPath, options = {}) {
  const res = await fetch(`${WORKER_URL}${apiPath}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(state.workerToken ? { Authorization: `Bearer ${state.workerToken}` } : {}),
      ...(options.headers || {}),
    },
  });
  const j = await res.json().catch(() => ({}));
  if (res.status === 401 && apiPath !== '/api/login') {
    state.workerToken = '';
    localStorage.removeItem(SESSION_KEY);
    updateWorkerBanner();
    throw new Error('Your session expired — please enter the family password again.');
  }
  if (!res.ok) throw new Error(j.error || `Worker error (${res.status})`);
  return j;
}

async function loadLiveFromGitHubGraphQL() {
  const { owner, name, branch } = state.repo;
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
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${state.ghToken}`,
      'Content-Type': 'application/json',
    },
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
  if (!res.ok) throw new Error(`GitHub GraphQL error (${res.status})`);
  const gql = await res.json();
  const repo = gql?.data?.repository;
  if (!repo) throw new Error('Unexpected GitHub response');
  const mapTree = (treeObj, sub) =>
    (treeObj?.entries || [])
      .filter((e) => e.name.endsWith('.md') && typeof e.object?.text === 'string')
      .map((e) => ({ id: e.name.slice(0, -3), path: `src/content/${sub}/${e.name}`, raw: e.object.text }));
  let settingsData = {};
  try { settingsData = JSON.parse(repo.settings?.text || '{}'); } catch {}
  applyLoadedRawPayload({
    people: mapTree(repo.people, 'people'),
    stories: mapTree(repo.stories, 'stories'),
    pages: mapTree(repo.pages, 'pages'),
    settings: { id: 'site', path: 'src/content/settings/site.json', data: settingsData },
    repo: state.repo,
  });
}

async function detectModeAndLoad() {
  try {
    const r = await fetch('/__admin-api/ping', { cache: 'no-store' });
    if (r.ok) {
      const j = await r.json();
      if (j.mode === 'local') {
        state.mode = 'local';
        setStatus('local', 'Local Live Mode (saves straight to disk)');
        await loadLocalData();
        return;
      }
    }
  } catch { /* Not running local Vite middleware */ }

  if (WORKER_URL) {
    state.mode = 'worker';
    updateWorkerBanner();
    if (state.workerToken) {
      try {
        const livePayload = await workerApi('/api/data');
        applyLoadedRawPayload(livePayload);
        return;
      } catch {
        // Fall through to snapshot preview if session expired or unreachable
      }
    }
    await loadSnapshotData();
    return;
  }

  state.mode = 'github';
  updateGitHubBanner();
  if (state.ghToken) {
    try {
      await loadLiveFromGitHubGraphQL();
      return;
    } catch { /* fallback to static snapshot */ }
  }
  await loadSnapshotData();
}

function updateWorkerBanner() {
  const banner = document.getElementById('adm-worker-banner');
  const title = document.getElementById('adm-worker-banner-title');
  const passInput = document.getElementById('adm-worker-pass');
  const loginBtn = document.getElementById('adm-worker-login');
  const logoutBtn = document.getElementById('adm-worker-logout');
  if (!banner) return;
  banner.hidden = false;
  if (state.workerToken) {
    setStatus('github', 'Signed in — live sync with GitHub');
    if (title) title.textContent = 'Signed in and ready to edit';
    if (passInput) passInput.hidden = true;
    if (loginBtn) loginBtn.hidden = true;
    if (logoutBtn) logoutBtn.hidden = false;
  } else {
    setStatus('warn', 'Enter family password to save changes');
    if (title) title.textContent = 'Enter Family Password to Edit';
    if (passInput) { passInput.hidden = false; passInput.value = ''; }
    if (loginBtn) loginBtn.hidden = false;
    if (logoutBtn) logoutBtn.hidden = true;
  }
}

function updateGitHubBanner() {
  const banner = document.getElementById('adm-github-banner');
  const logoutBtn = document.getElementById('adm-gh-logout');
  const tokenInput = document.getElementById('adm-gh-token');
  if (!banner) return;
  banner.hidden = false;
  if (state.ghToken) {
    setStatus('github', `Connected to GitHub (${state.repo.owner}/${state.repo.name})`);
    if (logoutBtn) logoutBtn.hidden = false;
    if (tokenInput) tokenInput.value = '••••••••••••••••';
  } else {
    setStatus('warn', 'Read-only preview — connect GitHub token to save');
    if (logoutBtn) logoutBtn.hidden = true;
    if (tokenInput) tokenInput.value = '';
  }
}

async function loadLocalData() {
  const res = await fetch('/__admin-api/data', { cache: 'no-store' });
  const payload = await res.json();
  applyLoadedRawPayload(payload);
}

async function loadSnapshotData() {
  const res = await fetch(cfg.snapshotUrl, { cache: 'no-store' });
  const payload = await res.json();
  state.people = payload.people || [];
  state.stories = payload.stories || [];
  state.pages = payload.pages || [];
  state.settings = payload.settings || state.settings;
  state.repo = payload.repo || state.repo;
  state.treeRootId = state.settings.data?.defaultTreeRoot || 'margaret-helen-stait';
}

async function ghApi(apiPath, options = {}) {
  if (!state.ghToken) throw new Error('Please connect your GitHub token at the top of the page first.');
  const res = await fetch(`https://api.github.com/repos/${state.repo.owner}/${state.repo.name}/${apiPath}`, {
    ...options,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${state.ghToken}`,
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.message || `GitHub API error (${res.status})`);
  }
  return res.json();
}

async function saveFile(filePath, content, message) {
  const savedAt = Date.now();
  if (state.mode === 'local') {
    const res = await fetch('/__admin-api/save', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath, content }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || 'Failed to save file locally');
    return j;
  }

  if (state.mode === 'worker') {
    const res = await workerApi('/api/save', {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content, message: message || `Update ${filePath}` }),
    });
    startDeployPolling(savedAt);
    return res;
  }

  // Direct GitHub Contents API
  let sha;
  try {
    const existing = await ghApi(`contents/${filePath}?ref=${state.repo.branch}`);
    sha = existing.sha;
  } catch { /* New file */ }

  const utf8B64 = btoa(unescape(encodeURIComponent(content)));
  const res = await ghApi(`contents/${filePath}`, {
    method: 'PUT',
    body: JSON.stringify({
      message: message || `Update ${filePath}`,
      content: utf8B64,
      branch: state.repo.branch,
      ...(sha ? { sha } : {}),
    }),
  });
  startDeployPolling(savedAt);
  return res;
}

async function deleteFile(filePath, message) {
  const savedAt = Date.now();
  if (state.mode === 'local') {
    const res = await fetch('/__admin-api/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || 'Failed to delete file locally');
    return j;
  }

  if (state.mode === 'worker') {
    const res = await workerApi('/api/delete', {
      method: 'POST',
      body: JSON.stringify({ path: filePath, message: message || `Delete ${filePath}` }),
    });
    startDeployPolling(savedAt);
    return res;
  }

  const existing = await ghApi(`contents/${filePath}?ref=${state.repo.branch}`);
  const res = await ghApi(`contents/${filePath}`, {
    method: 'DELETE',
    body: JSON.stringify({
      message: message || `Delete ${filePath}`,
      sha: existing.sha,
      branch: state.repo.branch,
    }),
  });
  startDeployPolling(savedAt);
  return res;
}

async function uploadImage(file) {
  showToast(`Optimizing ${file.name}…`, 'ok');
  const { filename, base64 } = await optimizeImageFile(file);
  const rawB64 = String(base64).replace(/^data:[^;]+;base64,/, '');

  if (state.mode === 'local') {
    const res = await fetch('/__admin-api/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename, base64: rawB64 }),
    });
    const j = await res.json();
    if (!res.ok) throw new Error(j.error || 'Image upload failed');
    showToast(`Uploaded ${j.filename}`, 'ok');
    return j.url;
  }

  if (state.mode === 'worker') {
    const j = await workerApi('/api/upload', {
      method: 'POST',
      body: JSON.stringify({ filename, base64: rawB64 }),
    });
    showToast(`Uploaded ${j.filename} to GitHub`, 'ok');
    return j.url;
  }

  const uniqueName = `${slugify(filename.replace(/\.[^.]+$/, ''))}-${Date.now().toString(36)}.webp`;
  const targetPath = `public/images/uploads/${uniqueName}`;
  await ghApi(`contents/${targetPath}`, {
    method: 'PUT',
    body: JSON.stringify({
      message: `Upload photo ${uniqueName}`,
      content: rawB64,
      branch: state.repo.branch,
    }),
  });
  showToast(`Uploaded ${uniqueName} to GitHub`, 'ok');
  return `/images/uploads/${uniqueName}`;
}

// ---------------- Reusable UI Widgets ----------------
function bindDropzone(el, onFiles) {
  if (!el) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.multiple = el.dataset.multiple === 'true';
  input.hidden = true;
  el.appendChild(input);

  el.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    input.click();
  });
  input.addEventListener('change', () => {
    if (input.files?.length) onFiles(Array.from(input.files));
    input.value = '';
  });
  el.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.classList.add('is-dragover');
  });
  el.addEventListener('dragleave', () => el.classList.remove('is-dragover'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('is-dragover');
    const files = Array.from(e.dataTransfer?.files || []).filter((f) => f.type.startsWith('image/'));
    if (files.length) onFiles(files);
  });
}

function buildMarkdownEditorHtml(prefix, value) {
  return `
    <div class="adm-md-wrap">
      <div class="adm-md-toolbar">
        <button type="button" class="adm-md-btn" data-md-cmd="bold" data-prefix="${prefix}"><strong>B</strong></button>
        <button type="button" class="adm-md-btn" data-md-cmd="italic" data-prefix="${prefix}"><em>I</em></button>
        <button type="button" class="adm-md-btn" data-md-cmd="h2" data-prefix="${prefix}">Heading</button>
        <button type="button" class="adm-md-btn" data-md-cmd="quote" data-prefix="${prefix}">Quote</button>
        <button type="button" class="adm-md-btn" data-md-cmd="list" data-prefix="${prefix}">• List</button>
        <button type="button" class="adm-md-btn" data-md-cmd="link" data-prefix="${prefix}">Link</button>
        <button type="button" class="adm-md-btn" data-md-cmd="photo" data-prefix="${prefix}">+ Insert Photo</button>
        <span style="flex:1;"></span>
        <button type="button" class="adm-md-btn is-active" data-md-mode="write" data-prefix="${prefix}">Write</button>
        <button type="button" class="adm-md-btn" data-md-mode="preview" data-prefix="${prefix}">Preview</button>
      </div>
      <textarea id="${prefix}-body" class="adm-textarea adm-md-textarea" placeholder="Write or paste the story here…">${esc(value || '')}</textarea>
      <div id="${prefix}-preview" class="adm-md-preview pg-prose" hidden></div>
    </div>
  `;
}

function wireMarkdownEditor(container, prefix) {
  const ta = container.querySelector(`#${prefix}-body`);
  const pv = container.querySelector(`#${prefix}-preview`);
  if (!ta || !pv) return;

  const insertWrap = (before, after = '', placeholder = 'text') => {
    const s = ta.selectionStart;
    const e = ta.selectionEnd;
    const sel = ta.value.slice(s, e) || placeholder;
    ta.setRangeText(`${before}${sel}${after}`, s, e, 'end');
    ta.focus();
  };

  container.querySelectorAll(`[data-md-cmd][data-prefix="${prefix}"]`).forEach((btn) => {
    btn.addEventListener('click', () => {
      const cmd = btn.dataset.mdCmd;
      if (cmd === 'bold') insertWrap('**', '**', 'bold text');
      if (cmd === 'italic') insertWrap('*', '*', 'italic text');
      if (cmd === 'h2') insertWrap('\n\n## ', '\n\n', 'Section Heading');
      if (cmd === 'quote') insertWrap('\n\n> ', '\n\n', 'Quoted text');
      if (cmd === 'list') insertWrap('\n- ', '\n', 'List item');
      if (cmd === 'link') {
        const url = prompt('Enter link URL (e.g. https://... or /stories/pops-yarns/):');
        if (url) insertWrap('[', `](${url})`, 'link text');
      }
      if (cmd === 'photo') {
        const fi = document.createElement('input');
        fi.type = 'file';
        fi.accept = 'image/*';
        fi.onchange = async () => {
          const f = fi.files?.[0];
          if (!f) return;
          try {
            const url = await uploadImage(f);
            insertWrap(`\n\n![${f.name.replace(/\.[^.]+$/, '')}](${url})\n\n`, '', '');
          } catch (err) {
            showToast(err.message, 'error');
          }
        };
        fi.click();
      }
    });
  });

  // Also allow dragging an image directly into the story textarea!
  ta.addEventListener('dragover', (e) => e.preventDefault());
  ta.addEventListener('drop', async (e) => {
    const f = Array.from(e.dataTransfer?.files || []).find((x) => x.type.startsWith('image/'));
    if (!f) return;
    e.preventDefault();
    try {
      const url = await uploadImage(f);
      insertWrap(`\n\n![${f.name.replace(/\.[^.]+$/, '')}](${url})\n\n`, '', '');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  const modeBtns = container.querySelectorAll(`[data-md-mode][data-prefix="${prefix}"]`);
  modeBtns.forEach((btn) => {
    btn.addEventListener('click', () => {
      const isPreview = btn.dataset.mdMode === 'preview';
      modeBtns.forEach((b) => b.classList.toggle('is-active', b === btn));
      ta.hidden = isPreview;
      pv.hidden = !isPreview;
      if (isPreview) pv.innerHTML = renderMarkdownPreview(ta.value);
    });
  });
}

function renderGalleryEditor(container, items, { includeYear = false, onChange }) {
  container.innerHTML = `
    <div class="adm-dropzone" data-multiple="true" id="gal-drop-${Math.random().toString(36).slice(2,7)}" style="margin-bottom:12px;">
      <strong style="color:var(--pg-gold-bright);">Drag &amp; Drop Photos Here</strong>
      <span class="adm-hint">or click to pick one or more photos (auto-resized to WebP)</span>
    </div>
    <div class="adm-gallery-grid"></div>
  `;
  const dz = container.querySelector('.adm-dropzone');
  const grid = container.querySelector('.adm-gallery-grid');

  let dragIdx = null;
  function paintCards() {
    grid.innerHTML = items.map((it, idx) => `
      <div class="adm-gallery-card" draggable="true" data-idx="${idx}">
        <img src="${esc(withBase(it.image))}" alt="${esc(it.caption || '')}" />
        <input type="text" class="pg-input" data-cap="${idx}" value="${esc(it.caption || '')}" placeholder="Caption…" style="font-size:0.8rem;min-height:32px;padding:5px 8px;" />
        ${includeYear ? `<input type="text" class="pg-input" data-yr="${idx}" value="${esc(it.year || '')}" placeholder="Year / Date" style="font-size:0.78rem;min-height:30px;padding:4px 8px;" />` : ''}
        <div class="adm-gallery-actions">
          <button type="button" class="pg-pill" data-up="${idx}" ${idx === 0 ? 'disabled' : ''} style="padding:2px 8px;min-height:28px;">↑</button>
          <button type="button" class="pg-pill" data-dn="${idx}" ${idx === items.length - 1 ? 'disabled' : ''} style="padding:2px 8px;min-height:28px;">↓</button>
          <button type="button" class="pg-pill adm-danger-btn" data-rm="${idx}" style="padding:2px 8px;min-height:28px;">Remove</button>
        </div>
      </div>
    `).join('');

    grid.querySelectorAll('[data-cap]').forEach((inp) => {
      inp.addEventListener('input', () => { items[Number(inp.dataset.cap)].caption = inp.value; onChange(items); });
    });
    grid.querySelectorAll('[data-yr]').forEach((inp) => {
      inp.addEventListener('input', () => { items[Number(inp.dataset.yr)].year = inp.value; onChange(items); });
    });
    grid.querySelectorAll('[data-up]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.up);
        if (i > 0) { [items[i - 1], items[i]] = [items[i], items[i - 1]]; onChange(items); paintCards(); }
      });
    });
    grid.querySelectorAll('[data-dn]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const i = Number(btn.dataset.dn);
        if (i < items.length - 1) { [items[i + 1], items[i]] = [items[i], items[i + 1]]; onChange(items); paintCards(); }
      });
    });
    grid.querySelectorAll('[data-rm]').forEach((btn) => {
      btn.addEventListener('click', () => {
        items.splice(Number(btn.dataset.rm), 1);
        onChange(items);
        paintCards();
      });
    });
    grid.querySelectorAll('.adm-gallery-card').forEach((card) => {
      card.addEventListener('dragstart', () => { dragIdx = Number(card.dataset.idx); });
      card.addEventListener('dragover', (e) => { e.preventDefault(); card.classList.add('is-dragover'); });
      card.addEventListener('dragleave', () => card.classList.remove('is-dragover'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('is-dragover');
        const toIdx = Number(card.dataset.idx);
        if (dragIdx === null || dragIdx === toIdx) return;
        const [moved] = items.splice(dragIdx, 1);
        items.splice(toIdx, 0, moved);
        dragIdx = null;
        onChange(items);
        paintCards();
      });
    });
  }

  bindDropzone(dz, async (files) => {
    for (const f of files) {
      try {
        const url = await uploadImage(f);
        items.push({ image: url, caption: '', ...(includeYear ? { year: '' } : {}) });
        onChange(items);
        paintCards();
      } catch (err) {
        showToast(err.message, 'error');
      }
    }
  });

  paintCards();
}

// ---------------- Tabs ----------------
function switchTab(tabName) {
  state.activeTab = tabName;
  document.querySelectorAll('.adm-tab').forEach((b) => {
    b.setAttribute('aria-selected', String(b.dataset.tab === tabName));
  });
  ['tree', 'people', 'stories', 'pages'].forEach((t) => {
    const el = document.getElementById(`tab-${t}`);
    if (el) el.hidden = t !== tabName;
  });
  if (tabName === 'tree') renderTreeEditor(false);
  if (tabName === 'people') renderPeopleList();
  if (tabName === 'stories') renderStoriesList();
  if (tabName === 'pages') renderPageEditor(state.selectedPageId);
}

// ---------------- TAB 1: Visual Family Tree Editor ----------------
function peopleByIdMap() {
  return new Map(state.people.map((p) => [p.id, p]));
}

function buildChildrenMap(byId) {
  const map = new Map();
  for (const p of state.people) {
    for (const par of [p.data.father, p.data.mother]) {
      if (par && byId.has(par)) {
        if (!map.has(par)) map.set(par, []);
        if (!map.get(par).includes(p.id)) map.get(par).push(p.id);
      }
    }
  }
  return map;
}

function renderTreeRootSelect() {
  const sel = document.getElementById('adm-tree-root');
  if (!sel) return;
  if (!peopleByIdMap().has(state.treeRootId)) {
    state.treeRootId = state.people[0]?.id || '';
  }
  sel.innerHTML = state.people
    .map((p) => `<option value="${esc(p.id)}" ${p.id === state.treeRootId ? 'selected' : ''}>${esc(p.data.name || p.id)}</option>`)
    .join('');
}

function renderTreeEditor(resetView = true) {
  renderTreeRootSelect();
  const stage = document.getElementById('adm-tree-stage');
  const world = document.getElementById('adm-tree-world');
  const svg = document.getElementById('adm-tree-lines');
  const nodesEl = document.getElementById('adm-tree-nodes');
  if (!stage || !world || !svg || !nodesEl) return;

  const byId = peopleByIdMap();
  const childrenMap = buildChildrenMap(byId);
  const NODE_W = 210, NODE_H = 58, COL_GAP = 64, ROW_STEP = 72, PAD = 48;

  const root = byId.get(state.treeRootId);
  if (!root) { nodesEl.innerHTML = ''; return; }

  const ancPlaced = [], ancEdges = [], ancVis = new Set([root.id]);
  let ancY = 0;
  function buildAnc(id, depth) {
    const p = byId.get(id);
    if (!p || depth > 8) return null;
    const f = p.data.father && byId.has(p.data.father) && !ancVis.has(p.data.father) ? (ancVis.add(p.data.father), buildAnc(p.data.father, depth + 1)) : null;
    const m = p.data.mother && byId.has(p.data.mother) && !ancVis.has(p.data.mother) ? (ancVis.add(p.data.mother), buildAnc(p.data.mother, depth + 1)) : null;
    let y = f && m ? (f.y + m.y) / 2 : (f ? f.y : (m ? m.y : ancY++ * ROW_STEP));
    const n = { id, p, x: depth * (NODE_W + COL_GAP), y };
    ancPlaced.push(n);
    if (f) ancEdges.push({ from: n, to: f });
    if (m) ancEdges.push({ from: n, to: m });
    return n;
  }
  const rootNode = buildAnc(root.id, 0);

  const descPlaced = [], descEdges = [], descVis = new Set([root.id]);
  let descY = 0;
  function buildDesc(id, depth) {
    const kids = (childrenMap.get(id) || []).filter((c) => !descVis.has(c));
    if (depth < -8) return [];
    const out = [];
    for (const cid of kids) {
      descVis.add(cid);
      const gs = buildDesc(cid, depth - 1);
      const y = gs.length ? (gs[0].y + gs[gs.length - 1].y) / 2 : descY++ * ROW_STEP;
      const cn = { id: cid, p: byId.get(cid), x: depth * (NODE_W + COL_GAP), y };
      descPlaced.push(cn);
      for (const g of gs) descEdges.push({ from: g, to: cn });
      out.push(cn);
    }
    return out;
  }
  const directKids = buildDesc(root.id, -1);
  if (directKids.length) {
    const shift = rootNode.y - (directKids[0].y + directKids[directKids.length - 1].y) / 2;
    for (const dn of descPlaced) dn.y += shift;
    for (const k of directKids) descEdges.push({ from: k, to: rootNode });
  }

  const all = [...descPlaced, ...ancPlaced];
  const edges = [...descEdges, ...ancEdges];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const n of all) {
    minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
    maxX = Math.max(maxX, n.x + NODE_W); maxY = Math.max(maxY, n.y + NODE_H);
  }
  for (const n of all) { n.x += PAD - minX; n.y += PAD - minY; }

  state.treeWorldW = maxX - minX + PAD * 2;
  state.treeWorldH = maxY - minY + PAD * 2;
  state.treeNodePos = new Map(all.map((n) => [n.id, n]));

  world.style.width = `${state.treeWorldW}px`;
  world.style.height = `${state.treeWorldH}px`;
  svg.setAttribute('width', String(state.treeWorldW));
  svg.setAttribute('height', String(state.treeWorldH));
  svg.innerHTML = edges.map(({ from, to }) => {
    const x1 = from.x + NODE_W, y1 = from.y + NODE_H / 2, x2 = to.x, y2 = to.y + NODE_H / 2, mid = x1 + COL_GAP / 2;
    return `<path d="M ${x1} ${y1} H ${mid} V ${y2} H ${x2}" fill="none" stroke="rgba(187,158,81,0.58)" stroke-width="1.8" />`;
  }).join('');

  nodesEl.innerHTML = all.map(({ p, x, y }) => {
    const hasBio = Boolean((p.body || '').trim() || (p.data.sidebarNote || '').trim());
    const dates = formatDates(p.data.birthYear, p.data.deathYear);
    return `<div class="adm-tree-node ${hasBio ? 'has-bio' : ''} ${state.treeSelectedId === p.id ? 'is-selected' : ''}" draggable="true" data-id="${esc(p.id)}" style="left:${x}px;top:${y}px;">
      <span class="ft-node-avatar">${p.data.portrait ? `<img src="${esc(withBase(p.data.portrait))}" alt="">` : initials(p.data.name)}</span>
      <span class="ft-node-text">
        <span class="ft-node-name">${hasBio ? '<span class="ft-node-dot">●</span>' : ''}<span>${esc(p.data.name || p.id)}</span></span>
        ${dates ? `<span class="ft-node-dates">${esc(dates)}</span>` : ''}
      </span>
    </div>`;
  }).join('');

  let draggedPersonId = null;
  nodesEl.querySelectorAll('.adm-tree-node').forEach((el) => {
    const id = el.dataset.id;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openTreeDrawer(id);
    });
    el.addEventListener('dragstart', (e) => {
      draggedPersonId = id;
      e.dataTransfer?.setData('text/plain', id);
      e.stopPropagation();
    });
    el.addEventListener('dragover', (e) => {
      if (!draggedPersonId || draggedPersonId === id) return;
      e.preventDefault();
      el.classList.add('is-drop-target');
    });
    el.addEventListener('dragleave', () => el.classList.remove('is-drop-target'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('is-drop-target');
      const sourceId = draggedPersonId || e.dataTransfer?.getData('text/plain');
      draggedPersonId = null;
      if (sourceId && sourceId !== id) openLinkModal(sourceId, id);
    });
  });

  if (resetView) {
    const rect = stage.getBoundingClientRect();
    state.treeScale = rect.width < 720 ? 0.55 : 0.72;
    state.treeTx = Math.max(24, rect.width * 0.14 - rootNode.x * state.treeScale);
    state.treeTy = rect.height / 2 - (rootNode.y + NODE_H / 2) * state.treeScale;
  }
  applyTreeTransform();
}

function applyTreeTransform() {
  const world = document.getElementById('adm-tree-world');
  const lbl = document.getElementById('adm-tree-zoom-lbl');
  if (world) world.style.transform = `translate(${state.treeTx}px, ${state.treeTy}px) scale(${state.treeScale})`;
  if (lbl) lbl.textContent = `${Math.round(state.treeScale * 100)}%`;
}

function openTreeDrawer(id) {
  const p = peopleByIdMap().get(id);
  const drawer = document.getElementById('adm-tree-drawer');
  const body = document.getElementById('adm-tree-drawer-body');
  if (!p || !drawer || !body) return;
  state.treeSelectedId = id;
  document.querySelectorAll('.adm-tree-node').forEach((el) => el.classList.toggle('is-selected', el.dataset.id === id));

  body.innerHTML = `
    <div style="padding-right:28px;margin-bottom:12px;">
      <div style="font-size:0.7rem;text-transform:uppercase;letter-spacing:0.1em;color:var(--pg-gold);">${esc(p.data.familyLine || 'Other')} Line</div>
      <h3 style="margin:2px 0;color:#fff;">${esc(p.data.name || p.id)}</h3>
      <div style="font-size:0.84rem;color:var(--pg-gold-bright);">${esc(formatDates(p.data.birthYear, p.data.deathYear))}</div>
    </div>
    <div style="display:flex;flex-direction:column;gap:8px;">
      <button type="button" class="pg-btn pg-btn--primary" id="adm-dr-edit">Edit Details &amp; Story</button>
      <button type="button" class="pg-btn" id="adm-dr-child">+ Add Child</button>
      <button type="button" class="pg-btn" id="adm-dr-parent">+ Add Parent</button>
      <button type="button" class="pg-btn" id="adm-dr-spouse">+ Add Spouse</button>
      ${id !== state.treeRootId ? `<button type="button" class="pg-btn" id="adm-dr-center">Center Tree Here</button>` : ''}
    </div>
  `;
  drawer.hidden = false;

  document.getElementById('adm-dr-edit')?.addEventListener('click', () => {
    switchTab('people');
    openPersonEditor(id);
  });
  document.getElementById('adm-dr-child')?.addEventListener('click', () => {
    switchTab('people');
    openPersonEditor(null, { parentId: id });
  });
  document.getElementById('adm-dr-parent')?.addEventListener('click', () => {
    switchTab('people');
    openPersonEditor(null, { childId: id });
  });
  document.getElementById('adm-dr-spouse')?.addEventListener('click', () => {
    switchTab('people');
    openPersonEditor(null, { spouseId: id });
  });
  document.getElementById('adm-dr-center')?.addEventListener('click', () => {
    state.treeRootId = id;
    renderTreeEditor(true);
  });
}

function openLinkModal(sourceId, targetId) {
  const byId = peopleByIdMap();
  const src = byId.get(sourceId);
  const tgt = byId.get(targetId);
  const modal = document.getElementById('adm-link-modal');
  const desc = document.getElementById('adm-link-desc');
  const acts = document.getElementById('adm-link-actions');
  if (!src || !tgt || !modal || !desc || !acts) return;

  desc.innerHTML = `How is <strong>${esc(src.data.name)}</strong> related to <strong>${esc(tgt.data.name)}</strong>?`;
  acts.innerHTML = `
    <button type="button" class="pg-btn pg-btn--primary" data-rel="child-father">${esc(src.data.name)} is a child of ${esc(tgt.data.name)} (as Father)</button>
    <button type="button" class="pg-btn" data-rel="child-mother">${esc(src.data.name)} is a child of ${esc(tgt.data.name)} (as Mother)</button>
    <button type="button" class="pg-btn" data-rel="spouse">${esc(src.data.name)} &amp; ${esc(tgt.data.name)} are Spouses</button>
  `;
  modal.hidden = false;

  acts.querySelectorAll('[data-rel]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      modal.hidden = true;
      try {
        const rel = btn.dataset.rel;
        if (rel === 'child-father') {
          src.data.father = targetId;
          await persistPerson(src);
        } else if (rel === 'child-mother') {
          src.data.mother = targetId;
          await persistPerson(src);
        } else if (rel === 'spouse') {
          src.data.spouses = Array.from(new Set([...(src.data.spouses || []), targetId]));
          tgt.data.spouses = Array.from(new Set([...(tgt.data.spouses || []), sourceId]));
          await persistPerson(src);
          await persistPerson(tgt);
        }
        showToast('Family tree updated!', 'ok');
        renderTreeEditor(false);
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  });
}

// ---------------- TAB 2: People & Biographies ----------------
function renderPeopleList() {
  const list = document.getElementById('adm-people-list');
  const q = (document.getElementById('adm-people-search')?.value || '').trim().toLowerCase();
  if (!list) return;
  const filtered = state.people.filter((p) => {
    const hay = `${p.data.name || ''} ${p.data.familyLine || ''} ${p.data.birthYear || ''}`.toLowerCase();
    return !q || hay.includes(q);
  });
  list.innerHTML = filtered.map((p) => {
    const hasBio = Boolean((p.body || '').trim() || (p.data.sidebarNote || '').trim());
    return `<button type="button" class="adm-list-item ${state.selectedPersonId === p.id ? 'is-active' : ''}" data-pid="${esc(p.id)}">
      <span class="adm-list-item-name">${hasBio ? '<span style="color:var(--pg-gold-bright);">●</span> ' : ''}${esc(p.data.name || p.id)}</span>
      <span class="adm-list-item-meta">${esc(formatDates(p.data.birthYear, p.data.deathYear) || 'Dates unknown')} · ${esc(p.data.familyLine || 'Other')}</span>
    </button>`;
  }).join('');
  list.querySelectorAll('[data-pid]').forEach((btn) => {
    btn.addEventListener('click', () => openPersonEditor(btn.dataset.pid));
  });
}

async function persistPerson(entry) {
  const content = serializeFrontmatter(entry.data, entry.body);
  await saveFile(entry.path, content, `Update ${entry.data.name || entry.id}`);
}

function openPersonEditor(personId, prefill = {}) {
  const panel = document.getElementById('adm-people-editor');
  if (!panel) return;
  const isNew = !personId;
  state.selectedPersonId = personId;
  renderPeopleList();

  const existing = isNew ? null : peopleByIdMap().get(personId);
  const draft = existing
    ? { id: existing.id, path: existing.path, data: JSON.parse(JSON.stringify(existing.data)), body: existing.body || '' }
    : {
        id: '',
        path: '',
        data: {
          name: '',
          displayName: null,
          birthYear: null,
          deathYear: null,
          birthPlace: null,
          familyLine: 'Stait',
          father: prefill.parentId || null,
          mother: null,
          spouses: prefill.spouseId ? [prefill.spouseId] : [],
          portrait: null,
          sidebarNote: null,
          gallery: [],
        },
        body: '',
      };
  draft.data.spouses = Array.isArray(draft.data.spouses) ? [...draft.data.spouses] : [];
  draft.data.gallery = Array.isArray(draft.data.gallery) ? draft.data.gallery.map((g) => ({ ...g })) : [];

  const personOptions = (selected) =>
    `<option value="">— None / Unknown —</option>` +
    state.people
      .filter((p) => p.id !== draft.id)
      .map((p) => `<option value="${esc(p.id)}" ${p.id === selected ? 'selected' : ''}>${esc(p.data.name)} (${esc(formatDates(p.data.birthYear, p.data.deathYear) || 'no dates')})</option>`)
      .join('');

  panel.innerHTML = `
    <div class="adm-editor-header">
      <h2 class="adm-editor-title">${isNew ? 'Add New Family Member' : esc(draft.data.name || draft.id)}</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${!isNew ? `<a class="pg-btn" href="${esc(withBase(`/people/${draft.id}/`))}" target="_blank">View Page ↗</a>` : ''}
        ${!isNew ? `<button type="button" class="pg-btn adm-danger-btn" id="pe-delete">Delete</button>` : ''}
        <button type="button" class="pg-btn pg-btn--primary" id="pe-save">Save Changes</button>
      </div>
    </div>

    ${prefill.childId ? `<div class="pg-callout" style="padding:12px 14px;"><p style="margin:0;">Saving this person will automatically link them as a parent of <strong>${esc(peopleByIdMap().get(prefill.childId)?.data.name || prefill.childId)}</strong>.</p></div>` : ''}

    <div class="adm-grid-2">
      <div class="adm-field">
        <label for="pe-name">Full Name *</label>
        <input id="pe-name" class="pg-input" value="${esc(draft.data.name)}" placeholder="e.g. Elizabeth Anne Stait" />
      </div>
      <div class="adm-field">
        <label for="pe-line">Family Line</label>
        <select id="pe-line" class="pg-select">
          ${FAMILY_LINES.map((l) => `<option value="${esc(l)}" ${l === (draft.data.familyLine || 'Other') ? 'selected' : ''}>${esc(l)}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="adm-grid-3">
      <div class="adm-field">
        <label for="pe-birth">Birth Year</label>
        <input id="pe-birth" class="pg-input" value="${esc(draft.data.birthYear || '')}" placeholder="e.g. 1890" />
      </div>
      <div class="adm-field">
        <label for="pe-death">Death Year</label>
        <input id="pe-death" class="pg-input" value="${esc(draft.data.deathYear || '')}" placeholder="Leave blank if living" />
      </div>
      <div class="adm-field">
        <label for="pe-place">Birthplace</label>
        <input id="pe-place" class="pg-input" value="${esc(draft.data.birthPlace || '')}" placeholder="e.g. Woollahra, Sydney" />
      </div>
    </div>

    <div class="adm-grid-2">
      <div class="adm-field">
        <label for="pe-father">Father (links on Family Tree)</label>
        <select id="pe-father" class="pg-select">${personOptions(draft.data.father)}</select>
      </div>
      <div class="adm-field">
        <label for="pe-mother">Mother (links on Family Tree)</label>
        <select id="pe-mother" class="pg-select">${personOptions(draft.data.mother)}</select>
      </div>
    </div>

    <div class="adm-field">
      <label>Spouse(s)</label>
      <div class="adm-chips" id="pe-spouses-chips"></div>
      <div style="display:flex;gap:8px;margin-top:4px;">
        <select id="pe-spouse-add-sel" class="pg-select" style="flex:1;">${personOptions('')}</select>
        <button type="button" class="pg-btn" id="pe-spouse-add-btn">+ Add Spouse</button>
      </div>
    </div>

    <div class="adm-grid-2">
      <div class="adm-field">
        <label>Main Portrait Photo</label>
        <div class="adm-dropzone" id="pe-portrait-drop">
          ${draft.data.portrait ? `<img class="adm-dropzone-preview" src="${esc(withBase(draft.data.portrait))}" alt="Portrait" />` : `<strong style="color:var(--pg-gold-bright);">Drag &amp; Drop Portrait Here</strong>`}
          <span class="adm-hint">Click or drop a photo (auto-resized to WebP)</span>
          ${draft.data.portrait ? `<button type="button" class="pg-pill adm-danger-btn" id="pe-portrait-clear" style="min-height:28px;padding:3px 10px;">Remove Portrait</button>` : ''}
        </div>
      </div>
      <div class="adm-field">
        <label for="pe-sidebar">“What You Should Know” Summary Box</label>
        <textarea id="pe-sidebar" class="adm-textarea" style="min-height:175px;" placeholder="Short key facts shown in the gold-bordered card…">${esc(draft.data.sidebarNote || '')}</textarea>
      </div>
    </div>

    <div class="adm-field">
      <label>Biography / Story</label>
      ${buildMarkdownEditorHtml('pe', draft.body)}
    </div>

    <div class="adm-field">
      <label>Extra Photos &amp; Keepsakes (drag to upload &amp; reorder)</label>
      <div id="pe-gallery"></div>
    </div>
  `;

  wireMarkdownEditor(panel, 'pe');

  const paintSpouses = () => {
    const box = panel.querySelector('#pe-spouses-chips');
    const byId = peopleByIdMap();
    box.innerHTML = draft.data.spouses.map((sid) => `
      <span class="adm-chip">${esc(byId.get(sid)?.data.name || sid)} <button type="button" data-rm-sp="${esc(sid)}" aria-label="Remove spouse">&times;</button></span>
    `).join('') || `<span class="adm-hint">No spouse linked yet.</span>`;
    box.querySelectorAll('[data-rm-sp]').forEach((b) => {
      b.addEventListener('click', () => {
        draft.data.spouses = draft.data.spouses.filter((x) => x !== b.dataset.rmSp);
        paintSpouses();
      });
    });
  };
  paintSpouses();
  panel.querySelector('#pe-spouse-add-btn')?.addEventListener('click', () => {
    const sid = panel.querySelector('#pe-spouse-add-sel')?.value;
    if (sid && !draft.data.spouses.includes(sid)) {
      draft.data.spouses.push(sid);
      paintSpouses();
    }
  });

  // Portrait dropzone
  const pDrop = panel.querySelector('#pe-portrait-drop');
  bindDropzone(pDrop, async (files) => {
    try {
      draft.data.portrait = await uploadImage(files[0]);
      pDrop.querySelector('img, strong')?.replaceWith(Object.assign(document.createElement('img'), {
        className: 'adm-dropzone-preview',
        src: withBase(draft.data.portrait),
      }));
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
  panel.querySelector('#pe-portrait-clear')?.addEventListener('click', (e) => {
    e.stopPropagation();
    draft.data.portrait = null;
    openPersonEditor(personId, prefill);
  });

  // Gallery editor
  renderGalleryEditor(panel.querySelector('#pe-gallery'), draft.data.gallery, {
    onChange: (g) => { draft.data.gallery = g; },
  });

  // Save
  panel.querySelector('#pe-save')?.addEventListener('click', async () => {
    const name = panel.querySelector('#pe-name').value.trim();
    if (!name) return showToast('Please enter a Full Name first.', 'error');
    draft.data.name = name;
    draft.data.familyLine = panel.querySelector('#pe-line').value;
    draft.data.birthYear = panel.querySelector('#pe-birth').value.trim() || null;
    draft.data.deathYear = panel.querySelector('#pe-death').value.trim() || null;
    draft.data.birthPlace = panel.querySelector('#pe-place').value.trim() || null;
    draft.data.father = panel.querySelector('#pe-father').value || null;
    draft.data.mother = panel.querySelector('#pe-mother').value || null;
    draft.data.sidebarNote = panel.querySelector('#pe-sidebar').value.trim() || null;
    draft.body = panel.querySelector('#pe-body').value.trim();

    if (isNew) {
      let sl = slugify(name);
      if (peopleByIdMap().has(sl)) sl = `${sl}-${slugify(draft.data.birthYear || Date.now().toString(36))}`;
      draft.id = sl;
      draft.path = `src/content/people/${sl}.md`;
    }

    try {
      await persistPerson(draft);
      if (isNew) {
        state.people.push(draft);
        state.people.sort((a, b) => String(a.data.name).localeCompare(String(b.data.name)));
      } else {
        const idx = state.people.findIndex((p) => p.id === draft.id);
        if (idx >= 0) state.people[idx] = draft;
      }

      // Wire reverse parent/spouse links if created from Tree drawer
      if (isNew && prefill.childId) {
        const child = peopleByIdMap().get(prefill.childId);
        if (child) {
          if (!child.data.father) child.data.father = draft.id;
          else if (!child.data.mother) child.data.mother = draft.id;
          await persistPerson(child);
        }
      }
      if (isNew && prefill.spouseId) {
        const sp = peopleByIdMap().get(prefill.spouseId);
        if (sp && !sp.data.spouses?.includes(draft.id)) {
          sp.data.spouses = [...(sp.data.spouses || []), draft.id];
          await persistPerson(sp);
        }
      }

      showToast(state.mode === 'local' ? `Saved ${name} locally!` : `Saved ${name} to GitHub! Live in ~1 min.`, 'ok');
      state.selectedPersonId = draft.id;
      renderPeopleList();
      openPersonEditor(draft.id);
    } catch (err) {
      showToast(err.message, 'error');
    }
  });

  // Delete
  panel.querySelector('#pe-delete')?.addEventListener('click', async () => {
    if (!confirm(`Delete ${draft.data.name}? GitHub keeps a backup in history if you ever need it back.`)) return;
    try {
      await deleteFile(draft.path, `Delete ${draft.data.name}`);
      state.people = state.people.filter((p) => p.id !== draft.id);
      state.selectedPersonId = null;
      renderPeopleList();
      panel.innerHTML = `<div style="padding:40px;text-align:center;color:var(--pg-text-muted);">Deleted ${esc(draft.data.name)}.</div>`;
      showToast(`Deleted ${draft.data.name}`, 'ok');
    } catch (err) {
      showToast(err.message, 'error');
    }
  });
}

// ---------------- TAB 3: Stories & Ephemera ----------------
function renderStoriesList() {
  const list = document.getElementById('adm-stories-list');
  const q = (document.getElementById('adm-stories-search')?.value || '').trim().toLowerCase();
  if (!list) return;
  const filtered = state.stories.filter((s) => `${s.data.title || ''} ${s.data.category || ''}`.toLowerCase().includes(q));
  list.innerHTML = filtered.map((s) => `
    <button type="button" class="adm-list-item ${state.selectedStoryId === s.id ? 'is-active' : ''}" data-sid="${esc(s.id)}">
      <span class="adm-list-item-name">${esc(s.data.title || s.id)}</span>
      <span class="adm-list-item-meta">${esc(s.data.category || 'Stories & Yarns')}</span>
    </button>
  `).join('');
  list.querySelectorAll('[data-sid]').forEach((b) => b.addEventListener('click', () => openStoryEditor(b.dataset.sid)));
}

function openStoryEditor(storyId) {
  const panel = document.getElementById('adm-stories-editor');
  if (!panel) return;
  const isNew = !storyId;
  state.selectedStoryId = storyId;
  renderStoriesList();

  const existing = isNew ? null : state.stories.find((s) => s.id === storyId);
  const draft = existing
    ? { id: existing.id, path: existing.path, data: JSON.parse(JSON.stringify(existing.data)), body: existing.body || '' }
    : {
        id: '',
        path: '',
        data: { title: '', subtitle: null, category: 'Stories & Yarns', relatedPeople: [], coverImage: null, sidebarNote: null, gallery: [] },
        body: '',
      };
  draft.data.relatedPeople = Array.isArray(draft.data.relatedPeople) ? [...draft.data.relatedPeople] : [];
  draft.data.gallery = Array.isArray(draft.data.gallery) ? draft.data.gallery.map((g) => ({ ...g })) : [];

  panel.innerHTML = `
    <div class="adm-editor-header">
      <h2 class="adm-editor-title">${isNew ? 'Add New Story' : esc(draft.data.title || draft.id)}</h2>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${!isNew ? `<a class="pg-btn" href="${esc(withBase(`/stories/${draft.id}/`))}" target="_blank">View Story ↗</a>` : ''}
        ${!isNew ? `<button type="button" class="pg-btn adm-danger-btn" id="st-delete">Delete</button>` : ''}
        <button type="button" class="pg-btn pg-btn--primary" id="st-save">Save Story</button>
      </div>
    </div>

    <div class="adm-grid-2">
      <div class="adm-field">
        <label for="st-title">Title *</label>
        <input id="st-title" class="pg-input" value="${esc(draft.data.title)}" />
      </div>
      <div class="adm-field">
        <label for="st-cat">Category</label>
        <select id="st-cat" class="pg-select">
          ${STORY_CATEGORIES.map((c) => `<option value="${esc(c)}" ${c === draft.data.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}
        </select>
      </div>
    </div>

    <div class="adm-field">
      <label for="st-sub">Subtitle (optional)</label>
      <input id="st-sub" class="pg-input" value="${esc(draft.data.subtitle || '')}" />
    </div>

    <div class="adm-field">
      <label>People Mentioned (auto-links story on their profile pages!)</label>
      <div class="adm-chips" id="st-rel-chips"></div>
      <div style="display:flex;gap:8px;margin-top:4px;">
        <select id="st-rel-sel" class="pg-select" style="flex:1;">
          <option value="">— Pick a family member —</option>
          ${state.people.map((p) => `<option value="${esc(p.id)}">${esc(p.data.name)}</option>`).join('')}
        </select>
        <button type="button" class="pg-btn" id="st-rel-add">+ Link Person</button>
      </div>
    </div>

    <div class="adm-grid-2">
      <div class="adm-field">
        <label>Cover Photo</label>
        <div class="adm-dropzone" id="st-cover-drop">
          ${draft.data.coverImage ? `<img class="adm-dropzone-preview" src="${esc(withBase(draft.data.coverImage))}" alt="Cover" />` : `<strong style="color:var(--pg-gold-bright);">Drag &amp; Drop Cover Photo</strong>`}
          <span class="adm-hint">Auto-resized to WebP on upload</span>
        </div>
      </div>
      <div class="adm-field">
        <label for="st-sidebar">Sidebar Callout Notes (optional)</label>
        <textarea id="st-sidebar" class="adm-textarea" style="min-height:175px;">${esc(draft.data.sidebarNote || '')}</textarea>
      </div>
    </div>

    <div class="adm-field">
      <label>Story Text</label>
      ${buildMarkdownEditorHtml('st', draft.body)}
    </div>

    <div class="adm-field">
      <label>Photo Gallery</label>
      <div id="st-gallery"></div>
    </div>
  `;

  wireMarkdownEditor(panel, 'st');

  const paintRel = () => {
    const byId = peopleByIdMap();
    const box = panel.querySelector('#st-rel-chips');
    box.innerHTML = draft.data.relatedPeople.map((pid) => `
      <span class="adm-chip">${esc(byId.get(pid)?.data.name || pid)} <button type="button" data-rm-rp="${esc(pid)}">&times;</button></span>
    `).join('') || `<span class="adm-hint">No people linked yet.</span>`;
    box.querySelectorAll('[data-rm-rp]').forEach((b) => b.addEventListener('click', () => {
      draft.data.relatedPeople = draft.data.relatedPeople.filter((x) => x !== b.dataset.rmRp);
      paintRel();
    }));
  };
  paintRel();
  panel.querySelector('#st-rel-add')?.addEventListener('click', () => {
    const pid = panel.querySelector('#st-rel-sel')?.value;
    if (pid && !draft.data.relatedPeople.includes(pid)) { draft.data.relatedPeople.push(pid); paintRel(); }
  });

  bindDropzone(panel.querySelector('#st-cover-drop'), async (files) => {
    try {
      draft.data.coverImage = await uploadImage(files[0]);
      openStoryEditor(storyId);
    } catch (err) { showToast(err.message, 'error'); }
  });

  renderGalleryEditor(panel.querySelector('#st-gallery'), draft.data.gallery, {
    onChange: (g) => { draft.data.gallery = g; },
  });

  panel.querySelector('#st-save')?.addEventListener('click', async () => {
    const title = panel.querySelector('#st-title').value.trim();
    if (!title) return showToast('Please enter a story title.', 'error');
    draft.data.title = title;
    draft.data.category = panel.querySelector('#st-cat').value;
    draft.data.subtitle = panel.querySelector('#st-sub').value.trim() || null;
    draft.data.sidebarNote = panel.querySelector('#st-sidebar').value.trim() || null;
    draft.body = panel.querySelector('#st-body').value.trim();
    if (isNew) {
      let sl = slugify(title);
      if (state.stories.some((s) => s.id === sl)) sl = `${sl}-${Date.now().toString(36)}`;
      draft.id = sl;
      draft.path = `src/content/stories/${sl}.md`;
    }
    try {
      await saveFile(draft.path, serializeFrontmatter(draft.data, draft.body), `Update story: ${title}`);
      if (isNew) state.stories.push(draft);
      else {
        const i = state.stories.findIndex((s) => s.id === draft.id);
        if (i >= 0) state.stories[i] = draft;
      }
      state.stories.sort((a, b) => String(a.data.title).localeCompare(String(b.data.title)));
      showToast(state.mode === 'local' ? `Saved "${title}" locally!` : `Saved "${title}" to GitHub!`, 'ok');
      state.selectedStoryId = draft.id;
      openStoryEditor(draft.id);
    } catch (err) { showToast(err.message, 'error'); }
  });

  panel.querySelector('#st-delete')?.addEventListener('click', async () => {
    if (!confirm(`Delete "${draft.data.title}"?`)) return;
    try {
      await deleteFile(draft.path, `Delete story: ${draft.data.title}`);
      state.stories = state.stories.filter((s) => s.id !== draft.id);
      state.selectedStoryId = null;
      renderStoriesList();
      panel.innerHTML = `<div style="padding:40px;text-align:center;color:var(--pg-text-muted);">Story deleted.</div>`;
      showToast('Story deleted.', 'ok');
    } catch (err) { showToast(err.message, 'error'); }
  });
}

// ---------------- TAB 4: Site Pages & Settings ----------------
function renderPageEditor(pageId) {
  state.selectedPageId = pageId;
  document.querySelectorAll('#adm-pages-subtabs .pg-pill').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.page === pageId));
  });
  const panel = document.getElementById('adm-pages-editor');
  if (!panel) return;

  if (pageId === 'site-settings') {
    const d = state.settings.data || {};
    panel.innerHTML = `
      <div class="adm-editor-header">
        <h2 class="adm-editor-title">Site Settings</h2>
        <button type="button" class="pg-btn pg-btn--primary" id="set-save">Save Settings</button>
      </div>
      <div class="adm-grid-2">
        <div class="adm-field"><label for="set-title">Site Title</label><input id="set-title" class="pg-input" value="${esc(d.siteTitle || '')}" /></div>
        <div class="adm-field"><label for="set-tagline">Site Tagline</label><input id="set-tagline" class="pg-input" value="${esc(d.siteTagline || '')}" /></div>
      </div>
      <div class="adm-grid-2">
        <div class="adm-field"><label for="set-footer">Footer Note</label><input id="set-footer" class="pg-input" value="${esc(d.footerText || '')}" /></div>
        <div class="adm-field"><label for="set-email">Contact Email</label><input id="set-email" class="pg-input" value="${esc(d.contactEmail || '')}" /></div>
      </div>
      <div class="adm-field">
        <label for="set-root">Default Starting Person on Family Tree</label>
        <select id="set-root" class="pg-select">
          ${state.people.map((p) => `<option value="${esc(p.id)}" ${p.id === d.defaultTreeRoot ? 'selected' : ''}>${esc(p.data.name)}</option>`).join('')}
        </select>
      </div>
    `;
    panel.querySelector('#set-save')?.addEventListener('click', async () => {
      state.settings.data = {
        siteTitle: panel.querySelector('#set-title').value.trim() || 'Marg’s Family History',
        siteTagline: panel.querySelector('#set-tagline').value.trim(),
        footerText: panel.querySelector('#set-footer').value.trim(),
        contactEmail: panel.querySelector('#set-email').value.trim() || null,
        defaultTreeRoot: panel.querySelector('#set-root').value || 'margaret-helen-stait',
      };
      try {
        await saveFile(state.settings.path, JSON.stringify(state.settings.data, null, 2) + '\n', 'Update site settings');
        showToast('Site settings saved!', 'ok');
      } catch (err) { showToast(err.message, 'error'); }
    });
    return;
  }

  const page = state.pages.find((p) => p.id === pageId);
  if (!page) { panel.innerHTML = `<p>Page not found.</p>`; return; }
  const draft = { id: page.id, path: page.path, data: JSON.parse(JSON.stringify(page.data || {})), body: page.body || '' };
  draft.data.gallery = Array.isArray(draft.data.gallery) ? draft.data.gallery.map((g) => ({ ...g })) : [];

  panel.innerHTML = `
    <div class="adm-editor-header">
      <h2 class="adm-editor-title">${esc(draft.data.title || pageId)}</h2>
      <div style="display:flex;gap:8px;">
        <a class="pg-btn" href="${esc(withBase(pageId === 'welcome' ? '/' : `/${pageId}/`))}" target="_blank">View Live ↗</a>
        <button type="button" class="pg-btn pg-btn--primary" id="pg-save">Save Page</button>
      </div>
    </div>
    <div class="adm-grid-2">
      <div class="adm-field"><label for="pg-title">Page Title</label><input id="pg-title" class="pg-input" value="${esc(draft.data.title || '')}" /></div>
      <div class="adm-field"><label for="pg-sub">Subtitle</label><input id="pg-sub" class="pg-input" value="${esc(draft.data.subtitle || '')}" /></div>
    </div>
    <div class="adm-field">
      <label for="pg-desc">Short Description</label>
      <textarea id="pg-desc" class="adm-textarea" style="min-height:70px;">${esc(draft.data.description || '')}</textarea>
    </div>
    <div class="adm-field">
      <label>Page Content</label>
      ${buildMarkdownEditorHtml('pg', draft.body)}
    </div>
    ${pageId !== 'bibliography' ? `<div class="adm-field"><label>${pageId === 'photos' ? 'War Photo Album (drag to upload &amp; reorder)' : 'Scrapbook Photos (drag to upload &amp; reorder)'}</label><div id="pg-gallery"></div></div>` : ''}
  `;

  wireMarkdownEditor(panel, 'pg');
  if (pageId !== 'bibliography') {
    renderGalleryEditor(panel.querySelector('#pg-gallery'), draft.data.gallery, {
      includeYear: pageId === 'photos',
      onChange: (g) => { draft.data.gallery = g; },
    });
  }

  panel.querySelector('#pg-save')?.addEventListener('click', async () => {
    draft.data.title = panel.querySelector('#pg-title').value.trim();
    draft.data.subtitle = panel.querySelector('#pg-sub').value.trim() || null;
    draft.data.description = panel.querySelector('#pg-desc').value.trim() || null;
    draft.body = panel.querySelector('#pg-body').value.trim();
    try {
      await saveFile(draft.path, serializeFrontmatter(draft.data, draft.body), `Update page: ${draft.data.title}`);
      const idx = state.pages.findIndex((x) => x.id === draft.id);
      if (idx >= 0) state.pages[idx] = draft;
      showToast(state.mode === 'local' ? `Saved "${draft.data.title}" locally!` : `Saved "${draft.data.title}" to GitHub!`, 'ok');
    } catch (err) { showToast(err.message, 'error'); }
  });
}

// ---------------- Hash Deep-Link Routing ----------------
function handleHashRoute() {
  const hash = window.location.hash || '';
  if (hash.startsWith('#/collections/people/new')) {
    switchTab('people'); openPersonEditor(null); return;
  }
  const pm = hash.match(/^#\/collections\/people\/entries\/([^/?]+)/);
  if (pm) { switchTab('people'); openPersonEditor(decodeURIComponent(pm[1])); return; }

  if (hash.startsWith('#/collections/stories/new')) {
    switchTab('stories'); openStoryEditor(null); return;
  }
  const sm = hash.match(/^#\/collections\/stories\/entries\/([^/?]+)/);
  if (sm) { switchTab('stories'); openStoryEditor(decodeURIComponent(sm[1])); return; }

  const pgm = hash.match(/^#\/collections\/pages\/entries\/([^/?]+)/);
  if (pgm) { switchTab('pages'); renderPageEditor(decodeURIComponent(pgm[1])); return; }

  switchTab('tree');
  renderTreeEditor(true);
}

// ---------------- Wire Static Shell Controls & Boot ----------------
function wireControls() {
  document.querySelectorAll('.adm-tab').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
  document.getElementById('adm-people-new')?.addEventListener('click', () => openPersonEditor(null));
  document.getElementById('adm-people-search')?.addEventListener('input', renderPeopleList);
  document.getElementById('adm-stories-new')?.addEventListener('click', () => openStoryEditor(null));
  document.getElementById('adm-stories-search')?.addEventListener('input', renderStoriesList);
  document.querySelectorAll('#adm-pages-subtabs .pg-pill').forEach((b) => b.addEventListener('click', () => renderPageEditor(b.dataset.page)));

  // Tree pan/zoom/search/controls
  const stage = document.getElementById('adm-tree-stage');
  let dragging = false, sx = 0, sy = 0, stx = 0, sty = 0;
  stage?.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.adm-tree-node') || e.target.closest('#adm-tree-drawer')) return;
    dragging = true; sx = e.clientX; sy = e.clientY; stx = state.treeTx; sty = state.treeTy;
    stage.classList.add('is-dragging'); stage.setPointerCapture(e.pointerId);
  });
  stage?.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    state.treeTx = stx + (e.clientX - sx); state.treeTy = sty + (e.clientY - sy);
    applyTreeTransform();
  });
  stage?.addEventListener('pointerup', () => { dragging = false; stage.classList.remove('is-dragging'); });
  stage?.addEventListener('pointercancel', () => { dragging = false; stage.classList.remove('is-dragging'); });

  document.getElementById('adm-tree-zoom-in')?.addEventListener('click', () => { state.treeScale = Math.min(2.2, state.treeScale * 1.2); applyTreeTransform(); });
  document.getElementById('adm-tree-zoom-out')?.addEventListener('click', () => { state.treeScale = Math.max(0.2, state.treeScale * 0.83); applyTreeTransform(); });
  document.getElementById('adm-tree-fit')?.addEventListener('click', () => {
    const r = stage.getBoundingClientRect();
    state.treeScale = Math.max(0.22, Math.min(1.0, Math.min((r.width - 24) / state.treeWorldW, (r.height - 24) / state.treeWorldH)));
    state.treeTx = (r.width - state.treeWorldW * state.treeScale) / 2;
    state.treeTy = Math.max(12, (r.height - state.treeWorldH * state.treeScale) / 2);
    applyTreeTransform();
  });
  document.getElementById('adm-tree-root')?.addEventListener('change', (e) => { state.treeRootId = e.target.value; renderTreeEditor(true); });
  document.getElementById('adm-tree-add-root')?.addEventListener('click', () => { switchTab('people'); openPersonEditor(null); });
  document.getElementById('adm-tree-drawer-close')?.addEventListener('click', () => {
    document.getElementById('adm-tree-drawer').hidden = true;
    state.treeSelectedId = null;
    document.querySelectorAll('.adm-tree-node').forEach((n) => n.classList.remove('is-selected'));
  });
  document.getElementById('adm-tree-search')?.addEventListener('input', (e) => {
    const q = e.target.value.trim().toLowerCase();
    if (!q) return;
    const found = Array.from(state.treeNodePos.entries()).find(([, n]) => String(n.p.data.name || '').toLowerCase().includes(q));
    if (found) {
      const [fid, pos] = found;
      const r = stage.getBoundingClientRect();
      state.treeScale = Math.max(state.treeScale, 0.72);
      state.treeTx = r.width / 2 - (pos.x + 105) * state.treeScale;
      state.treeTy = r.height / 2 - (pos.y + 29) * state.treeScale;
      applyTreeTransform();
      openTreeDrawer(fid);
    }
  });

  // Modal cancel
  document.getElementById('adm-link-cancel')?.addEventListener('click', () => {
    document.getElementById('adm-link-modal').hidden = true;
  });

  // Cloudflare Worker family-password login/logout
  const doWorkerLogin = async () => {
    const password = document.getElementById('adm-worker-pass')?.value || '';
    if (!password) return showToast('Please enter the family password.', 'error');
    try {
      const loginRes = await workerApi('/api/login', {
        method: 'POST',
        body: JSON.stringify({ password }),
      });
      state.workerToken = loginRes.token;
      localStorage.setItem(SESSION_KEY, loginRes.token);
      updateWorkerBanner();
      const livePayload = await workerApi('/api/data');
      applyLoadedRawPayload(livePayload);
      renderPeopleList();
      renderStoriesList();
      renderTreeEditor(true);
      showToast('Signed in! Live edits are ready.', 'ok');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };
  document.getElementById('adm-worker-login')?.addEventListener('click', doWorkerLogin);
  document.getElementById('adm-worker-pass')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') doWorkerLogin();
  });
  document.getElementById('adm-worker-logout')?.addEventListener('click', () => {
    state.workerToken = '';
    localStorage.removeItem(SESSION_KEY);
    updateWorkerBanner();
    showToast('Signed out.', 'ok');
  });

  // Direct GitHub auth connect/logout
  document.getElementById('adm-gh-connect')?.addEventListener('click', async () => {
    const val = document.getElementById('adm-gh-token').value.trim();
    if (!val || val.startsWith('••')) return;
    state.ghToken = val;
    try {
      await ghApi('');
      localStorage.setItem(TOKEN_KEY, val);
      updateGitHubBanner();
      await loadLiveFromGitHubGraphQL().catch(() => {});
      renderPeopleList();
      renderStoriesList();
      renderTreeEditor(true);
      showToast('Connected to GitHub!', 'ok');
    } catch (err) {
      state.ghToken = '';
      showToast(`Connection failed: ${err.message}`, 'error');
    }
  });
  document.getElementById('adm-gh-logout')?.addEventListener('click', () => {
    state.ghToken = '';
    localStorage.removeItem(TOKEN_KEY);
    updateGitHubBanner();
    showToast('Signed out from GitHub.', 'ok');
  });

  window.addEventListener('hashchange', handleHashRoute);
}

(async () => {
  wireControls();
  await detectModeAndLoad();
  renderPeopleList();
  renderStoriesList();
  handleHashRoute();
})();
