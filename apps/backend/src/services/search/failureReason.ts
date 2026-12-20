// A failure reason ends up in the UI, so it never carries a local path, an exception
// name or a raw message. The original goes to the server log.

// An error whose message is already a short reason fit for the UI
export class SafeError extends Error {}

export const UNKNOWN_REASON = "Falló la búsqueda en el sitio";
export const ADAPTER_REASON = "El lector del sitio no pudo leer la página";

// `SafeError` passes as is; anything else (e.g. a Prisma error with a path) is logged
export function failureReason(err: unknown, context: string): string {
  if (err instanceof SafeError) return err.message;
  console.error(`${context}:`, err);
  return UNKNOWN_REASON;
}

// The adapter reports its errors as text (`"<ExceptionType>: <message>"`)
export function adapterReason(original: string, context: string): string {
  console.error(`${context}: ${original}`);
  return ADAPTER_REASON;
}
