import type { Response } from 'express';

export class AppError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function sendError(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  res.status(status).json({
    error: {
      code,
      message,
      ...(details !== undefined ? { details } : {}),
    },
  });
}

export function handleRouteError(res: Response, error: unknown, fallbackMessage: string): void {
  if (error instanceof AppError) {
    sendError(res, error.status, error.code, error.message, error.details);
    return;
  }
  console.error(fallbackMessage, error);
  sendError(res, 500, 'INTERNAL_ERROR', fallbackMessage);
}
