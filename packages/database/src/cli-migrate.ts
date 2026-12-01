import { openDatabase, runMigrations } from './index';

const db = openDatabase();
const result = runMigrations(db);
console.log(JSON.stringify({ status: 'ok', ...result }, null, 2));
