/**
 * HarnessObserver is the session-lifetime registry used to fence stale async
 * harness work after cancellation, disposal, or session recreation. It is not
 * a telemetry store: observability data plane artifacts were removed because
 * they had no production consumer.
 */
export class HarnessObserver {
  private static instance: HarnessObserver | null = null;

  private sessionLifetimes = new Map<string, symbol>();

  private constructor() {}

  static getInstance(): HarnessObserver {
    if (!HarnessObserver.instance) {
      HarnessObserver.instance = new HarnessObserver();
    }
    return HarnessObserver.instance;
  }

  static resetInstance(): void {
    HarnessObserver.instance = null;
  }

  /** Starts a fresh lifetime for a runtime session. */
  beginSession(sessionId: string): symbol {
    this.sessionLifetimes.delete(sessionId);
    const token = Symbol(`harness-session:${sessionId}`);
    this.sessionLifetimes.set(sessionId, token);
    return token;
  }

  /**
   * Releases only the matching session lifetime. Supplying its token prevents
   * a late disposer from invalidating a recreated session.
   */
  releaseSession(sessionId: string, token?: symbol): void {
    if (token !== undefined && this.sessionLifetimes.get(sessionId) !== token) return;
    this.sessionLifetimes.delete(sessionId);
  }

  isSessionCurrent(sessionId: string, token: symbol): boolean {
    return this.sessionLifetimes.get(sessionId) === token;
  }
}
