# Development environment setup

This guide reproduces the current `dsh-live-flowchart` development environment on another device. Configuration and versions were inspected on December 4, 2026.

## Required tools

| Tool | Requirement | Version observed on the original device |
| --- | --- | --- |
| Node.js | Use Node 26.8.1 for the closest match. Installed tooling supports Node 22.12+, 24.x, or 26+ according to its engine ranges. | 26.8.1 |
| npm | Included with Node. Version 11.19.0 matches the original device. | 11.19.0 |
| Git | Required to clone, pull, commit, and push. | 2.54.0.windows.1 |
| Browser | A current desktop browser for the React Flow canvas. | No browser version is pinned |
| uv | Optional, for running the Python mock producer. | 0.11.28 |
| Python | Optional, for `tools/mock_ai.py`. Use Python 3.12 as a setup choice. The repository does not pin a Python version. | Not verified |

Install Node from [nodejs.org](https://nodejs.org/), Git from [git-scm.com](https://git-scm.com/), and optionally uv using its [installation instructions](https://docs.astral.sh/uv/getting-started/installation/). Restart your terminal after installation so PATH changes take effect.

The README and Windows launcher say Node 22+. The installed Vite and Vitest packages require a more specific version. Avoid Node 22.0 through 22.11 and Node 23 or 25 when reproducing this setup.

## Clone and install

Run these commands in PowerShell from the folder where you keep projects.

```powershell
git clone https://github.com/flysandwichNOTFOUND/DeepSeek-Visual-Architect-Plugin.git
cd DeepSeek-Visual-Architect-Plugin
node --version
npm --version
git --version
npm ci
```

The cloned repository root contains `package.json`, `package-lock.json`, `src/`, and `launcher.bat`. Run npm and Git commands there. On the original device, this root is `C:\Users\frank\DeepSeek Visual Architect Plugin\dsh-live-flowchart`. Cloning from GitHub puts those same contents directly inside the folder created by `git clone`.

`npm ci` installs the exact dependency tree from `package-lock.json`. Keep that file with the project and use it when setting up a new device. Internet access is needed for the initial clone and package download.

If the repository already exists on the other device, enter its root, review `git status`, pull the desired branch when local changes allow it, and run `npm ci` again.

## Libraries

All libraries below are installed automatically by `npm ci`. No global Vite, TypeScript, or Vitest installation is required.

| Runtime library | package.json range | Locked version | Purpose |
| --- | --- | --- | --- |
| `react` | `^19.3.1` | 19.3.1 | UI components and state |
| `react-dom` | `^19.3.1` | 19.3.1 | Browser rendering |
| `@xyflow/react` | `^12.12.1` | 12.12.1 | React Flow graph editor |
| `@xyflow/system` | `^0.0.84` | 0.0.84 | Graph interaction utilities |
| `zod` | `^4.6.7` | 4.6.7 | Graph, operation, and proposal validation |

| Development library | package.json range | Locked version | Purpose |
| --- | --- | --- | --- |
| `typescript` | `^5.9.3` | 5.9.3 | Static type checking |
| `vite` | `^8.3.5` | 8.3.5 | Development server and production bundler |
| `vitest` | `^5.1.0` | 5.1.0 | Automated tests |
| `@types/react` | `^19.3.0` | 19.3.0 | React TypeScript definitions |
| `@types/react-dom` | `^19.3.0` | 19.3.0 | React DOM TypeScript definitions |

## Start the application

```powershell
npm run dev -- --host 127.0.0.1 --port 5173 --strictPort
```

Keep this terminal running and open [http://127.0.0.1:5173/](http://127.0.0.1:5173/) on the same device. Stop the server with Ctrl+C. `--strictPort` reports an occupied port instead of silently switching to another port. If necessary, use `--port 5174` and open the matching address.

On Windows, double-clicking `launcher.bat` is another entry point. It changes to its own folder, runs `npm ci` when `node_modules` is absent, and starts Vite with `--open`. Vite prints the actual address. After dependency changes, run `npm ci` manually even if `node_modules` already exists.

## Verify the installation

```powershell
npm run typecheck
npm test
npm run build
npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

The build writes `dist/`. The final command serves the production build at [http://127.0.0.1:4173/](http://127.0.0.1:4173/). Keep that terminal running while viewing it. Check that the canvas loads, nodes can be dragged, and example graph JSON can be imported.

## Optional Python mock producer

The browser app uses TypeScript and JavaScript. The existing Python script produces sample AI proposals using Python's standard library. It requires no pip packages, database, model account, or API key. A real scraping/model backend and the DSH plugin remain roadmap work.

Run from the repository root in a second terminal while Vite is running.

```powershell
uv python install 3.12
uv run --no-project --no-cache --python 3.12 tools/mock_ai.py
```

In the application, enable **Watch AI output**. The script writes `public/ai-output/latest.json`, which the browser polls every three seconds at `/ai-output/latest.json`. Review the proposal and click **Apply** to change the graph.

Other supported examples follow.

```powershell
uv run --no-project --no-cache --python 3.12 tools/mock_ai.py --base-revision 3
uv run --no-project --no-cache --python 3.12 tools/mock_ai.py --document examples/checkout-flow.json
uv run --no-project --no-cache --python 3.12 tools/mock_ai.py --invalid
uv run --no-project --no-cache --python 3.12 tools/mock_ai.py --clear
```

The default proposal targets the starter graph. Use a document proposal when testing against a different graph. The mock writes files atomically. For active proposal generation, use the development server, which serves the current files under `public/`. A production build copies public files at build time.

## Project configuration

`package.json` declares ES modules with `"type": "module"` and these scripts.

```json
{
  "dev": "vite",
  "build": "tsc --noEmit && vite build",
  "preview": "vite preview",
  "typecheck": "tsc --noEmit",
  "test": "vitest run"
}
```

The repository's `tsconfig.json` contains the following settings.

```json
{
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2022", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "jsx": "react-jsx",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "resolveJsonModule": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true,
    "noEmit": true
  },
  "include": ["src"]
}
```

Vite uses its default configuration and `index.html` as the entry page. `src/main.tsx` mounts the React application. There is no custom Vite configuration file or required environment variable in the current source. The mock setup needs no `.env` file. DSH installation and configuration are documented separately in `docs/dsh-architecture.md` as integration research.

## Moving local work and settings

- Commit and push source changes on the original device, then pull them on the new device.
- Recreate `node_modules/` with `npm ci`. Recreate `dist/` with `npm run build`.
- Export the current graph from the application and import its JSON on the new device. Browser memory and localStorage do not transfer through Git.
- The watch-output toggle and palette preference are stored in each browser's localStorage. Set them again on the new device.
- `.env`, `.env.*` except `.env.example`, `.dsh-config.local.yaml`, and generated `public/ai-output/*.json` and `*.tmp` files are ignored by Git. Transfer any future required secrets through a private channel.

## Troubleshooting

| Symptom | Action |
| --- | --- |
| `not a git repository` | Enter the cloned folder that contains `.git` and `package.json`. Run `git rev-parse --show-toplevel` to confirm. |
| Missing `dev` script or missing package.json | Enter the repository root before running npm. |
| `node` or `npm` is unrecognized | Install Node, restart the terminal, and verify PATH. |
| PowerShell blocks `npm.ps1` | Use `npm.cmd ci` and `npm.cmd run dev` in the same commands. |
| Browser cannot connect | Keep Vite running, use the exact printed URL, and try the explicit loopback command above. In an isolated agent environment, the server may need permission to run outside that sandbox. |
| Port 5173 is occupied | Stop the existing server or choose another port and open its matching URL. |
| Engine/version errors | Check `node --version` against the requirements above, then rerun `npm ci`. |
| AI proposal does not appear | Enable Watch AI output, run the mock on the same device, and check that `public/ai-output/latest.json` exists. |
| Graph changes are rejected | Inspect validation messages, the batch's `baseRevision`, referenced node IDs, and locked elements. |

GitHub authentication is needed to push changes. Use your account's Git credential manager, GitHub CLI authentication, or configured SSH credentials. Never copy another device's credentials into the repository.
