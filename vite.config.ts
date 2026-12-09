import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

const root = dirname(fileURLToPath(import.meta.url));
/**
 * Folder shared with the DSH plugin: workspaces.json at the top, then one
 * folder per DSH workspace with latest.json and status.json in and
 * app-state.json out.
 */
const AI_OUTPUT_DIR = resolve(root, 'public/ai-output');
/** Largest app state accepted (a big graph is a few hundred KB). */
const MAX_BODY = 5 * 1024 * 1024;
/** A workspace folder name as the plugin writes it. */
const WORKSPACE_KEY = /^[a-z0-9][a-z0-9-]{0,80}$/;

/**
 * Dev-server endpoint the app posts its graph and DSH controls to. It writes
 * public/ai-output/<workspace>/app-state.json, which the DSH plugin reads, so the plugin
 * builds on the graph as the user has it (edits, dismissed proposals and all).
 */
function appStateEndpoint(): Plugin {
  return {
    name: 'flowchart-app-state',
    configureServer(server) {
      // Serve the shared files straight from disk: they are left out of the
      // file watcher, so Vite's own public-file list wouldn't see new ones.
      server.middlewares.use('/ai-output', (req, res, next) => {
        const name = decodeURIComponent((req.url ?? '/').split('?')[0]!.slice(1));
        // A top-level file, or one inside a workspace folder; nothing else.
        if (req.method !== 'GET' || !/^([a-z0-9][a-z0-9-]{0,80}\/)?[\w-]+\.json$/.test(name)) return next();
        readFile(resolve(AI_OUTPUT_DIR, name), 'utf8').then(
          (body) => {
            res.setHeader('content-type', 'application/json; charset=utf-8');
            res.setHeader('cache-control', 'no-store');
            res.end(body);
          },
          () => {
            res.statusCode = 404;
            res.end();
          },
        );
      });

      server.middlewares.use('/__flowchart/app-state', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.end();
          return;
        }
        const workspace = new URL(req.url ?? '/', 'http://localhost').searchParams.get('workspace') ?? '';
        if (!WORKSPACE_KEY.test(workspace)) {
          res.statusCode = 400;
          res.end('missing or bad workspace');
          return;
        }
        const dir = resolve(AI_OUTPUT_DIR, workspace);
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
          size += chunk.length;
          if (size <= MAX_BODY) chunks.push(chunk);
        });
        req.on('end', () => {
          void (async () => {
            if (size > MAX_BODY) {
              res.statusCode = 413;
              res.end('too large');
              return;
            }
            const body = Buffer.concat(chunks).toString('utf8');
            try {
              JSON.parse(body);
            } catch {
              res.statusCode = 400;
              res.end('not JSON');
              return;
            }
            const file = resolve(dir, 'app-state.json');
            const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
            try {
              await mkdir(dir, { recursive: true });
              await writeFile(tmp, body, 'utf8');
              await rename(tmp, file);
              res.statusCode = 204;
              res.end();
            } catch (error) {
              res.statusCode = 500;
              res.end((error as Error).message);
            }
          })();
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [appStateEndpoint()],
  server: {
    // The plugin and the app rewrite these files all the time: never reload for them.
    watch: { ignored: ['**/public/ai-output/**'] },
  },
});
