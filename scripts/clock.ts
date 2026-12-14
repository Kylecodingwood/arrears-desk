// Move the application clock while the app runs (no restart needed).
//
//   npm run clock -- show
//   npm run clock -- set 2026-03-02T09:00            Irish local time, keeps the current speed
//   npm run clock -- set 2026-03-02T09:00 --freeze   ...and stops there
//   npm run clock -- set 2026-03-02T09:00Z           an exact UTC instant
//   npm run clock -- advance 1d                      also 3h, 30m, 90s, -1d
//   npm run clock -- speed 288                       a day lasts 5 minutes (0 = frozen, 1 = real)
//   npm run clock -- reset                           back to real time
//
// The running app sees a change within about a second (see src/lib/clock.ts).

try {
  process.loadEnvFile(".env.local");
} catch {
  // No .env.local: rely on the environment.
}

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };

function parseDuration(text: string): number {
  const match = /^(-?\d+)([smhd])$/.exec(text);
  if (!match) throw new Error(`Bad duration "${text}". Use e.g. 90s, 30m, 3h, 1d or -1d.`);
  return Number.parseInt(match[1], 10) * UNITS[match[2]];
}

async function main() {
  const clock = await import("@/lib/clock");
  const { pool } = await import("@/lib/db");

  /** "2026-03-02T09:00" is Irish wall-clock time; with Z or an offset it is exact. */
  function parseInstant(text: string): Date {
    const hasZone = /(Z|[+-]\d\d:?\d\d)$/i.test(text);
    if (hasZone) return checkDate(new Date(text), text);
    const asUtc = checkDate(new Date(`${text}Z`), text).getTime();
    const firstGuess = asUtc - clock.irishOffsetMs(new Date(asUtc));
    return new Date(asUtc - clock.irishOffsetMs(new Date(firstGuess)));
  }

  function checkDate(date: Date, text: string): Date {
    if (Number.isNaN(date.getTime())) throw new Error(`Bad date "${text}". Use e.g. 2026-03-02T09:00.`);
    return date;
  }

  const [command = "show", arg, ...flags] = process.argv.slice(2);
  try {
    switch (command) {
      case "show":
        break;
      case "set": {
        if (!arg) throw new Error("Usage: npm run clock -- set 2026-03-02T09:00 [--freeze]");
        await clock.setNow(parseInstant(arg), flags.includes("--freeze") ? { speed: 0 } : {});
        break;
      }
      case "advance":
        await clock.advanceBy(parseDuration(arg ?? ""));
        break;
      case "speed": {
        const speed = Number.parseFloat(arg ?? "");
        await clock.setSpeed(speed);
        break;
      }
      case "reset":
        await clock.resetClock();
        break;
      default:
        throw new Error(`Unknown command "${command}". Use show, set, advance, speed or reset.`);
    }

    const settings = await clock.getClockSettings();
    const at = await clock.now();
    const p = clock.irishParts(at);
    const weekday = ["", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"][p.weekday];
    const time = `${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")}`;
    console.log(`app time   ${at.toISOString()}  (Irish: ${weekday} ${clock.irishDate(at)} ${time})`);
    console.log(
      settings
        ? `mode       virtual, speed ${settings.speed}${settings.speed === 0 ? " (frozen)" : ""}`
        : "mode       real time",
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  console.error(`clock: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
