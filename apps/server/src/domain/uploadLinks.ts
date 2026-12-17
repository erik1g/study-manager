// One-time links through which the user's Claude uploads a document: the
// bytes of a PDF cannot travel through MCP as text, so Claude asks for a link
// that is bound to one user, course, folder and file name, and sends the file
// there itself (e.g. Claude Code with curl). A link lives ten minutes and
// works once; the upload then goes the same way as one in the app.
import { createHash, randomBytes } from "node:crypto";
import { rm } from "node:fs/promises";
import { FILE_FOLDERS, type FileFolder } from "@study/shared";
import type { Db } from "../db/client.ts";
import { requireRole } from "./access.ts";
import { cleanName, type FileView, type Upload } from "./files.ts";
import { AppError, invalid } from "./errors.ts";

export const LINK_MINUTES = 10;
/** Links one user may hold at a time; enough for a folder of scripts. */
export const MAX_OPEN_LINKS = 50;

interface Ticket {
  userId: string;
  courseId: string;
  folder: FileFolder;
  name: string;
  expires: number;
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * The links live in the server's memory: they are short-lived, and a
 * restart only means asking for a new one. Study Manager runs one server.
 */
export function uploadLinksOf(db: Db, files: { upload(userId: string, courseId: string, folder: string, upload: Upload): Promise<FileView> }, clock = () => Date.now()) {
  const tickets = new Map<string, Ticket>();
  const sweep = () => {
    const now = clock();
    for (const [key, ticket] of tickets) if (ticket.expires <= now) tickets.delete(key);
  };

  return {
    /** A link for one file; the user must be allowed to upload into the course. */
    async create(userId: string, courseId: string, folder: string, name: string) {
      await requireRole(db, userId, courseId, "editor");
      if (!(FILE_FOLDERS as readonly string[]).includes(folder)) throw invalid("unknown_folder");
      sweep();
      if ([...tickets.values()].filter((t) => t.userId === userId).length >= MAX_OPEN_LINKS) throw new AppError(429, "too_many_upload_links");
      const token = randomBytes(32).toString("base64url");
      const ticket = { userId, courseId, folder: folder as FileFolder, name: cleanName(name), expires: clock() + LINK_MINUTES * 60_000 };
      tickets.set(hash(token), ticket);
      return { token, name: ticket.name, folder: ticket.folder, expiresAt: new Date(ticket.expires).toISOString() };
    },

    /**
     * Takes the file for a link, once. The name and place come from the
     * link, not from the upload; the rights are checked again.
     */
    async use(token: string, upload: Upload): Promise<FileView> {
      sweep();
      const key = hash(token);
      const ticket = tickets.get(key);
      // Used up before anything else, so the same link cannot race itself.
      tickets.delete(key);
      try {
        if (!ticket) throw new AppError(404, "upload_link_invalid");
        return await files.upload(ticket.userId, ticket.courseId, ticket.folder, { ...upload, name: ticket.name });
      } catch (error) {
        await rm(upload.tempPath, { force: true });
        throw error;
      }
    },

    /** Whether a link can still be used, before its file is received. */
    isOpen(token: string) {
      sweep();
      return tickets.has(hash(token));
    },
  };
}
