// Memory Together — the two model-facing memory tools.
//
// `memory_recall` is strictly read-only. `memory_write` is the single entry
// point for every change to long-term memory. Both tools delegate validation
// and execution to the MemoryStore; results (including business errors) come
// back as JSON text so the model can read and correct them.

import { defineTool } from '@deepseek-ai/dsh-tools'

/** The only two memory tools. Frozen so callers cannot mutate the list. */
export const MEMORY_TOOL_NAMES = Object.freeze(['memory_recall', 'memory_write'])

/**
 * Read-only tool description, aligned with implementation plan 6.3 and the
 * runtime guidance: parameter examples are kept and the search decision rules
 * live in the required runtime context.
 */
export const RECALL_DESCRIPTION = 'Read long-term memory without changing it. With no arguments, view the current index; `path:"interests.md"` reads a file; `query:"piano"` searches active memory; pass the `nextCursor` from the previous result as `cursor` to continue paging. Call whenever useful; no user permission is needed, and it never modifies memory. See the search decision rules in your runtime memory context for when to search, when to read a topic file directly, and what to do when a search returns no results.'

/**
 * Write tool description, aligned with implementation plan 6.3 and the
 * runtime guidance: every modification goes through this one tool, no
 * evidence/source/confirmation step exists, batches are atomic and the index
 * is rebuilt automatically.
 */
export const WRITE_DESCRIPTION = 'Create, rewrite, extend, move, or delete long-term memory. You can edit the body, title, and `description` of the nine topic root files; create, append to, locally rewrite, move, merge, or delete child files; or change only a title or description. No evidence, source citation, or user confirmation is required. Multiple changes are committed atomically, and the index rebuilds automatically. Use it autonomously whenever a new long-term detail is worth keeping or existing memory needs revision; every change to long-term memory goes through this tool.'

// Fresh parameter objects for every tool definition: no schema object is
// shared between two createMemoryTools() calls or between two Agents.
function recallParameters() {
  return {
    path: {
      type: 'string',
      description: 'Relative path of an active memory file to read, e.g. "interests.md" (a topic root) or "relations/family.md" (a child file). Cannot be combined with query.',
    },
    query: {
      type: 'string',
      description: 'Search active memory by local lexical matching. Prefer 1-3 short, specific terms taken from the user\'s own words. Cannot be combined with path.',
    },
    cursor: {
      type: 'string',
      description: 'Continue paging with the nextCursor returned by the previous recall result; keep the same path or query. Omit it on the first call.',
    },
  }
}

function writeParameters() {
  return {
    operations: {
      type: 'array',
      required: true,
      description: 'Ordered list of memory changes committed together as one atomic batch. Each item is an object with "action" and the fields that action uses: create {path, content}; replace {path, content, name?, description?}; append {path, text, name?, description?}; patch {path, oldText, newText, replaceAll?, name?, description?}; setMeta {path, name?, description?}; move {from, to}; delete {path}.',
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          action: {
            type: 'string',
            enum: ['create', 'replace', 'append', 'patch', 'setMeta', 'move', 'delete'],
            required: true,
            description: 'Which change to make.',
          },
          path: {
            type: 'string',
            description: 'Relative .md path inside memory/ for create, replace, append, patch, setMeta, or delete, e.g. "interests.md" (a topic root) or "interests/piano.md" (a child file).',
          },
          from: {
            type: 'string',
            description: 'move only: the existing child file or directory to move or rename, e.g. "interests/old.md". Topic root files cannot be moved.',
          },
          to: {
            type: 'string',
            description: 'move only: the new child path, e.g. "interests/new.md". It must not already exist.',
          },
          content: {
            type: 'string',
            description: 'create/replace only: the Markdown content. For a topic root file this is the body without front matter; for a child file it is the whole file content.',
          },
          text: {
            type: 'string',
            description: 'append only: text to add to the end of the file.',
          },
          oldText: {
            type: 'string',
            description: 'patch only: the exact existing text to replace.',
          },
          newText: {
            type: 'string',
            description: 'patch only: the replacement text for oldText (may be empty to remove it).',
          },
          replaceAll: {
            type: 'boolean',
            description: 'patch only: set true to replace every occurrence of oldText instead of requiring a single unique match.',
          },
          name: {
            type: 'string',
            description: 'New title for a topic root file (replace, append, patch, or setMeta). Omit to keep the current title.',
          },
          description: {
            type: 'string',
            description: 'New index description for a topic root file (replace, append, patch, or setMeta). Omit to keep the current description; keep it in sync when the body changes.',
          },
        },
      },
    },
  }
}

// The tool host hands us whatever the model produced. Only plain objects are
// meaningful arguments; everything else becomes an empty argument object so
// the store can answer with its own structured validation error.
function argsObject(args) {
  return args !== null && typeof args === 'object' && !Array.isArray(args) ? args : {}
}

// Unexpected exceptions never escape a tool call as a rejected promise: they
// become a short JSON error without a stack trace.
function errorText(error) {
  const message = error && typeof error.message === 'string' && error.message ? error.message : 'Memory operation failed.'
  return JSON.stringify({ ok: false, error: 'unavailable', message: message.slice(0, 300) })
}

function resultText(result) {
  const text = JSON.stringify(result)
  if (typeof text === 'string') return text
  return JSON.stringify({ ok: false, error: 'unavailable', message: 'The memory store returned no result.' })
}

/**
 * Build the two memory tool definitions bound to `store`.
 *
 * Every call returns fresh definitions (new tool objects, new parameter
 * schemas, new output descriptors) and closures over the given store only.
 * The store's plain-object results — success or business error — are returned
 * verbatim as JSON text wrapped in a single text content block by the host.
 *
 * @param {import('./memory-store.mjs').MemoryStore} store
 */
export function createMemoryTools(store) {
  if (!store || typeof store.recall !== 'function' || typeof store.write !== 'function') {
    throw new TypeError('memory-together: createMemoryTools requires a store with recall() and write() methods.')
  }

  const output = () => ({
    schema: { type: 'string' },
    render: (_, text) => [{ type: 'text', text: typeof text === 'string' ? text : String(text) }],
  })

  return [
    defineTool({
      name: MEMORY_TOOL_NAMES[0],
      description: RECALL_DESCRIPTION,
      parameters: recallParameters(),
      host: 'independent',
      output: output(),
      async execute(args) {
        try {
          return resultText(await store.recall(argsObject(args)))
        } catch (error) {
          return errorText(error)
        }
      },
    }),
    defineTool({
      name: MEMORY_TOOL_NAMES[1],
      description: WRITE_DESCRIPTION,
      parameters: writeParameters(),
      host: 'independent',
      output: output(),
      async execute(args) {
        try {
          return resultText(await store.write(argsObject(args)))
        } catch (error) {
          return errorText(error)
        }
      },
    }),
  ]
}
