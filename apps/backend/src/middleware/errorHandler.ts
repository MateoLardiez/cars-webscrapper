import type { NextFunction, Request, Response } from "express";

export function notFoundHandler(_req: Request, res: Response) {
  res.status(404).json({ error: "No existe la ruta" });
}

// body-parser and the router attach the HTTP status (and a type) to their errors
function readHttpError(error: unknown) {
  if (typeof error !== "object" || error === null) return {};
  const status = "status" in error && typeof error.status === "number" ? error.status : undefined;
  const type = "type" in error ? error.type : undefined;
  return { status, type };
}

export function errorHandler(error: unknown, _req: Request, res: Response, next: NextFunction) {
  // An SSE stream is already open: only Express can still close the connection
  if (res.headersSent) {
    next(error);
    return;
  }

  const { status, type } = readHttpError(error);
  if (type === "entity.parse.failed") {
    res.status(400).json({ error: "El cuerpo del pedido no es un JSON válido" });
  } else if (status !== undefined && status >= 400 && status < 500) {
    res.status(status).json({ error: "El pedido no es válido" });
  } else {
    console.error(error);
    res.status(500).json({ error: "Error interno del servidor" });
  }
}
