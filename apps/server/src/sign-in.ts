import crypto from 'node:crypto';

export const proofOf = (token: string, nonce: string) => crypto.createHmac('sha256', token).update(`hello ${nonce}`).digest('base64url');

/** Codes that sign one browser in, once, within two minutes. */
export class Codes {
  private readonly codes = new Map<string, number>();
  make(): string {
    const now = Date.now();
    for (const [code, until] of this.codes) if (until < now) this.codes.delete(code);
    const code = crypto.randomBytes(24).toString('base64url');
    this.codes.set(code, now + 120_000);
    return code;
  }
  use(code: string): boolean {
    const until = this.codes.get(code);
    this.codes.delete(code);
    return until !== undefined && until >= Date.now();
  }
}
