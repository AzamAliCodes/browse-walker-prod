export interface SiteConfig {
  name: string;
  origin: string;
  sandbox: boolean;
}

export interface RefInfo {
  ref: string;
  role: string;
  name: string;
  /** Index among elements with the same role and name in this snapshot, in document order. */
  nth: number;
  /** Link target as reported by the accessibility tree, if any. */
  href?: string;
}
