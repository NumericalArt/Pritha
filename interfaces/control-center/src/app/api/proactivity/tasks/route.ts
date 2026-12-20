import { z } from "zod";
import { agentIdSchema, draftSchema } from "@/lib/proactivity/schedule";
import { listScheduledTasks, runScheduledTaskOnce, saveScheduledTask, ScheduledTaskError } from "@/lib/proactivity/store";
import { changeSchedule } from "@/lib/proactivity/scheduler-state";
import { wakeScheduler } from "@/lib/proactivity/host";

export const dynamic = "force-dynamic";
const save = z.strictObject({ id: z.uuid(), revision: z.number().int().nonnegative(), draft: draftSchema });
const run = z.strictObject({ taskId: z.uuid(), revision: z.number().int().positive(), runId: z.uuid() });
const toggle = { enabled: z.boolean(), version: z.number().int().nonnegative() };
const change = z.discriminatedUnion("scope", [
  z.strictObject({ scope: z.literal("instance"), ...toggle }),
  z.strictObject({ scope: z.literal("task"), taskId: z.uuid(), revision: z.number().int().positive(), ...toggle }),
]);
const query = z.strictObject({
  agent: agentIdSchema.nullable(), task: z.uuid().nullable(), before: z.coerce.number().int().positive().nullable(),
});

async function readInput(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new ScheduledTaskError(415, "Send the task as JSON.");
  }
  const limit = 16_384;
  const tooLarge = () => new ScheduledTaskError(413, "This task request is too large.");
  if (Number(request.headers.get("content-length")) > limit) throw tooLarge();
  const reader = request.body?.getReader();
  if (!reader) throw new ScheduledTaskError(400, "The task request is empty.");
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) { await reader.cancel(); throw tooLarge(); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown; }
  catch { throw new ScheduledTaskError(400, "The task request contains invalid JSON."); }
}

function failure(cause: unknown) {
  if (cause instanceof z.ZodError) return Response.json({ error: "Review the task fields and try again." }, { status: 400 });
  const error = cause instanceof ScheduledTaskError ? cause : new ScheduledTaskError(503, "Scheduled tasks are temporarily unavailable.");
  return Response.json({ error: error.message }, { status: error.status });
}

export function GET(request: Request) {
  try {
    const params = new URL(request.url).searchParams;
    const { agent, task, before } = query.parse({ agent: params.get("agent"), task: params.get("task"), before: params.get("before") });
    return Response.json(listScheduledTasks(agent, task, before));
  } catch (error) { return failure(error); }
}

export async function PUT(request: Request) {
  try {
    const { id, revision, draft } = save.parse(await readInput(request));
    const task = saveScheduledTask(id, revision, draft);
    wakeScheduler();
    return Response.json(task);
  } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
  try {
    const input = run.parse(await readInput(request));
    return Response.json(await runScheduledTaskOnce(input));
  } catch (error) { return failure(error); }
}

export async function PATCH(request: Request) {
  try {
    const result = changeSchedule(change.parse(await readInput(request)));
    wakeScheduler();
    return Response.json(result);
  } catch (error) { return failure(error); }
}
