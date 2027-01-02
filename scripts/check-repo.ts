// What only this extension needs. `turbowarp-extension-tools repo check` runs first and checks
// what the whole family shares.
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {promisify} from 'node:util';
import {serializeAssetCacheManifest} from '../src/server-manifest.ts';

interface PackageMetadata {
  name: string;
  version: string;
  homepage?: string;
  scripts?: Record<string, string>;
}

interface RepoPolicy {
  packageType: string;
  homepage: string;
  extension: {
    id: string;
    standaloneBundle: string;
    manifest: string;
    compositionBundle: string;
    compositionTypes: string;
  };
  exceptions: {
    cache: boolean;
    compositionApi: boolean;
  };
}

interface PackResult {
  files: {path: string}[];
}

const execFileAsync = promisify(execFile);
const errors: string[] = [];

const packageMetadata = JSON.parse(await readFile('package.json', 'utf8')) as PackageMetadata;
const policy = JSON.parse(await readFile('repo-policy.json', 'utf8')) as RepoPolicy;
const readme = await readFile('README.md', 'utf8');
const blockReference = await readFile('docs/block-reference.md', 'utf8');
const compositionApi = await readFile('docs/composition-api.md', 'utf8');
const runtimeContracts = await readFile('docs/runtime-contracts.md', 'utf8');
const blockDefinitions = JSON.parse(await readFile('src/block-definitions.json', 'utf8')) as unknown;
const extensionManifest = await readFile('dist/extension-manifest.json', 'utf8');

// The host reads the leading comments before allowing extension code to run.
const standaloneBundle = await readFile('dist/asset-cache.js', 'utf8');
const header = standaloneBundle.match(/^(?:\/\/[^\n]*(?:\n|$))*/u)?.[0] ?? '';
if (!/^\/\/ Unsandboxed: required$/mu.test(header)) {
  throw new Error('dist/asset-cache.js must declare Unsandboxed: required in its header.');
}

checkPolicy();
checkPackageMetadata();
checkReadme();
checkSplitDocuments();
checkExtensionManifest();
await checkPackContents();

if (errors.length > 0) {
  throw new Error(`Repository policy check failed:\n- ${errors.join('\n- ')}`);
}

process.stdout.write('Repository policy is aligned.\n');

function checkPolicy() {
  if (policy.packageType !== 'extension-composition') {
    errors.push('repo-policy.json packageType must be extension-composition');
  }
  if (policy.homepage !== 'pages') errors.push('repo-policy.json homepage must record Pages as the user entrypoint');
  if (!policy.exceptions?.cache || !policy.exceptions?.compositionApi) {
    errors.push('repo-policy.json must record cache and Composition API exceptions');
  }
}

function checkPackageMetadata() {
  if (packageMetadata.homepage !== 'https://kubohiroya.github.io/turbowarp-asset-cache/') {
    errors.push('package.json homepage must point to the Pages user guide');
  }
  if (/\bnpm run\b/u.test(packageMetadata.scripts?.prepack ?? '')) {
    errors.push('package.json prepack must use pnpm commands');
  }
}

function checkExtensionManifest() {
  const expected = serializeAssetCacheManifest(policy.extension.id, blockDefinitions);
  if (extensionManifest !== expected) {
    errors.push('dist/extension-manifest.json must match src/block-definitions.json byte-for-byte');
  }
}

function checkReadme() {
  for (const heading of [
    '## User Guide',
    '## Choose an Integration',
    '## Installation',
    '## Quick Start',
    '## Composition Example',
    '## Integration Overview',
    '## Development',
    '## Release',
    '## License'
  ]) {
    if (!readme.includes(`${heading}\n`)) errors.push(`README.md must include ${heading}`);
  }
  const installLine = `pnpm add --save-exact ${packageMetadata.name}@${packageMetadata.version}`;
  const cdnUrl = `https://cdn.jsdelivr.net/npm/${packageMetadata.name}@${packageMetadata.version}/dist/asset-cache.js`;
  if (!readme.includes(installLine)) errors.push('README.md install example must match package version');
  if (!readme.includes(cdnUrl)) errors.push('README.md CDN URL must match package version');
  if (!readme.includes('corepack enable') || !readme.includes('pnpm install --frozen-lockfile')) {
    errors.push('README.md must document the Node/pnpm baseline');
  }
  if (!readme.includes('docs/composition-api.md') || !readme.includes('docs/runtime-contracts.md')) {
    errors.push('README.md must link to split contract documents');
  }
  if (readme.includes('<!-- BEGIN GENERATED BLOCKS -->') || readme.includes('## Blocks')) {
    errors.push('README.md must stay an entrypoint and not contain the generated block reference');
  }
  if (!readme.includes('SPDX-License-Identifier: MPL-2.0')) {
    errors.push('README.md License section must include the SPDX identifier');
  }
}

function checkSplitDocuments() {
  if (!compositionApi.startsWith('## Composition API\n')) {
    errors.push('docs/composition-api.md must start with the Composition API section');
  }
  for (const phrase of [
    'DOM image resources',
    'Verified remote binary cache',
    'Transactional binary bundles',
    'Session-only binary backing'
  ]) {
    if (!compositionApi.includes(phrase)) errors.push(`docs/composition-api.md must preserve ${phrase}`);
  }
  for (const phrase of [
    '## Resource identifiers',
    '## Runtime text assets',
    '## Diagnostic errors',
    '## Actor animation input',
    '## Loading indicator compatibility'
  ]) {
    if (!runtimeContracts.includes(phrase)) errors.push(`docs/runtime-contracts.md must preserve ${phrase}`);
  }
  if (!blockReference.includes('<!-- BEGIN GENERATED BLOCKS -->') || !blockReference.includes('<!-- END GENERATED BLOCKS -->')) {
    errors.push('docs/block-reference.md must contain generated block markers');
  }
  const legacyPoseNamePattern = new RegExp([
    ['tm', 'pose'].join(''),
    ['TM', 'Pose'].join(''),
    ['TM', 'POSE'].join('')
  ].join('|'), 'u');
  if (legacyPoseNamePattern.test(`${readme}\n${compositionApi}\n${runtimeContracts}\n${blockReference}`)) {
    errors.push('documentation must not retain legacy pose-era naming');
  }
}

async function checkPackContents() {
  const {stdout} = await execFileAsync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json']);
  const [pack] = JSON.parse(stdout) as PackResult[];
  if (!pack) {
    errors.push('npm pack must report a package');
    return;
  }
  const files = new Set(pack.files.map((file) => file.path));
  for (const file of [
    policy.extension.standaloneBundle,
    policy.extension.manifest,
    policy.extension.compositionBundle,
    policy.extension.compositionTypes
  ]) {
    if (!files.has(file)) errors.push(`npm pack must include ${file}`);
  }
}
