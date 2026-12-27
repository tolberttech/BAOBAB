/** An error whose message is safe and useful to show to the person using the IDE. */
export class UserError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(message: string, status = 400, code = 'bad_request') { super(message); this.status = status; this.code = code; }
}
export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
export const codeOf = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code;
