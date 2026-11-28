import { z } from "zod";
import {
  ANCHOR_KINDS,
  checkNotes,
  MAX_BODY_CHARS,
  MAX_TITLE_CHARS,
  resolveAnchor,
  writeNote,
} from "../notes/store";
import { defineTool, plural } from "./shared";

const ANCHOR_HELP =
  'What the note is about: "module:UsersModule", "provider:UsersService" (controllers too), ' +
  '"route:GET /users/:id", "entity:User", or "app" for the whole application.';

export const addNote = defineTool({
  name: "add_note",
  title: "Add a team note",
  description:
    "Records something about this app that the code does not show: why a decision was made, a trap, " +
    "a constraint, how two parts must be used together. The note is anchored to a module, provider, " +
    "route or entity and comes back in every later answer about it, for every person and agent on the " +
    "team. Use it when you learn something a future reader would otherwise have to rediscover. Do not " +
    "record what the code already says, task progress, or secrets. Writes one Markdown file in " +
    ".atlas/notes/; this is the only tool that writes.",
  writes: true,
  input: {
    anchor: z.string().min(1).describe(ANCHOR_HELP),
    title: z.string().min(3).max(MAX_TITLE_CHARS).describe("The point in one line, e.g. \"Enrollment is confirmed asynchronously\"."),
    body: z
      .string()
      .min(10)
      .max(MAX_BODY_CHARS)
      .describe("The note: what is true, why, and what to do about it. A few sentences."),
  },
  run(map, { anchor, title, body }, context) {
    if (!context.root) return "Notes need a project directory; none is available here.";
    const resolution = resolveAnchor(map, anchor);
    if (!resolution.ok) {
      return (
        `Note not saved. ${resolution.reason}` +
        (resolution.suggestions.length ? ` Did you mean: ${resolution.suggestions.join(", ")}?` : "")
      );
    }
    const duplicate = context.notes.find(
      (note) =>
        note.anchor.toLowerCase() === resolution.anchor.canonical.toLowerCase() &&
        note.title.toLowerCase() === title.replace(/\s+/g, " ").trim().toLowerCase(),
    );
    if (duplicate) {
      return `Note not saved: ${duplicate.file} already has a note with this title on ${duplicate.anchor}. Edit that file to change it.`;
    }
    const note = writeNote(context.root, { anchor: resolution.anchor, title, body });
    return (
      `Saved ${note.file}, anchored to ${note.anchor}. It will appear in answers about it. ` +
      "Commit the file so the rest of the team gets it."
    );
  },
});

export const listNotes = defineTool({
  name: "list_notes",
  title: "List team notes",
  description:
    "Lists the team's notes about this app, with what each is anchored to. Marks orphaned notes, whose " +
    "module, provider, route or entity no longer exists, so they can be re-anchored or deleted. Notes " +
    "about a specific thing already come with describe_module, describe_route, find_provider and " +
    "describe_entity; use this to browse or search all of them.",
  input: {
    query: z.string().optional().describe("Only notes whose anchor, title or text contains this."),
    kind: z.enum(ANCHOR_KINDS).optional().describe("Only notes anchored to this kind of thing."),
    orphans: z.boolean().optional().describe("true: only orphaned notes."),
  },
  run(map, { query, kind, orphans }, context) {
    const fragment = query?.toLowerCase();
    const checked = checkNotes(map, context.notes).filter(
      ({ note, orphan }) =>
        (!fragment || `${note.anchor} ${note.title} ${note.body}`.toLowerCase().includes(fragment)) &&
        (!kind || note.anchor.toLowerCase() === kind || note.anchor.toLowerCase().startsWith(`${kind}:`)) &&
        (!orphans || orphan !== null),
    );
    if (checked.length === 0) {
      return context.notes.length === 0
        ? "No team notes yet. Use add_note to record what the code does not show."
        : "No notes match.";
    }
    const orphanCount = checked.filter(({ orphan }) => orphan).length;
    const lines = [
      `${plural(checked.length, "note")}${orphanCount ? `, ${orphanCount} orphaned` : ""}:`,
    ];
    for (const { note, orphan } of checked) {
      lines.push(`- ${note.anchor}: ${note.title}${note.created ? ` [${note.created}]` : ""} (${note.file})`);
      if (orphan) {
        lines.push(
          `    ORPHANED: ${orphan.reason}` +
            (orphan.suggestions.length ? ` Closest now: ${orphan.suggestions.join(", ")}.` : "") +
            " Change the `anchor:` line of the file, or delete it if it no longer applies.",
        );
      }
    }
    return lines.join("\n");
  },
});
