/**
 * Applies every migration not yet recorded in `connectionString`'s schema_migrations.
 * `log` receives one line per applied file. Returns how many ran and how many exist.
 */
export declare function migrate(connectionString: string, log?: (line: string) => void): Promise<{ ran: number; total: number }>;
