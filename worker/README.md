# Cloudflare Worker Auth Proxy (`margs-family-admin`)

Lets Marg log into **`https://margsworld.github.io/Margs-Family-History/admin/`** using a **single simple family password** — keeping your GitHub token securely encrypted on Cloudflare (**\$0/month**, exact same `margsworld.github.io` domain).

## What You Need to Provide
1. A free **Cloudflare account** (sign up at `cloudflare.com` if you don't have one).
2. A **GitHub Fine-Grained Personal Access Token** scoped **only** to `MargsWorld/Margs-Family-History` with:
   - **Contents:** Read and write
   - **Actions:** Read-only *(optional, powers the “Publishing… Live!” badge)*
3. A **simple family password** for Marg (e.g. a memorable passphrase she can easily type).
4. A random **session secret** string (any long random string — keeps sessions securely signed).

## 3-Minute Deploy Steps
From inside this `worker/` folder:

```bash
npm install
npx wrangler login

# Set your 3 encrypted secrets (Wrangler prompts safely for each value):
npx wrangler secret put ADMIN_PASSWORD
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put SESSION_SECRET

# Deploy!
npx wrangler deploy
```

Wrangler will print your Worker URL, e.g.:
```
https://margs-family-admin.<your-subdomain>.workers.dev
```

## Connect GitHub Pages to Your Worker
1. Open your GitHub repository → **Settings → Secrets and variables → Actions → Variables**.
2. Click **New repository variable**:
   - Name: `PUBLIC_ADMIN_WORKER_URL`
   - Value: `https://margs-family-admin.<your-subdomain>.workers.dev`
3. Re-run the **Deploy to GitHub Pages** workflow (or push any commit).
4. Visit `https://margsworld.github.io/Margs-Family-History/admin/` — Marg now sees a simple **Family Password** login box!

## Yearly Maintenance (Zero Work for Marg)
When your GitHub token eventually expires, simply run:
```bash
npx wrangler secret put GITHUB_TOKEN
```
Marg never gets logged out and never has to paste a token!
