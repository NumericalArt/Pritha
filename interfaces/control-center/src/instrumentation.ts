export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.PRITHA_INSTANCE_ID &&
      process.env.PRITHA_SCHEDULE_HOST === `${process.env.PRITHA_INSTANCE_ID}:${process.ppid}`) {
    const { wakeScheduler } = await import("./lib/proactivity/host");
    wakeScheduler();
  }
}
