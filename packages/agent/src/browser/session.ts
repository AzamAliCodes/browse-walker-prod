import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright";
import { installNetworkGuard, type BlockedRequest } from "./guard.js";
import { buildSnapshot, type BuiltSnapshot } from "./snapshot.js";
import type { RefInfo, SiteConfig } from "./types.js";

export class StaleRefError extends Error {
  constructor(ref: string, why: string) {
    super(`Stale or unknown ref ${ref}: ${why}. Take a fresh snapshot before acting.`);
    this.name = "StaleRefError";
  }
}

export class BrowserSession {
  private constructor(
    private readonly browser: Browser,
    readonly sites: readonly SiteConfig[],
  ) {}

  static async launch(sites: readonly SiteConfig[], opts: { headless?: boolean } = {}): Promise<BrowserSession> {
    return new BrowserSession(await chromium.launch({ headless: opts.headless ?? true }), sites);
  }

  /** Browser contexts still open. Zero after every attempt has finished or been killed. */
  openContexts(): number {
    return this.browser.contexts().length;
  }

  /** A fresh, isolated browser context for one flow attempt, with the network guard installed. */
  async newFlow(onBlocked?: (r: BlockedRequest) => void): Promise<FlowContext> {
    const context = await this.browser.newContext();
    await installNetworkGuard(context, this.sites.map((s) => s.origin), onBlocked);
    return new FlowContext(context, this.sites);
  }

  async close(): Promise<void> {
    await this.browser.close();
  }
}

interface CurrentSnapshot {
  refs: Map<string, RefInfo>;
  url: string;
  page: Page;
}

export class FlowContext {
  private pages = new Map<string, Page>();
  private currentSite: string | undefined;
  private current: CurrentSnapshot | undefined;

  constructor(
    readonly context: BrowserContext,
    private readonly sites: readonly SiteConfig[],
  ) {}

  get site(): string | undefined {
    return this.currentSite;
  }

  get page(): Page {
    const p = this.currentSite ? this.pages.get(this.currentSite) : undefined;
    if (!p) throw new Error("No active site. Call switchSite first.");
    return p;
  }

  /** Opens the named site in its own tab on first use, then brings that tab to the front. */
  async switchSite(name: string): Promise<Page> {
    const site = this.sites.find((s) => s.name === name);
    if (!site) throw new Error(`Unknown site "${name}". Known sites: ${this.sites.map((s) => s.name).join(", ")}`);
    let page = this.pages.get(name);
    if (!page) {
      page = await this.context.newPage();
      this.pages.set(name, page);
      await page.goto(site.origin);
    } else await page.bringToFront();
    this.currentSite = name;
    this.invalidate();
    return page;
  }

  /** Every action must call this: refs from before it are no longer trusted. */
  invalidate(): void {
    this.current = undefined;
  }

  async snapshot(opts: { maxTokens?: number } = {}): Promise<BuiltSnapshot> {
    const page = this.page;
    const yaml = await page.locator("body").ariaSnapshot();
    const built = buildSnapshot(yaml, { url: page.url(), title: await page.title(), ...opts });
    this.current = { refs: new Map(built.refs.map((r) => [r.ref, r])), url: page.url(), page };
    return built;
  }

  refInfo(ref: string): RefInfo {
    if (!this.current) throw new StaleRefError(ref, "no snapshot is current (an action ran since the last one)");
    const info = this.current.refs.get(ref);
    if (!info) throw new StaleRefError(ref, "it is not in the current snapshot");
    return info;
  }

  /** Resolves a ref to a locator. Fails loudly if the snapshot is stale or the element is gone. */
  async resolve(ref: string): Promise<Locator> {
    const info = this.refInfo(ref);
    const cur = this.current!;
    if (cur.page.url() !== cur.url) throw new StaleRefError(ref, "the page URL changed since the snapshot");
    const loc = cur.page.getByRole(info.role as Parameters<Page["getByRole"]>[0], info.name ? { name: info.name, exact: true } : {});
    if ((await loc.count()) <= info.nth) throw new StaleRefError(ref, `${info.role} "${info.name}" is no longer on the page`);
    return loc.nth(info.nth);
  }

  private closing: Promise<void> | undefined;

  /** Idempotent: a second call (kill handler plus normal cleanup) waits for the same close to finish. */
  close(): Promise<void> {
    this.invalidate();
    this.closing ??= this.context.close();
    return this.closing;
  }
}
