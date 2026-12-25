# Releasing Rodeo

The public source is [lsgrep/rodeo](https://github.com/lsgrep/rodeo). Releases are built and distributed automatically through **GitHub Releases** — no npm publish step is required.

Each release publishes:

- **macOS Desktop App (Apple Silicon):** `.dmg` and `.zip`
- **CLI Package (macOS & Linux):** `rdo.run-<version>.tgz` and `rdo.run.tgz`
- **Checksums:** `SHA256SUMS`

## Cut a Release

1. Bump the version consistently across `package.json`, workspace manifests, and `package-lock.json`.
2. Commit and push to `main`.
3. Create and push a version tag:

```sh
git tag v<version>
git push origin v<version>
```

The [Release Packages](../.github/workflows/desktop.yml) workflow automatically:

1. Runs typechecks, unit tests, module tests, restart tests, and Go mesh tests.
2. Builds the web dashboard, standalone CLI bundle, and macOS desktop app.
3. Verifies the CLI tarball (`scripts/cli.test.mjs`) and packaged macOS disk image (`npm run test:mac`).
4. Generates `SHA256SUMS` and publishes all packages to the GitHub Release for `v<version>`.

You can also trigger a manual release from **Actions → Release Packages → Run workflow** with `publish_release` enabled.

## Local Verification

Use Node.js 24, Go 1.26, and Xcode command line tools on an Apple Silicon Mac:

```sh
npm ci
npm run typecheck
npm run test:desktop
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac
npm run test:mac
npm run test:cli
```

## Signing and Notarization

For signed macOS releases, configure `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD` in GitHub Actions secrets. For notarization, also configure `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. Without these secrets, the workflow publishes unsigned macOS packages.
