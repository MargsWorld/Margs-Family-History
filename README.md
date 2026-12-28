# Marg’s Family History

A modern, responsive, **GitHub Pages–hosted** family history site migrated from the original Apple iWeb export (`MargsWorld/Margs-Family-History`, `hosting` branch), preserving the original **PhotoGray** scrapbook aesthetic while adding:

- **Interactive 6-generation Family Tree** (pan, zoom, fit, search, center on any person, Chart ↔ List view)
- **Instant site-wide search** (`Ctrl+K` or Search button) across all 82 ancestors and 20 stories
- **Photo Lightbox** with keyboard navigation (`←`, `→`, `Esc`)
- **Responsive mobile/tablet layout** with a clean hamburger navigation drawer
- **Sveltia CMS Admin Portal (`/admin/`)** so Marg can edit stories, drag & drop photos, and add family members straight from her browser (every save commits automatically to GitHub!)
- **Legacy URL redirects** so old bookmarks like `Doris_Benson.html` or `Family_Tree.html` keep working

## What Was Migrated
- All **46 legacy iWeb HTML pages** (including **22 person biographies**, **20 stories/couple pages/ephemera**, **Welcome**, **Photos**, **Bibliography**, and **Family Tree**)
- **82 ancestors** across 6 generations parsed from `Family_Tree.html`
- **188 genuine photos & illustrations** saved cleanly in `public/images/`
- Thousands of words rescued from Apple iWeb rasterized `shapeimage_*.png` text boxes (such as *“What you should know”* callouts, *Pops Yarns*, *James Bradley*, and *In Defense of Richard Stait*) into real, editable Markdown!

## Local Development
```bash
npm install
npm run dev
```
Open the local URL printed by Astro (e.g., `http://localhost:4321/Margs-Family-History/`).

To build the production static site:
```bash
npm run build
```

## Dual-Site Hosting (Original Site Stays Untouched!)
- **Original Apple iWeb site (untouched):** `hosting` branch → `https://margsworld.github.io/Margs-Family-History/`
- **New Astro site (with Admin Panel):** `main` branch → **`https://margs-family-history.pages.dev/`** (Cloudflare Pages)
- **Admin Panel:** **`https://margs-family-history.pages.dev/admin/`** (backed by Cloudflare Worker `https://margs-family-admin.danparise.workers.dev`)

### Deploying the New Site to Cloudflare Pages
1. Push this project to the **`main`** branch of `MargsWorld/Margs-Family-History` (do **not** overwrite the `hosting` branch — `.github/workflows/deploy.yml` only runs a build check on `main`, so the old GitHub Pages site stays untouched!).
2. In Cloudflare Dashboard → **Workers & Pages → `margs-family-history` → Settings → Builds & deployments**, connect the GitHub repo `MargsWorld/Margs-Family-History` (`main` branch, Build command: `npm run build`, Build output directory: `dist`).
3. Every time Marg clicks **Save** in `/admin/`, her change commits to `main` and Cloudflare Pages automatically rebuilds `https://margs-family-history.pages.dev/` in ~1 minute!

*(Optional one-command direct preview deploy before pushing to GitHub: `npx wrangler login` then `npx wrangler pages deploy dist --project-name margs-family-history`.)*

## Setting Up the `/admin/` Editor for Marg

### Option A (Recommended) — Free Cloudflare Worker Proxy (Simple Family Password, Same `margsworld.github.io` Domain, \$0)
Keep the entire website and `/admin/` on `https://margsworld.github.io/Margs-Family-History/`, while storing your GitHub token securely encrypted on Cloudflare. Marg just enters one **simple family password** once on her computer/iPad, never touches GitHub, and gets instant live GitHub read-back + a **“Publishing… ✓ Live on website!”** badge.

Full instructions are in [`worker/README.md`](./worker/README.md). In short:
```bash
cd worker
npm install
npx wrangler login
npx wrangler secret put ADMIN_PASSWORD   # family password for Marg
npx wrangler secret put GITHUB_TOKEN     # Fine-Grained PAT (Contents R/W + Actions Read)
npx wrangler secret put SESSION_SECRET   # any long random string
npx wrangler deploy
```
Then add the printed Worker URL as a GitHub Actions variable named **`PUBLIC_ADMIN_WORKER_URL`** (*Settings → Secrets and variables → Actions → Variables*) and re-run the deploy workflow.

### Option B — Direct GitHub Token Mode (Zero Extra Accounts, \$0)
If you don't set `PUBLIC_ADMIN_WORKER_URL`, `/admin/` automatically falls back to direct GitHub token login:
1. Create a **Fine-Grained Personal Access Token** scoped **only** to `MargsWorld/Margs-Family-History` with **Contents: Read & write** (and optional **Actions: Read-only** for live publish status).
2. Open `https://margsworld.github.io/Margs-Family-History/admin/`, paste the token once, and click **Connect**.
3. Bookmark that page as **“Edit Family History”**.

### Built-In Self-Management Features
- **One-click Edit buttons** on every person, story, Welcome, Photos, and Bibliography page jumping straight into that exact item in `/admin/`
- **Automatic photo resizing & WebP optimization** when Marg drags huge phone or scanner photos into the editor
- **Automatic Hourglass Family Tree**: connecting Father/Mother/Spouse automatically computes generations and places ancestors on the right and children/grandchildren on the left (no manual generation numbers or checkboxes needed!)
- **Bulletproof content schema**: blank optional inputs or unfinished photo rows won’t break automated builds
- **Editable Site Settings** (`src/content/settings/site.json`) for the site title, tagline, footer note, contact email, and default Family Tree starting person
- **Built-in `/help/` page** linked right from the site footer with plain-English instructions

See [`ADMIN_GUIDE.md`](./ADMIN_GUIDE.md) for a friendly, printable guide you can hand directly to Marg.
