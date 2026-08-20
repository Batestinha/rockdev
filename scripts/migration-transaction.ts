const legacyFileTransactionVersions = new Set<string>();

const transactionStatementPatterns = [
  /^\s*(?:BEGIN|COMMIT|ROLLBACK)(?:\s+(?:WORK|TRANSACTION))?\s*;\s*$/imu,
  /^\s*(?:START|SET)\s+TRANSACTION\b[^;]*;\s*$/imu,
  /^\s*(?:SAVEPOINT|RELEASE(?:\s+SAVEPOINT)?)\s+[^;]+;\s*$/imu,
  /^\s*(?:PREPARE\s+TRANSACTION|(?:COMMIT|ROLLBACK)\s+PREPARED)\s+[^;]+;\s*$/imu,
];
const legacyWrapperPattern = /^\s*BEGIN\s*;([\s\S]*?)\s*COMMIT\s*;\s*$/iu;

function containsTransactionControl(sql: string): boolean {
  return transactionStatementPatterns.some((pattern) => pattern.test(sql));
}

/**
 * Returns SQL that is safe to execute inside the migration runner's transaction.
 *
 * Fresh Rockdev migrations leave transaction ownership to scripts/migrate.ts.
 */
export function sqlForRunnerTransaction(version: string, sql: string): string {
  if (legacyFileTransactionVersions.has(version)) {
    const match = legacyWrapperPattern.exec(sql);
    if (match?.[1] === undefined) {
      throw new Error(`legacy migration ${version} no longer has its exact transaction wrapper`);
    }
    const body = match[1].trim();
    if (body.length === 0 || containsTransactionControl(body)) {
      throw new Error(`legacy migration ${version} contains nested transaction control`);
    }
    return body;
  }

  if (containsTransactionControl(sql)) {
    throw new Error(
      `migration ${version} contains transaction control; scripts/migrate.ts owns the transaction`,
    );
  }
  return sql;
}
