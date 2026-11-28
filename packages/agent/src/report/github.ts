import { Octokit } from "@octokit/rest";

export interface IssueClient {
  /** Opens an issue, or comments on an open one with the same title so a scheduled run never piles up duplicates. */
  fileIssue(title: string, body: string, labels: string[]): Promise<{ url: string; action: "opened" | "commented" }>;
}

export const LABEL = "browsewalker";

export class GitHubReporter implements IssueClient {
  private readonly octokit: Octokit;
  private readonly owner: string;
  private readonly repo: string;

  constructor(repo: string, token: string, baseUrl?: string) {
    const [owner, name] = repo.split("/") as [string, string];
    this.owner = owner;
    this.repo = name;
    this.octokit = new Octokit({ auth: token, userAgent: "browsewalker", ...(baseUrl ? { baseUrl } : {}), request: { retries: 0 } });
  }

  async fileIssue(title: string, body: string, labels: string[]) {
    const open = await this.octokit.rest.issues.listForRepo({ owner: this.owner, repo: this.repo, state: "open", labels: LABEL, per_page: 100 });
    const same = open.data.find((i) => i.title === title && !i.pull_request);
    if (same) {
      const c = await this.octokit.rest.issues.createComment({ owner: this.owner, repo: this.repo, issue_number: same.number, body: `Seen again.\n\n${body}` });
      return { url: c.data.html_url, action: "commented" as const };
    }
    const r = await this.octokit.rest.issues.create({ owner: this.owner, repo: this.repo, title, body, labels: [LABEL, ...labels] });
    return { url: r.data.html_url, action: "opened" as const };
  }
}
