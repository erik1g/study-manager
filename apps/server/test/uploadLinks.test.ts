import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildApp } from "../src/http/app.ts";
import { uploadLinksOf } from "../src/domain/uploadLinks.ts";
import { mcpServer } from "../src/mcp/server.ts";
import { world } from "./support.ts";

let w: Awaited<ReturnType<typeof world>>;
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => {
  w = await world();
  app = await buildApp(w.services);
});
afterAll(async () => {
  await app.close();
  await w.close();
});

async function subject() {
  const alex = await w.user("Alex");
  const tom = await w.user("Tom");
  const course = await w.services.courses.create(alex, { title: "Regelungstechnik", semester: "WiSe26-27" });
  await w.services.courses.acceptInvite(tom, (await w.services.courses.createInvite(alex, course.id, "viewer")).token);
  return { alex, tom, course };
}

async function connect(userId: string) {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await mcpServer(w.services, w.identity(userId)).connect(serverSide);
  const client = new Client({ name: "test", version: "1" });
  await client.connect(clientSide);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    if (result.isError) throw new Error(result.content[0]!.text);
    return JSON.parse(result.content[0]!.text);
  };
}

/** What curl -F "file=@…" sends. */
function send(url: string, files: { name: string; content: string }[]) {
  const boundary = "----studytest";
  const parts = files.map(
    (f) => `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${f.name}"\r\nContent-Type: application/pdf\r\n\r\n${f.content}\r\n`,
  );
  return app.inject({
    method: "POST",
    url: new URL(url).pathname,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: `${parts.join("")}--${boundary}--\r\n`,
  });
}

describe("uploads by the user's Claude", () => {
  it("land in the course and folder the link was made for, once", async () => {
    const { alex, course } = await subject();
    const call = await connect(alex);
    const link = await call("prepare_upload", { course_id: course.id, folder: "altklausuren", file_name: "Klausur WS25.pdf" });
    expect(link).toMatchObject({ name: "Klausur WS25.pdf", folder: "altklausuren" });
    expect(link.upload_url).toMatch(/^https:\/\/study\.test\/api\/files\/upload\/[\w-]{43}$/);

    // The name and place come from the link, not from what is sent.
    const sent = await send(link.upload_url, [{ name: "../../scan_0001.pdf", content: "%PDF-1.4 Klausur" }]);
    expect(sent.statusCode).toBe(200);
    expect(sent.json()).toMatchObject({ name: "Klausur WS25.pdf", folder: "altklausuren", courseId: course.id });
    const [file] = await w.services.files.list(alex, course.id);
    expect(file).toMatchObject({ name: "Klausur WS25.pdf", folder: "altklausuren", uploadedBy: "Alex" });
    expect(await readFile(join(w.filesDir, "courses", course.id, "altklausuren", "Klausur WS25.pdf"), "utf8")).toBe("%PDF-1.4 Klausur");

    // Recorded as Claude's, in Alex's name.
    const [latest] = await w.services.activity.ofCourse(alex, course.id);
    expect(latest).toMatchObject({ action: "file.uploaded", via: "claude" });

    // A second try with the same link is refused, and nothing is left behind.
    expect((await send(link.upload_url, [{ name: "x.pdf", content: "x" }])).statusCode).toBe(404);
    // Two files on one link: refused.
    const two = await call("prepare_upload", { course_id: course.id, folder: "skripte", file_name: "a.pdf" });
    expect((await send(two.upload_url, [{ name: "a.pdf", content: "a" }, { name: "b.pdf", content: "b" }])).json()).toMatchObject({ code: "one_file_per_link" });
    expect(await w.services.files.list(alex, course.id)).toHaveLength(1);
    expect(await readdir(join(w.filesDir, ".tmp"))).toEqual([]);

    // The same name again is numbered; nothing is overwritten.
    const again = await call("prepare_upload", { course_id: course.id, folder: "altklausuren", file_name: "Klausur WS25.pdf" });
    expect((await send(again.upload_url, [{ name: "y.pdf", content: "neu" }])).json()).toMatchObject({ name: "Klausur WS25 (2).pdf" });
  });

  it("need a folder, and editors; readers and strangers get no link", async () => {
    const { alex, tom, course } = await subject();
    const stranger = await w.user("Fremd");
    const call = await connect(alex);
    await expect(call("prepare_upload", { course_id: course.id, file_name: "a.pdf" })).rejects.toThrow();
    await expect(call("prepare_upload", { course_id: course.id, folder: "privat", file_name: "a.pdf" })).rejects.toThrow();
    await expect((await connect(tom))("prepare_upload", { course_id: course.id, folder: "skripte", file_name: "a.pdf" })).rejects.toThrow("role_too_low");
    await expect((await connect(stranger))("prepare_upload", { course_id: course.id, folder: "skripte", file_name: "a.pdf" })).rejects.toThrow();
    expect((await send("https://study.test/api/files/upload/ausgedacht", [{ name: "a.pdf", content: "a" }])).statusCode).toBe(404);
  });

  it("expire after ten minutes and are refused if the role was lost meanwhile", async () => {
    const { alex, course } = await subject();
    let now = Date.parse("2026-11-03T09:00:00Z");
    const links = uploadLinksOf(w.db, w.services.files, () => now);
    const late = await links.create(alex, course.id, "skripte", "a.pdf");
    now += 10 * 60_000;
    expect(links.isOpen(late.token)).toBe(false);
    await expect(links.use(late.token, await w.upload("a.pdf", "a"))).rejects.toThrow("upload_link_invalid");

    const lena = await w.user("Lena");
    await w.services.courses.acceptInvite(lena, (await w.services.courses.createInvite(alex, course.id)).token);
    const hers = await links.create(lena, course.id, "skripte", "b.pdf");
    await w.services.courses.removeMember(alex, course.id, lena);
    await expect(links.use(hers.token, await w.upload("b.pdf", "b"))).rejects.toThrow();
    expect(await w.services.files.list(alex, course.id)).toEqual([]);
  });
});
