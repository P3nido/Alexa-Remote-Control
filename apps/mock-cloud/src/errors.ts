/** Error carrying an HTTP status and a machine readable code; mapped to `{error, message}` by the router. */
export class MockCloudError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message?: string) {
    super(message ?? code);
    this.name = "MockCloudError";
    this.status = status;
    this.code = code;
  }
}
