// Runs once when the server starts. The tick only makes sense in the Node.js runtime (it uses the database).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startScheduler } = await import("@/services/scheduler");
  startScheduler();
}
