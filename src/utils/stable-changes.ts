// About 15 minutes with the default delay between checks.
const STABLE_CHECKS = 5;

/**
 * Tells when a change has stayed the same for several checks, so that several
 * quick edits are announced once.
 */
export class StableChanges {
  private readonly pending = new Map<
    string,
    { checks: number; fingerprint: string }
  >();

  public forget(id: string): void {
    this.pending.delete(id);
  }

  public isStable(id: string, fingerprint: string): boolean {
    const pending = this.pending.get(id);
    const checks =
      pending?.fingerprint === fingerprint ? pending.checks + 1 : 1;
    this.pending.set(id, { checks, fingerprint });

    return checks >= STABLE_CHECKS;
  }
}
