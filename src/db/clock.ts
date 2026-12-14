import { pool } from "@/lib/db";
import type { ClockSettings, ClockStore } from "@/lib/clock";

type ClockRow = {
  virtual_anchor: Date;
  real_anchor: Date;
  speed: number;
};

export const dbClockStore: ClockStore = {
  async load(): Promise<ClockSettings | null> {
    const { rows } = await pool.query<ClockRow>(
      "select virtual_anchor, real_anchor, speed from app_clock where id",
    );
    const row = rows[0];
    if (!row) return null;
    return {
      virtualAnchor: row.virtual_anchor,
      realAnchor: row.real_anchor,
      speed: row.speed,
    };
  },

  async save(settings: ClockSettings): Promise<void> {
    await pool.query(
      `insert into app_clock (id, virtual_anchor, real_anchor, speed)
       values (true, $1, $2, $3)
       on conflict (id) do update set
         virtual_anchor = excluded.virtual_anchor,
         real_anchor = excluded.real_anchor,
         speed = excluded.speed,
         updated_at = now()`,
      [settings.virtualAnchor, settings.realAnchor, settings.speed],
    );
  },

  async clear(): Promise<void> {
    await pool.query("delete from app_clock");
  },
};
