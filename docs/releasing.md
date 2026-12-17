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
