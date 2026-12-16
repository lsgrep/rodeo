# Publishing rdo.run

[https://rdo.run](https://rdo.run) serves the **rodeo-core** Cloudflare Pages project. Production uses direct uploads from **dist/site** with branch **main**. GitHub holds the source. Pushing a commit alone leaves the live website unchanged.

## 1. Confirm the source

Use the public [lsgrep/rodeo](https://github.com/lsgrep/rodeo) repository. Run these checks from the repository root.

```sh
git remote -v
git status -sb
git log -1 --oneline
gh api repos/lsgrep/rodeo/commits/main --jq .sha
```

If the checkout points at a different repository, use a separate public checkout. Start from the current public main and bring over only the intended website changes. Never push another repository's branch history to public main.

```sh
gh repo clone lsgrep/rodeo rodeo-public
cd rodeo-public
npm ci
```

Use Node.js 24 or newer. An existing checkout with current dependencies can skip installation.

## 2. Edit and test

| Change | Source |
| --- | --- |
| Shared introduction, install command and local Arena links | [HomePage.tsx](../apps/web/src/components/HomePage.tsx) |
| Static HTML, metadata and copied files | [build.tsx](../apps/web/site/build.tsx) |
| Demo selector, playback and recordings | [Tour.tsx](../apps/web/site/Tour.tsx), [appearance.tsx](../apps/web/site/appearance.tsx), [demos](../apps/web/site/demos) |
| Workflow examples | [Features.tsx](../apps/web/site/Features.tsx) |
| Site styles and security headers | [site.css](../apps/web/site/site.css), [_headers](../apps/web/site/_headers) |

Review every recording for private project data before publishing. Give replaced media a fresh filename and update its references so cached responses cannot hide the change. Keep local Arena links out of the public build.

```sh
npm run test:site
(cd apps/web && node --import tsx --test test/homeRouting.test.ts)
git diff --check
git status --short
```

The site test runs `npm run build:site`, which recreates `dist/site`. Check the layout at desktop and phone widths, the copy button, theme and font menus, each clip and the expandable examples. No app server, CLI build, version bump or npm publication is needed.

## 3. Publish a requested website update

Commit the reviewed changes and merge them into public main. From a clean checkout of that exact revision, confirm the Cloudflare account and project. Use `npx wrangler login` if interactive sign-in is needed.

```sh
npx wrangler whoami
npx wrangler pages project list
npx wrangler pages deployment list --project-name rodeo-core
```

Confirm that **rodeo-core** lists **rdo.run** and record the previous working production deployment. Run the following block from the public checkout. It stops if the source differs from public main or a check fails.

```sh
(
  set -e
  test -z "$(git status --porcelain)"
  test "$(git rev-parse HEAD)" = "$(gh api repos/lsgrep/rodeo/commits/main --jq .sha)"
  npm run test:site
  (cd apps/web && node --import tsx --test test/homeRouting.test.ts)
  npx wrangler pages deploy dist/site --project-name rodeo-core --branch main
)
```

Only upload `dist/site`. The local dashboard build in `apps/web/dist` and the npm package are separate artifacts.

## 4. Verify production

Save the deployment URL printed by Wrangler. Check the custom domain too. The following compares the live HTML and every demo file with the tested build.

```sh
(
  set -e
  tmp=$(mktemp)
  trap 'rm -f "$tmp"' EXIT
  curl -fsSL https://rdo.run/ -o "$tmp"
  cmp dist/site/index.html "$tmp"
  for file in dist/site/demos/*; do
    curl -fsSL "https://rdo.run/demos/$(basename "$file")" -o "$tmp"
    cmp "$file" "$tmp"
  done
)
```

If the deployment URL works but the domain differs, recheck the exact live URLs after propagation. Inspect response headers for stale cache entries. A successful cache-busting query alone does not verify the URL visitors use.

For a broken rollout, restore the previous working production deployment in Cloudflare Pages under **rodeo-core → Deployments**. Repeat the checks against that revision and fix the source before the next upload. Report the source commit, deployment URL, and verification results separately.
