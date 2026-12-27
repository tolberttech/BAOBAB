import type { GithubRepo } from '@baobab/protocol';
import { UserError } from './errors.ts';
import type { Secrets } from './secrets.ts';

const SECRET = 'github-token';

export class Github {
  private readonly secrets: Secrets;
  private readonly api: string;
  constructor(secrets: Secrets, api: string) { this.secrets = secrets; this.api = api; }

  get connected() { return this.secrets.has(SECRET); }
  disconnect() { this.secrets.delete(SECRET); }

  /** Checks a token with GitHub before it is saved. */
  async connect(token: string): Promise<{ login: string }> {
    const user = await this.request<{ login: string }>('/user', token.trim());
    this.secrets.set(SECRET, token.trim());
    return { login: user.login };
  }

  async repos(): Promise<GithubRepo[]> {
    const token = this.secrets.get(SECRET);
    if (!token) throw new UserError('Add a GitHub token in Settings to see your repositories.', 409, 'github_not_connected');
    const repos = await this.request<{ full_name: string; clone_url: string; private: boolean; description: string | null }[]>('/user/repos?per_page=100&sort=pushed', token);
    return repos.map((r) => ({ fullName: r.full_name, url: r.clone_url, private: r.private, description: r.description ?? '' }));
  }

  /**
   * Gives git the token for github.com only, through the environment: it never appears in a command line, in
   * .git/config or in a remote address.
   */
  gitEnv = (): Record<string, string> => {
    const token = this.secrets.get(SECRET);
    if (!token) return {};
    return {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`,
    };
  };

  private async request<T>(path: string, token: string): Promise<T> {
    let response: Response;
    try {
      response = await fetch(this.api + path, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'baobab-studio' }, signal: AbortSignal.timeout(20_000) });
    } catch { throw new UserError('GitHub could not be reached. Check your connection.', 502, 'offline'); }
    if (response.status === 401) throw new UserError('GitHub did not accept that token.', 401, 'github_token');
    if (!response.ok) throw new UserError(`GitHub answered with an error (${response.status}).`, 502, 'github_error');
    return (await response.json()) as T;
  }
}
