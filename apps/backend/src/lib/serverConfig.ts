const DEFAULT_PORT = 3001;
// Loopback only: the app has no authentication
const DEFAULT_HOST = "127.0.0.1";

export interface ServerConfig {
  port: number;
  host: string;
}

function readPort(value: string | undefined): number {
  if (!value?.trim()) return DEFAULT_PORT;

  // Digits only: Number() alone also accepts "1e3" or "0x10"
  const port = /^\d+$/.test(value.trim()) ? Number(value) : NaN;
  if (port >= 1 && port <= 65535) return port;

  throw new Error(`Invalid PORT "${value}": expected an integer between 1 and 65535`);
}

export function readServerConfig(env: NodeJS.ProcessEnv): ServerConfig {
  return { port: readPort(env["PORT"]), host: env["HOST"]?.trim() || DEFAULT_HOST };
}
