import sql from 'mssql';

export interface ParsedSqlConfig {
  config: sql.config;
  hasRoundColumn: boolean;
  hasIsPublishedColumn: boolean;
}

function parseBool(val: string | undefined, defaultVal: boolean): boolean {
  if (!val) return defaultVal;
  const normalized = val.trim().toLowerCase();
  if (normalized === 'true' || normalized === 'yes' || normalized === '1') return true;
  if (normalized === 'false' || normalized === 'no' || normalized === '0') return false;
  return defaultVal;
}

function parseAdoNetConnectionString(connStr: string): sql.config | null {
  const parts: Record<string, string> = {};
  const segments = connStr.split(';');
  for (const seg of segments) {
    const eqIdx = seg.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = seg.slice(0, eqIdx).trim().toLowerCase();
    let value = seg.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parts[key] = value;
  }

  const dataSource = parts['data source'] || parts['server'] || parts['addr'] || parts['address'];
  const user = parts['user id'] || parts['uid'] || parts['user'];
  const password = parts['password'] || parts['pwd'];
  const database = parts['initial catalog'] || parts['database'];

  if (!dataSource || !user || password === undefined) {
    return null;
  }

  let server = dataSource;
  let instanceName: string | undefined;
  let port: number | undefined;

  if (dataSource.includes('\\')) {
    const [host, inst] = dataSource.split('\\', 2);
    server = host.trim();
    instanceName = inst.trim() || undefined;
  } else if (dataSource.includes(',')) {
    const [host, portStr] = dataSource.split(',', 2);
    server = host.trim();
    const parsedPort = Number(portStr.trim());
    if (!Number.isNaN(parsedPort) && parsedPort > 0) {
      port = parsedPort;
    }
  }

  const encrypt = parseBool(parts['encrypt'], false);
  const trustServerCertificate = parseBool(parts['trustservercertificate'], true);
  const cmdTimeoutSec = Number(parts['command timeout'] ?? '30');
  const requestTimeout =
    !Number.isNaN(cmdTimeoutSec) && cmdTimeoutSec > 0 ? cmdTimeoutSec * 1000 : 30000;

  return {
    server,
    port,
    user,
    password,
    database: database || undefined,
    connectionTimeout: 15000,
    requestTimeout,
    pool: {
      max: 10,
      min: 0,
      idleTimeoutMillis: 30000,
    },
    options: {
      instanceName,
      encrypt,
      trustServerCertificate: encrypt ? trustServerCertificate : true,
      enableArithAbort: true,
    },
  };
}

export function buildSqlConfigFromEnv(): sql.config | null {
  const connStr = process.env.MSSQL_CONNECTION_STRING || process.env.DATABASE_URL || '';
  if (connStr.trim()) {
    const parsed = parseAdoNetConnectionString(connStr);
    if (parsed) return parsed;
  }

  const rawServer = process.env.DB_SERVER?.trim();
  const user = process.env.DB_USER?.trim();
  const password = process.env.DB_PASSWORD;

  if (!rawServer || !user || password === undefined || password === '') {
    return null;
  }

  let server = rawServer;
  let instanceName = process.env.DB_INSTANCE?.trim() || undefined;
  if (rawServer.includes('\\')) {
    const [host, inst] = rawServer.split('\\', 2);
    server = host.trim();
    instanceName = instanceName || inst.trim() || undefined;
  }

  return {
    server,
    user,
    password,
    database: process.env.DB_NAME?.trim() || undefined,
    connectionTimeout: 15000,
    requestTimeout: 30000,
    pool: {
      max: 10,
      min: 0,
      idleTimeoutMillis: 30000,
    },
    options: {
      instanceName,
      encrypt: parseBool(process.env.DB_ENCRYPT, false),
      trustServerCertificate: parseBool(process.env.DB_TRUST_CERT, true),
      enableArithAbort: true,
    },
  };
}

let poolPromise: Promise<sql.ConnectionPool> | null = null;
let schemaCaps: { hasRound: boolean; hasIsPublished: boolean } | null = null;

export function isSqlConfigured(): boolean {
  return buildSqlConfigFromEnv() !== null;
}

export async function getSqlPool(): Promise<sql.ConnectionPool> {
  const config = buildSqlConfigFromEnv();
  if (!config) {
    throw new Error('SQL Server connection environment variables are not configured.');
  }

  if (!poolPromise) {
    poolPromise = new sql.ConnectionPool(config)
      .connect()
      .then(async (pool) => {
        pool.on('error', (err) => {
          console.error('SQL pool error:', err);
          poolPromise = null;
        });

        if (!schemaCaps) {
          const capRes = await pool.request().query(`
            SELECT
              COL_LENGTH('dbo.StudentSubjectGrades', 'Round') AS RoundLen,
              COL_LENGTH('dbo.StudentSubjectGrades', 'IsPublished') AS PubLen
          `);
          const row = capRes.recordset[0] || {};
          schemaCaps = {
            hasRound: row.RoundLen !== null && row.RoundLen !== undefined,
            hasIsPublished: row.PubLen !== null && row.PubLen !== undefined,
          };
        }

        return pool;
      })
      .catch((err) => {
        poolPromise = null;
        throw err;
      });
  }

  return poolPromise;
}

export async function getGradeSchemaCaps(): Promise<{
  hasRound: boolean;
  hasIsPublished: boolean;
}> {
  if (!schemaCaps) {
    await getSqlPool();
  }
  return schemaCaps ?? { hasRound: false, hasIsPublished: false };
}

export { sql };
