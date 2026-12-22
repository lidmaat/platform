// Called once by Next.js when the server starts, before it handles requests (design doc 02 §2.1).
// The startup code needs Node.js; imported here so no other runtime ever loads it.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { start } = await import("./server/startup");
  await start();
}
