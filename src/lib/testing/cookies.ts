interface CookieRecord {
  value: string;
  opts?: Record<string, unknown>;
}

/** The cookies of a browser that sends one request and keeps what the answer sets. */
export class FakeCookies {
  jar = new Map<string, CookieRecord>();
  deleted: string[] = [];

  constructor(initial: Record<string, string> = {}) {
    for (const [k, v] of Object.entries(initial)) this.jar.set(k, { value: v });
  }
  get(name: string) {
    return this.jar.get(name)?.value;
  }
  options(name: string) {
    return this.jar.get(name)?.opts;
  }
  header(): string {
    return [...this.jar].map(([name, r]) => `${name}=${r.value}`).join("; ");
  }
  /** Takes a `Set-Cookie` header over. */
  store(header: string) {
    const [pair, ...attributes] = header.split("; ");
    const name = pair!.slice(0, pair!.indexOf("="));
    const given = new Map(
      attributes.map((a) => {
        const [k, v] = a.split("=");
        return [k!.toLowerCase(), v];
      }),
    );
    if (
      given.get("max-age") === "0" ||
      Date.parse(given.get("expires") ?? "") === 0
    ) {
      this.jar.delete(name);
      this.deleted.push(name);
      return;
    }
    const expires = given.get("expires");
    this.jar.set(name, {
      value: pair!.slice(pair!.indexOf("=") + 1),
      opts: {
        path: given.get("path"),
        httpOnly: given.has("httponly"),
        sameSite: given.get("samesite")?.toLowerCase(),
        secure: given.has("secure"),
        ...(expires ? { expires: new Date(expires) } : {}),
      },
    });
  }
}
