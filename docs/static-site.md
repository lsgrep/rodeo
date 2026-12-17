# Static website

The local app and rdo.run share the [homepage](../apps/web/src/components/HomePage.tsx), [tour](../apps/web/src/components/HomeTour.tsx), [examples](../apps/web/src/components/HomeFeatures.tsx) and [styles](../apps/web/src/home.css). Open `/arena` for the local dashboard. The [static builder](../apps/web/site/build.tsx) adds site metadata and public sign-in pages. Keep third-party scripts out of the local app and all pages on the sign-in origin.

Use Node.js 24. From a fresh checkout run

```sh
npm ci
npm run test:site
(cd apps/web && node --import tsx --test test/homeRouting.test.ts test/cloudAuth.test.ts)
npm run build -w @rodeo/web
```

Review the static output in `dist/site` on desktop and mobile. Check the install command, appearance controls, demos, examples and sign-in. Review media for private information before adding it. The static build runs without the local app server. Production deployment is managed separately from this repository and from npm releases.
