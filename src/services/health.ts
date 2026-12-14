import { selectDatabaseVersion } from "@/db/health";
import { schedulerStatus } from "@/services/scheduler";

export type HealthReport =
  | {
      ok: true;
      database: string;
      /** App time of the last finished tick; null before the first one. */
      scheduler: { lastTickAt: string | null };
    }
  | { ok: false; error: string };

export async function checkHealth(): Promise<HealthReport> {
  try {
    const database = await selectDatabaseVersion();
    const s = schedulerStatus();
    return {
      ok: true,
      database,
      scheduler: { lastTickAt: s.lastTickAt?.toISOString() ?? null },
    };
  } catch (error) {
    return { ok: false, error: (error as Error).message };
  }
}
