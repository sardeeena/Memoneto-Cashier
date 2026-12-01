import { openDatabase, runMigrations } from '@momento/database';
import { recoverOwnerCredentials } from './service';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx >= 0 && process.argv[idx + 1]) {
    return process.argv[idx + 1];
  }
  return undefined;
}

function main() {
  const expectedKey = process.env.MOMENTO_RECOVERY_KEY;
  const providedKey = getArg('--recovery-key');
  if (expectedKey && providedKey !== expectedKey) {
    console.error('Recovery rejected: --recovery-key does not match MOMENTO_RECOVERY_KEY.');
    process.exit(1);
  }

  const username = getArg('--username');
  const newPassword = getArg('--password');
  const newPin = getArg('--pin');
  const dbPath = getArg('--db');

  if (!username || !newPassword) {
    console.error(
      'Usage: npm run recover-owner -- --username <owner_username> --password <new_password> [--pin <4-6_digit_pin>] [--recovery-key <MOMENTO_RECOVERY_KEY>]'
    );
    process.exit(1);
  }

  const db = openDatabase(dbPath);
  runMigrations(db);
  const res = recoverOwnerCredentials(db, {
    username,
    newPassword,
    newPin,
    operatorLabel: process.env.USER || process.env.USERNAME || 'local-admin',
  });
  console.log(
    `Owner account "${res.username}" (${res.employeeId}) recovered cleanly. Active sessions revoked: ${res.sessionsRevoked}.`
  );
}

main();
