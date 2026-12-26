import { DatabaseSync } from 'node:sqlite';
import { RescueStore } from './store-core.ts';
export type { Audit, Conversation, Message, State } from './store-core.ts';

export class Store extends RescueStore {
  constructor(path: string, secret: string) {
    const database = new DatabaseSync(path);
    database.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    super({
      prepare: sql => database.prepare(sql),
      exec: sql => database.exec(sql),
      close: () => database.close(),
      atomic<T>(fn: () => T): T {
        database.exec('BEGIN IMMEDIATE');
        try {
          const value = fn();
          database.exec('COMMIT');
          return value;
        } catch (error) {
          database.exec('ROLLBACK');
          throw error;
        }
      }
    }, secret);
  }
}
