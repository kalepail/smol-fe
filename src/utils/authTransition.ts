/**
 * In-tab auth generation guard (PURE: no SDK, no DOM, no store).
 *
 * Every interactive login / signup and every logout starts a new generation.
 * A passkey ceremony (or POST /login) that resolves after a newer one started
 * is stale: it must not commit user state, and a
 * logout's redirect home is skipped once a newer login has started.
 */
export class AuthGeneration {
  #current = 0;
  #pendingRequest: Promise<void> = Promise.resolve();

  /** Start a login / signup: every older one becomes stale. */
  begin(): number {
    return ++this.#current;
  }

  isCurrent(ticket: number): boolean {
    return ticket === this.#current;
  }

  trackRequest<T>(request: Promise<T>): Promise<T> {
    this.#pendingRequest = request.then(() => undefined, () => undefined);
    return request;
  }

  /**
   * Wait for any earlier cookie-changing request before sending logout.
   * A later login also waits, so this tab's Set-Cookie responses land in order.
   */
  signOut(request: (ticket: number) => Promise<unknown>): { ticket: number; done: Promise<void> } {
    const ticket = this.begin();
    this.trackRequest(this.#pendingRequest.then(() => request(ticket)));
    return { ticket, done: this.#pendingRequest };
  }

  requestsSettled(): Promise<void> {
    return this.#pendingRequest;
  }
}

export type LoginOutcome = { committed: boolean };
