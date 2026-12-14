import { checkHealth } from "@/services/health";

// Quick check that the app can reach Postgres. Visit /api/health.
export async function GET() {
  const report = await checkHealth();
  return Response.json(report, { status: report.ok ? 200 : 500 });
}
