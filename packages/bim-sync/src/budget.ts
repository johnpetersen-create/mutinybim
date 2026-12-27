/** Tokens that refill with time. Nothing runs between messages. */
export class Budget {
  private left: number;
  constructor(private readonly most: number, private readonly perSecond: number, private at: number) {
    this.left = most;
  }
  take(now: number, cost = 1): boolean {
    this.left = Math.min(this.most, this.left + (Math.max(0, now - this.at) / 1000) * this.perSecond);
    this.at = now;
    if (cost > this.left) return false;
    this.left -= cost;
    return true;
  }
}
