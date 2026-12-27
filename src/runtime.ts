/**
 * What the SDK needs to know of where it runs.
 * @module
 */

/**
 * Whether the code runs in a browser page or worker. Server runtimes (Node.js, Deno, Bun) have
 * neither global.
 */
export function runsInBrowser(): boolean {
  return 'document' in globalThis || 'WorkerGlobalScope' in globalThis;
}
