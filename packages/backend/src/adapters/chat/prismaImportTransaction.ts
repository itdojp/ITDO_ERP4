import type { Prisma, PrismaClient } from '@prisma/client';

/** Internal adapter only: importer's fixed SQL strings, with all external values bound as parameters.
 * Not an HTTP/API query interface. Do not expose this adapter to client-supplied SQL.
 * Actual PostgreSQL integration and transaction/ACL change concurrency must be verified in isolated CI.
 */
export interface FixedImportTransaction {
  query: (
    sql: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; affectedRows?: number }>;
}
const adapt = (tx: Prisma.TransactionClient): FixedImportTransaction => ({
  async query(sql, params = []) {
    if (/^SELECT\s/i.test(sql)) {
      const rows = await tx.$queryRawUnsafe<Record<string, unknown>[]>(
        sql,
        ...params,
      );
      return { rows };
    }
    if (/^(INSERT INTO|UPDATE)\s/i.test(sql)) {
      const affectedRows = await tx.$executeRawUnsafe(sql, ...params);
      return { rows: [], affectedRows };
    }
    throw new Error('UNSUPPORTED_IMPORT_QUERY');
  },
});
export function createPrismaImportDatabase(prisma: PrismaClient) {
  return {
    transaction: async <T>(
      fn: (tx: FixedImportTransaction) => Promise<T>,
    ): Promise<T> =>
      prisma.$transaction(async (tx) => fn(adapt(tx)), {
        isolationLevel: 'Serializable',
        maxWait: 5000,
        timeout: 30000,
      }),
  };
}
