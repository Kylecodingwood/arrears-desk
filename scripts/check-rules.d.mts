export type Violation = {
  file: string;
  line: number;
  column: number;
  rule: string;
  message: string;
};

export declare const MESSAGES: Record<string, string>;

export declare function resolveModule(file: string, spec: string): string;

/** `file` is repo-relative with forward slashes, e.g. "src/app/page.tsx". */
export declare function checkSource(file: string, code: string): Violation[];

/** Rule i: `default now()` in a migration is only allowed on `*_real_at` columns. */
export declare function checkMigration(file: string, sql: string): Violation[];
