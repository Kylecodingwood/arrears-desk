import { skippedRowsCsv } from "@/services/import";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ batchId: string }> }) {
  const raw = (await ctx.params).batchId;
  if (!/^\d+$/.test(raw)) return new Response("Not found", { status: 404 });
  const result = await skippedRowsCsv({ batchId: Number.parseInt(raw, 10) });
  if (!result.ok) {
    const status = result.code === "batch_not_found" || result.code === "no_skipped_rows" ? 404 : 500;
    return new Response(result.message, { status });
  }
  const name = result.value.fileName.replace(/[^A-Za-z0-9._-]/g, "_");
  return new Response(result.value.csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
    },
  });
}
