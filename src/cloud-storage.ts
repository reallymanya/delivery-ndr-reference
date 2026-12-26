import type { Database, SqlValue } from './store-core.ts';

type Row = Record<string, unknown>;
export type CloudStorage = {
  sql: { exec(sql: string, ...args: SqlValue[]): Iterable<Row> };
  transactionSync<T>(fn: () => T): T;
  getAlarm(): Promise<number | null>;
  setAlarm(time: number): Promise<void>;
};

export function sqlDatabase(storage: CloudStorage): Database {
  return {
    prepare(sql) {
      const rows = (args: SqlValue[]) => Array.from(storage.sql.exec(sql, ...args));
      return {
        run: (...args) => { rows(args); },
        get: (...args) => rows(args)[0],
        all: (...args) => rows(args)
      };
    },
    exec: sql => { Array.from(storage.sql.exec(sql)); },
    close: () => {},
    atomic: fn => storage.transactionSync(fn)
  };
}
