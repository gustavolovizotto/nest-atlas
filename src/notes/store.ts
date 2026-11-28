import * as fs from "node:fs";
import * as path from "node:path";
import type { AppMap } from "../model/app-map";

/**
 * Team notes: short pieces of knowledge the code does not show (a decision, a trap, a reason),
 * each anchored to something in the app's map. They live as Markdown files in `.atlas/notes/`,
 * committed with the code, and come back in the answers about the thing they are anchored to.
 *
 * Because the anchor is checked against the map, a note whose module or route was renamed or
 * removed is detected as orphaned instead of lingering as stale advice.
 */

export const NOTES_DIR = path.join(".atlas", "notes");
export const ANCHOR_KINDS = ["app", "module", "provider", "route", "entity"] as const;
export type AnchorKind = (typeof ANCHOR_KINDS)[number];

export const MAX_TITLE_CHARS = 120;
export const MAX_BODY_CHARS = 4000;

export interface Note {
  /** Path relative to the project root, forward slashes. */
  file: string;
  /** `module:UsersModule`, `route:GET /users/:id`, `provider:UsersService`, `entity:User`, `app`. */
  anchor: string;
  title: string;
  /** ISO date the note was written. */
  created: string;
  body: string;
}

export interface ResolvedAnchor {
  kind: AnchorKind;
  /** The anchor with the names as the app spells them. */
  canonical: string;
}

export type AnchorResolution =
  | { ok: true; anchor: ResolvedAnchor }
  | { ok: false; reason: string; suggestions: string[] };

/** Number of single-character edits between two strings. */
function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const substitution = (previous[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1);
      current[j] = Math.min((previous[j] ?? 0) + 1, (current[j - 1] ?? 0) + 1, substitution);
    }
    previous = current;
  }
  return previous[b.length] ?? 0;
}

/** Names the writer most likely meant: same start, contained text, or a typo away. */
const closest = (names: string[], wanted: string) => {
  const needle = wanted.toLowerCase();
  const unique = [...new Set(names)];
  const starts = unique.filter((name) => name.toLowerCase().startsWith(needle));
  const contains = unique.filter((name) => !starts.includes(name) && name.toLowerCase().includes(needle));
  const typos = unique
    .filter((name) => !starts.includes(name) && !contains.includes(name))
    .map((name) => ({ name, distance: editDistance(name.toLowerCase(), needle) }))
    .filter(({ distance }) => distance <= Math.max(2, Math.floor(needle.length / 4)))
    .sort((a, b) => a.distance - b.distance)
    .map(({ name }) => name);
  return [...starts, ...contains, ...typos].slice(0, 5);
};

/** Checks an anchor against the map and returns it with the app's own spelling. */
export function resolveAnchor(map: AppMap, raw: string): AnchorResolution {
  const text = raw.trim();
  if (text.toLowerCase() === "app") return { ok: true, anchor: { kind: "app", canonical: "app" } };

  const separator = text.indexOf(":");
  const kind = (separator === -1 ? "" : text.slice(0, separator)).trim().toLowerCase() as AnchorKind;
  const target = separator === -1 ? "" : text.slice(separator + 1).trim();
  if (!ANCHOR_KINDS.includes(kind) || kind === "app" || !target) {
    return {
      ok: false,
      reason: `"${raw}" is not an anchor. Use app, module:<Name>, provider:<Name>, route:<METHOD> <path> or entity:<Name>.`,
      suggestions: [],
    };
  }

  const fail = (what: string, names: string[]): AnchorResolution => ({
    ok: false,
    reason: `No ${what} "${target}" in this app.`,
    suggestions: closest(names, target.replace(/^[A-Z]+\s+/, "")).map((name) => `${kind}:${name}`),
  });
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

  if (kind === "module") {
    const names = map.modules.filter((mod) => mod.origin === "app").map((mod) => mod.name);
    const found = names.find((name) => same(name, target));
    return found ? { ok: true, anchor: { kind, canonical: `module:${found}` } } : fail("module", names);
  }
  if (kind === "provider") {
    const names = map.providers.filter((provider) => provider.origin === "app").map((provider) => provider.name);
    const found = names.find((name) => same(name, target));
    return found ? { ok: true, anchor: { kind, canonical: `provider:${found}` } } : fail("provider or controller", names);
  }
  if (kind === "entity") {
    const names = map.entities.map((entity) => entity.name);
    const found = names.find((name) => same(name, target));
    return found ? { ok: true, anchor: { kind, canonical: `entity:${found}` } } : fail("entity", names);
  }
  const ids = map.routes.map((route) => route.id);
  const wanted = target.replace(/\s+/g, " ");
  const found = ids.find((id) => same(id, wanted));
  return found ? { ok: true, anchor: { kind, canonical: `route:${found}` } } : fail("route", ids);
}

function parseNote(file: string, content: string): Note | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(content);
  if (!match) return null;
  const fields = new Map<string, string>();
  for (const line of (match[1] ?? "").split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator === -1) continue;
    fields.set(line.slice(0, separator).trim(), line.slice(separator + 1).trim().replace(/^"(.*)"$/, "$1"));
  }
  const anchor = fields.get("anchor");
  const title = fields.get("title");
  if (!anchor || !title) return null;
  return { file, anchor, title, created: fields.get("created") ?? "", body: (match[2] ?? "").trim() };
}

/** Every note in the project, oldest first. Files that are not notes are skipped. */
export function loadNotes(root: string): Note[] {
  const dir = path.join(root, NOTES_DIR);
  let names: string[];
  try {
    names = fs.readdirSync(dir).filter((name) => name.endsWith(".md"));
  } catch {
    return [];
  }
  const notes: Note[] = [];
  for (const name of names.sort()) {
    try {
      const file = path.join(NOTES_DIR, name).split(path.sep).join("/");
      const note = parseNote(file, fs.readFileSync(path.join(dir, name), "utf8"));
      if (note) notes.push(note);
    } catch {
      // unreadable file: not a note
    }
  }
  return notes.sort((a, b) => a.created.localeCompare(b.created) || a.file.localeCompare(b.file));
}

const slug = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 60)
    .replace(/^-|-$/g, "");

export interface NewNote {
  anchor: ResolvedAnchor;
  title: string;
  body: string;
  now?: Date;
}

/** Writes a note file and returns the note. The only place nest-atlas writes outside its cache and its own config. */
export function writeNote(root: string, input: NewNote): Note {
  const dir = path.join(root, NOTES_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const title = input.title.replace(/\s+/g, " ").trim();
  const base = slug(`${input.anchor.canonical.replace(/^[a-z]+:/, "")} ${title}`) || "note";
  let name = `${base}.md`;
  for (let attempt = 2; fs.existsSync(path.join(dir, name)); attempt += 1) name = `${base}-${attempt}.md`;

  const created = (input.now ?? new Date()).toISOString().slice(0, 10);
  const body = input.body.trim();
  fs.writeFileSync(
    path.join(dir, name),
    `---\nanchor: ${input.anchor.canonical}\ntitle: ${title}\ncreated: ${created}\n---\n\n${body}\n`,
  );
  return {
    file: path.join(NOTES_DIR, name).split(path.sep).join("/"),
    anchor: input.anchor.canonical,
    title,
    created,
    body,
  };
}

export interface CheckedNote {
  note: Note;
  /** Null when the anchor still exists in the app. */
  orphan: { reason: string; suggestions: string[] } | null;
}

/** Pairs every note with whether its anchor still exists. */
export function checkNotes(map: AppMap, notes: Note[]): CheckedNote[] {
  return notes.map((note) => {
    const resolution = resolveAnchor(map, note.anchor);
    return {
      note,
      orphan: resolution.ok ? null : { reason: resolution.reason, suggestions: resolution.suggestions },
    };
  });
}

/** Notes anchored to any of the given anchors, compared without regard to case. */
export function notesFor(notes: Note[], anchors: string[]): Note[] {
  const wanted = new Set(anchors.map((anchor) => anchor.toLowerCase()));
  return notes.filter((note) => wanted.has(note.anchor.toLowerCase()));
}
