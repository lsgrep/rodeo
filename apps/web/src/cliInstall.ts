import { repo, sitePaths } from './siteLinks';

export const npmPackage = 'https://www.npmjs.com/package/rdo.run';
export const npmGuide = sitePaths.cli + '#npm';
export const sourceGuide = sitePaths.cli + '#source';
export const installCommand = 'npm install -g rdo.run';
export const npxCommand = 'npx rdo.run@latest start';
export const startCommand = 'rodeo start';

// Install a copy so the command still works after the source checkout moves.
export const sourceCommand = [
  `git clone ${repo}.git`,
  'cd rodeo',
  'npm ci',
  'npm run build:cli',
  'npm install -g --install-links ./dist/cli',
].join('\n');
