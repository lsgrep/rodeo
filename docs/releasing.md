# Releasing Rodeo

The public source is [lsgrep/rodeo](https://github.com/lsgrep/rodeo). GitHub Actions builds and publishes the desktop installers and CLI archives to **GitHub Releases**. Publish the CLI separately to [npm](https://www.npmjs.com/package/rdo.run) for stable releases.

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

## Publish the stable CLI to npm

Use the CLI package built and tested by the release workflow. Check out the stable tag in the public repository and sign in with an npm maintainer account. Run these commands from the repository root.

```sh
(
  set -eu
  version=$(node -p "require('./apps/cli/package.json').version")
  package="rdo.run-$version.tgz"
  test "$(git rev-parse HEAD)" = "$(git rev-parse "v$version^{commit}")"
  work=$(mktemp -d)
  gh release download "v$version" -p "$package" -p SHA256SUMS -D "$work"
  cd "$work"
  awk -v file="$package" '$2 == file' SHA256SUMS | shasum -a 256 -c -
  tar -xzf "$package" package/package.json
  test "$(node -p "require('./package/package.json').name")" = rdo.run
  test "$(node -p "require('./package/package.json').version")" = "$version"
  npm whoami
  npm publish "./$package" --access public --dry-run
  npm publish "./$package" --access public
)
```

The registry can take several minutes to serve the new version. Check `npm view rdo.run@latest version --prefer-online` until it matches the tag. Then run `npx --yes rdo.run@latest --version` from an empty directory to verify the public install. Keep the release archives available for existing links.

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
