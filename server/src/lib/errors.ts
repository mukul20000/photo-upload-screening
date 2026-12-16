// #secure
/** An error whose status and public message are chosen by application code, never by a library. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly publicCode: string,
    readonly publicMessage: string,
    readonly headers: Record<string, string> = {},
  ) {
    super(publicCode);
    this.name = 'HttpError';
  }
}

export const notFound = () => new HttpError(404, 'NOT_FOUND', 'Resource not found');
export const badRequest = (message: string) => new HttpError(400, 'BAD_REQUEST', message);
export const serviceBusy = (retryAfterSeconds: number) =>
  new HttpError(503, 'BUSY', 'Server is busy processing photos — please retry shortly', {
    'Retry-After': String(retryAfterSeconds),
  });
// #secure
