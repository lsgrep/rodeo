# Releasing Rodeo

The public source is [lsgrep/rodeo](https://github.com/lsgrep/rodeo). Build one npm package, [rdo.run](https://www.npmjs.com/package/rdo.run), from that source. It contains the complete dashboard and session host, including the Goal orchestrator, investigations, the Apple VM build context and device mesh clients. The local runtime in `apps/server` runs on the user’s machine. Remote access uses separately hosted services. The public source excludes their implementations, database migrations and deployment configuration.

## Prepare a release

Use Node.js 24 and Go 1.26. Set the same new version in the root, workspaces and lockfile. From a clean checkout of the reviewed release commit run

```sh
npm ci
npm run typecheck
npm run test:modules
npm run test:restart
npm run test:cli
(cd mesh && go test ./...)
npm pack ./dist/cli --pack-destination dist
```

Inspect the tarball file list and try `npx --yes ./dist/rdo.run-<version>.tgz start` from a temporary workspace with the actual path to the tarball. Confirm that **Goals** opens. Check that the LICENSE, dependency notices, scripts and matching source link are present. Keep credentials, databases, unpublished history and machine-specific files out of the release.

## Publish

Tag the corresponding public source commit as `v<version>` and verify that the source link in the packaged README opens the exact code used to build it. The repository root and implementation workspaces are not release artifacts. Publish the tested tarball with `npm publish ./dist/rdo.run-<version>.tgz --access public` and check `npx rdo.run@latest --version`. Never reuse a published version.

Building the [static website](static-site.md) is independent of npm releases.

## Desktop for Apple Silicon

Use Node.js 24, Go 1.26 and the Xcode command line tools on an Apple Silicon Mac. The Electron shell serves the same dashboard and session host as the CLI. The build stages its runtime dependencies, license notices, Python PTY bridge, Apple helpers and native mesh binary outside the Electron archive. The npm package stays in `dist/cli`.

```sh
npm ci
npm run test:desktop
CSC_IDENTITY_AUTO_DISCOVERY=false npm run package:mac
npm run test:mac
```

Find the app in `apps/desktop/release/mac-arm64/Rodeo.app` and the DMG and ZIP in `apps/desktop/release/`. The last command verifies the disk image, extracts the ZIP into a temporary directory and starts the bundled backend with its own data directory. It checks dashboard assets, authenticated access and two listeners sharing a session host while another process occupies the requested port.

### GitHub Actions

[Desktop App](../.github/workflows/desktop.yml) builds on pushes to `main`, relevant pull requests and manual runs. Download the `rodeo-desktop-macos-arm64` artifact for testing. These builds have no Developer ID signature or notarization.

To publish desktop downloads, push a `desktop-v*` tag on a reviewed commit or run the workflow on `main` with **publish_release** selected. Only the release job has permission to write a GitHub release. The workflow leaves npm and the CLI release tags alone.

For a signed release, configure `MAC_CSC_LINK` and `MAC_CSC_KEY_PASSWORD` in GitHub Actions secrets. For notarization also configure `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` and `APPLE_TEAM_ID`. Without a certificate, the release build produces unsigned downloads. Keep certificates and passwords out of the repository.
