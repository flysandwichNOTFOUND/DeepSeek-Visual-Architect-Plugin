// One flowchart per DSH workspace: every session belongs to the workspace
// (project folder) it was started in, and each workspace gets its own folder
// of files, so a flowchart only ever takes content from its own workspace.

import { createHash } from 'node:crypto'

/** Folder name for sessions that carry no working directory. */
export const NO_WORKSPACE = 'no-workspace'

/** The same folder always gives the same spelling (case and slashes on Windows). */
export function canonicalPath(path) {
  const norm = String(path).replace(/\\/g, '/').replace(/(.)\/+$/, '$1')
  return process.platform === 'win32' ? norm.toLowerCase() : norm
}

/**
 * A stable, readable folder name for a workspace path: its last segment plus
 * a short hash of the whole path, e.g. "default-workspace-1a2b3c4d".
 */
export function workspaceKey(path) {
  if (!path) return NO_WORKSPACE
  const canon = canonicalPath(path)
  const last = canon.split('/').filter(Boolean).pop() ?? ''
  const name = last.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase().slice(0, 40) || 'workspace'
  const hash = createHash('sha1').update(canon).digest('hex').slice(0, 8)
  return `${name}-${hash}`
}

/** Display name for a workspace path when DSH's registry has none. */
export function folderName(path) {
  if (!path) return 'No workspace'
  return String(path).replace(/\\/g, '/').split('/').filter(Boolean).pop() || String(path)
}
