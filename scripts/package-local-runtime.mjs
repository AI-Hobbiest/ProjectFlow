import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

const root = process.cwd()
const outputRoot = resolve(root, 'release')
const packageRoot = join(outputRoot, 'ProjectFlow-Local')
const packageJson = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))

await rm(packageRoot, { recursive: true, force: true })
await mkdir(packageRoot, { recursive: true })
await mkdir(join(packageRoot, 'dist-local'), { recursive: true })
await mkdir(join(packageRoot, 'scripts'), { recursive: true })
await mkdir(join(packageRoot, 'node_modules'), { recursive: true })

await cp(join(root, 'dist'), join(packageRoot, 'dist'), { recursive: true })
await cp(join(root, 'dist-local', 'localServer.js'), join(packageRoot, 'dist-local', 'localServer.js'))
await cp(join(root, 'node_modules', 'sql.js'), join(packageRoot, 'node_modules', 'sql.js'), { recursive: true })
await cp(join(root, 'scripts', 'projectflow-owner.mjs'), join(packageRoot, 'scripts', 'projectflow-owner.mjs'))

const portablePackage = {
  name: 'projectflow-local-runtime',
  private: true,
  version: packageJson.version,
  type: 'module',
  scripts: {
    start: 'node dist-local/localServer.js',
    'owner:keygen': 'node scripts/projectflow-owner.mjs keygen',
    'owner:provision': 'node scripts/projectflow-owner.mjs provision',
  },
  dependencies: {
    'sql.js': '1.17.0',
  },
}
await writeFile(join(packageRoot, 'package.json'), JSON.stringify(portablePackage, null, 2) + '\n', 'utf8')

const instructions = [
  'PROJECTFLOW LOCAL RUNTIME',
  '=========================',
  '',
  'REQUIREMENTS',
  '- Windows 10/11 64-bit.',
  '- Node.js 22 LTS (64-bit) installed once.',
  '- No GitHub connection or npm/package-registry access is needed after extracting this ZIP.',
  '',
  'FIRST PC - ONE-TIME OWNER SETUP',
  '1. Extract this ZIP to a local folder (not inside OneDrive/SharePoint).',
  '2. Open PowerShell in that folder.',
  '3. Run:',
  '     node scripts/projectflow-owner.mjs keygen',
  '     node scripts/projectflow-owner.mjs provision --data-dir "$env:LOCALAPPDATA\\ProjectFlow\\data"',
  '4. Follow the prompts. Your Owner password is entered locally and is not synchronised.',
  '5. Start ProjectFlow with Start-ProjectFlow.bat.',
  '6. Open http://127.0.0.1:4173 in any browser on this PC.',
  '',
  'ADDING A SECOND PC',
  '1. Install Node.js 22 LTS and extract the same approved ZIP locally.',
  '2. Securely copy owner-private.pem, owner-public.pem and owner-profile.json from:',
  '     %LOCALAPPDATA%\\ProjectFlow\\Owner',
  '   on the first PC to the same folder on the second PC.',
  '3. Use an encrypted removable drive or another protected offline transfer.',
  '   NEVER put owner-private.pem in GitHub, OneDrive, SharePoint, email or the sync hub.',
  '4. On the second PC run:',
  '     node scripts/projectflow-owner.mjs provision --data-dir "$env:LOCALAPPDATA\\ProjectFlow\\data"',
  '   Set a separate local password when prompted.',
  '5. Start ProjectFlow with Start-ProjectFlow.bat.',
  '',
  'MULTI-DEVICE SYNCHRONISATION',
  '- On each PC, open Administration > Data & Sync during first setup.',
  '- Use Browse to select the shared folder inside the locally synchronised OneDrive location shown in Windows File Explorer. The folder picker can create a new ProjectFlow folder if needed.',
  '- Select the same shared folder on every PC. ProjectFlow validates that the selected folder is under the current Windows account OneDrive location.',
  '- Use the same shared sync secret (24+ characters).',
  '- Use a different device-key unlock secret on each PC (24+ characters).',
  '- Export the device invitation from each PC and import it on the other PC.',
  '- The local Node runtime runs the two-minute sync loop while its process is open.',
  '- The active SQLite database remains local. Only encrypted delta packages and signed acknowledgements are written to the shared folder.',
  '',
  'STOPPING',
  '- Close the runtime with Ctrl+C in its console window.',
  '- The console runtime must stay open for the local background sync service to run.',
  '',
  'DATA LOCATIONS',
  '- Business database: %LOCALAPPDATA%\\ProjectFlow\\data\\projectflow.sqlite',
  '- Local Owner credentials: %LOCALAPPDATA%\\ProjectFlow\\data\\security.sqlite',
  '- Owner key files: %LOCALAPPDATA%\\ProjectFlow\\Owner',
].join('\n')
await writeFile(join(packageRoot, 'LOCAL-SETUP.txt'), instructions + '\n', 'utf8')

const startBat = '@echo off\nsetlocal\ncd /d "%~dp0"\nwhere node >nul 2>nul\nif errorlevel 1 (\n  echo Node.js 22 LTS is required. Install it once, then run this file again.\n  pause\n  exit /b 1\n)\nnode dist-local\\localServer.js\npause\n'
await writeFile(join(packageRoot, 'Start-ProjectFlow.bat'), startBat, 'utf8')

const manifest = {
  product: 'ProjectFlow',
  version: packageJson.version,
  runtime: 'Node.js 22 LTS',
  generatedAtUtc: new Date().toISOString(),
  contents: ['dist', 'dist-local/localServer.js', 'node_modules/sql.js', 'scripts/projectflow-owner.mjs'],
  mode: 'offline-after-download',
}
await writeFile(join(packageRoot, 'runtime-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
process.stdout.write('Portable local runtime staged at ' + packageRoot + '\n')
