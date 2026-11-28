export interface BudgetLimits {
  steps: number;
  seconds: number;
  usd: number;
}

/** Per-flow budget: steps, wall time and model spend. Hitting any one stops the flow cleanly. */
export class Budget {
  private steps = 0;
  private spent = 0;
  private readonly started: number;

  constructor(
    readonly limits: BudgetLimits,
    private readonly now: () => number = Date.now,
  ) {
    this.started = now();
  }

  step(): void {
    this.steps++;
  }

  spend(usd: number): void {
    this.spent += usd;
  }

  get usd(): number {
    return this.spent;
  }

  get stepsUsed(): number {
    return this.steps;
  }

  get secondsUsed(): number {
    return (this.now() - this.started) / 1000;
  }

  get secondsLeft(): number {
    return Math.max(0, this.limits.seconds - this.secondsUsed);
  }

  /** Returns why the budget is exhausted, or null while there is room for another step. */
  exceeded(): string | null {
    if (this.steps >= this.limits.steps) return `step budget of ${this.limits.steps} used up`;
    if (this.secondsUsed >= this.limits.seconds) return `time budget of ${this.limits.seconds}s used up`;
    if (this.spent >= this.limits.usd && this.limits.usd > 0) return `spend budget of $${this.limits.usd} used up`;
    if (this.limits.usd === 0 && this.spent > 0) return "spend budget of $0 used up";
    return null;
  }
}
