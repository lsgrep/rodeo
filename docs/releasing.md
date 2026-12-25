# Releasing Rodeo

The public source is [lsgrep/rodeo](https://github.com/lsgrep/rodeo). Releases are built and distributed automatically through **GitHub Releases** — no npm publish step is required.

Each release publishes:

- **macOS Desktop App (Apple Silicon):** `.dmg` and `.zip`
- **Linux Desktop App (x64):** `.AppImage` and `.deb`
- **Windows Desktop App (x64):** `.exe` (NSIS installer) and `.zip`
- **CLI Package (macOS, Linux & Windows):** `rdo.run-<version>.tgz` and `rdo.run.tgz`
- **Checksums:** `SHA256SUMS`

## Cut a Release

1. Bump the version consistently across `package.json`, workspace manifests, and `package-lock.json`.
2. Commit and push to `main`.
3. Create and push a version tag:

```sh
git tag v<version>
git push origin v<version>
```

The [Release Packages](../.github/workflows/desktop.yml) workflow automatically runs parallel jobs for CLI/tests (`ubuntu-latest`), Linux (`ubuntu-latest`), Windows (`windows-latest`), and macOS (`macos-15`), verifies the CLI tarball and macOS disk image, generates `SHA256SUMS`, and publishes all packages to the GitHub Release for `v<version>`.

You can also trigger a manual release from **Actions → Release Packages → Run workflow** with `publish_release` enabled.

## Local Verification

```sh
npm ci
npm run typecheck
npm run test:desktop
npm run test:cli
```

On macOS (Apple Silicon): `CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac && npm run test:mac`.
On Linux (x64): `npm run build:desktop && npm run dist:linux -w @rodeo/desktop`.
On Windows (x64): `npm run build:desktop && npm run dist:win -w @rodeo/desktop`.

## Signing and Notarization

For signed macOS releases, configure `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD` in GitHub Actions secrets. For notarization, also configure `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and `APPLE_TEAM_ID`. Without these secrets, the workflow publishes unsigned desktop packages.
