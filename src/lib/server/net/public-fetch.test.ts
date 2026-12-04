import { isIP } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFakeWeb } from "#lib/testing/fake-web.ts";
import { hasOpenssl, selfSignedCertificate } from "#lib/testing/tls.ts";
import { setHostResolver, setLenientHostPolicy } from "./host-policy";
import {
  PublicFetchError,
  fetchPublicFile,
  type PublicFetchOptions,
} from "./public-fetch";

const OPTIONS: PublicFetchOptions = {
  maxBytes: 1024 * 1024,
  userAgent: "hauswart/test",
  accept: "image/png, application/pdf",
  timeoutMs: 2000,
};
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

async function failure(promise: Promise<unknown>): Promise<PublicFetchError> {
  try {
    await promise;
  } catch (err) {
    if (err instanceof PublicFetchError) return err;
    throw err;
  }
  throw new Error("expected the download to fail");
}

describe("fetchPublicFile", () => {
  const web = useFakeWeb();

  it("returns the bytes and the address they came from, sending a plain request", async () => {
    const site = web.serve(() => new Response("hello"));
    const file = await fetchPublicFile(`${site.origin}/a/b.png?x=1`, OPTIONS);
    expect(text(file.bytes)).toBe("hello");
    expect(file.url.href).toBe(`${site.origin}/a/b.png?x=1`);
    expect(site.requests).toHaveLength(1);
    const headers = site.requests[0]!.headers;
    expect(headers.get("user-agent")).toBe("hauswart/test");
    expect(headers.get("accept")).toBe("image/png, application/pdf");
    for (const name of ["cookie", "authorization", "referer", "origin"]) {
      expect(headers.get(name), name).toBeNull();
    }
  });

  it("an empty body is returned as it is (the store refuses it)", async () => {
    const site = web.serve(() => new Response(null, { status: 200 }));
    expect(
      (await fetchPublicFile(`${site.origin}/`, OPTIONS)).bytes,
    ).toHaveLength(0);
  });

  describe("redirects", () => {
    it("follows relative and absolute ones by hand and reports the final address", async () => {
      const site = web.serve((request) => {
        const path = new URL(request.url).pathname;
        if (path === "/a") return Response.redirect("/b", 302);
        if (path === "/b") {
          return Response.redirect(`http://127.0.0.1:${site.port}/c`, 307);
        }
        return new Response("done");
      });
      const file = await fetchPublicFile(`${site.origin}/a`, OPTIONS);
      expect(text(file.bytes)).toBe("done");
      expect(file.url.pathname).toBe("/c");
      expect(site.requests.map((r) => r.path)).toEqual(["/a", "/b", "/c"]);
    });

    it.each([301, 302, 303, 307, 308])("follows a %i", async (status) => {
      const site = web.serve((request) =>
        new URL(request.url).pathname === "/start"
          ? Response.redirect("/end", status)
          : new Response("end"),
      );
      expect(
        text((await fetchPublicFile(`${site.origin}/start`, OPTIONS)).bytes),
      ).toBe("end");
    });

    it("allows three redirects and refuses a fourth", async () => {
      const site = web.serve((request) => {
        const hop = Number(new URL(request.url).pathname.slice(1)) || 0;
        return hop < 3
          ? Response.redirect(`/${hop + 1}`, 302)
          : new Response("arrived");
      });
      expect(
        text((await fetchPublicFile(`${site.origin}/0`, OPTIONS)).bytes),
      ).toBe("arrived");

      const endless = web.serve((request) => {
        const hop = Number(new URL(request.url).pathname.slice(1)) || 0;
        return Response.redirect(`/${hop + 1}`, 302);
      });
      const err = await failure(
        fetchPublicFile(`${endless.origin}/0`, OPTIONS),
      );
      expect(err.code).toBe("too_many_redirects");
      expect(endless.requests).toHaveLength(4);
    });

    it("a loop of redirects ends as too many redirects", async () => {
      const site = web.serve(() => Response.redirect("/", 302));
      expect(
        (await failure(fetchPublicFile(`${site.origin}/`, OPTIONS))).code,
      ).toBe("too_many_redirects");
    });

    it("the limit can be set", async () => {
      const site = web.serve((request) =>
        new URL(request.url).pathname === "/"
          ? Response.redirect("/x", 302)
          : new Response("x"),
      );
      expect(
        (
          await failure(
            fetchPublicFile(`${site.origin}/`, { ...OPTIONS, maxRedirects: 0 }),
          )
        ).code,
      ).toBe("too_many_redirects");
    });

    it.each([
      ["a private address", "http://10.0.0.5/secret"],
      ["the metadata address", "http://169.254.169.254/latest/meta-data/"],
      [
        "the metadata name",
        "http://metadata.google.internal/computeMetadata/v1/",
      ],
      ["an IPv6 unique local address", "http://[fd12::1]/"],
      ["a mapped private address", "http://[::ffff:192.168.1.1]/"],
      ["another scheme", "file:///etc/passwd"],
      ["an address with credentials", "http://user:pw@127.0.0.1/"],
    ])(
      "refuses a redirect to %s without connecting there",
      async (_name, target) => {
        const site = web.serve(
          () =>
            new Response(null, { status: 302, headers: { location: target } }),
        );
        const err = await failure(fetchPublicFile(`${site.origin}/`, OPTIONS));
        expect(err.code).toBe("blocked_host");
        expect(site.requests).toHaveLength(1);
      },
    );

    it("refuses a redirect to a name that resolves to a private address, and one to a non-standard port, without connecting there", async () => {
      setLenientHostPolicy(false);
      setHostResolver(async (host) => {
        if (host === "docs.example.org") return ["93.184.216.34"];
        if (host === "intranet.example.org") return ["192.168.1.20"];
        throw new Error("ENOTFOUND");
      });
      try {
        // The first address is public, but a fetch to it would leave the machine: stub the transport.
        const calls: string[] = [];
        const original = globalThis.fetch;
        globalThis.fetch = (async (input: RequestInfo | URL) => {
          const url = String(input);
          calls.push(url);
          if (url === "https://93.184.216.34/start") {
            return new Response(null, {
              status: 302,
              headers: { location: "https://intranet.example.org/inside" },
            });
          }
          throw new Error("must not be called");
        }) as typeof fetch;
        try {
          // What a name resolves to is not told: the same answer as for a name that does not resolve at all.
          const err = await failure(
            fetchPublicFile("https://docs.example.org/start", OPTIONS),
          );
          expect(err.code).toBe("unreachable");
          expect(calls).toEqual(["https://93.184.216.34/start"]);

          calls.length = 0;
          globalThis.fetch = (async (input: RequestInfo | URL) => {
            calls.push(String(input));
            return new Response(null, {
              status: 301,
              headers: { location: "https://docs.example.org:8443/x" },
            });
          }) as typeof fetch;
          expect(
            (
              await failure(
                fetchPublicFile("https://docs.example.org/start", OPTIONS),
              )
            ).code,
          ).toBe("blocked_host");
          expect(calls).toHaveLength(1);
        } finally {
          globalThis.fetch = original;
        }
      } finally {
        setHostResolver(null);
        setLenientHostPolicy(true);
      }
    });

    it("a redirect without a usable address is the server's answer", async () => {
      const none = web.serve(() => new Response(null, { status: 302 }));
      const err = await failure(fetchPublicFile(`${none.origin}/`, OPTIONS));
      expect([err.code, err.status]).toEqual(["upstream_status", 302]);
    });
  });

  describe("status", () => {
    it.each([400, 401, 403, 404, 410, 429, 500, 503])(
      "an answer of %i is upstream_status with that status",
      async (status) => {
        const site = web.serve(() => new Response("no", { status }));
        const err = await failure(fetchPublicFile(`${site.origin}/`, OPTIONS));
        expect([err.code, err.status]).toEqual(["upstream_status", status]);
      },
    );

    it("a 304 or 300 is not a redirect we follow either", async () => {
      const site = web.serve(() => new Response(null, { status: 304 }));
      const err = await failure(fetchPublicFile(`${site.origin}/`, OPTIONS));
      expect([err.code, err.status]).toEqual(["upstream_status", 304]);
    });
  });

  describe("size", () => {
    it("refuses a body that declares more than the cap before reading it", async () => {
      const big = new Uint8Array(OPTIONS.maxBytes + 1);
      const site = web.serve(() => new Response(big));
      expect(
        (await failure(fetchPublicFile(`${site.origin}/`, OPTIONS))).code,
      ).toBe("too_large");
    });

    it("accepts a body of exactly the cap", async () => {
      const exact = new Uint8Array(OPTIONS.maxBytes).fill(7);
      const site = web.serve(() => new Response(exact));
      expect(
        (await fetchPublicFile(`${site.origin}/`, OPTIONS)).bytes,
      ).toHaveLength(OPTIONS.maxBytes);
    });

    it("stops reading a body that is longer than the cap and does not say how long it is", async () => {
      let cancelled = false;
      let sent = 0;
      const site = web.serve(
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              pull(controller) {
                sent += 64 * 1024;
                controller.enqueue(new Uint8Array(64 * 1024));
              },
              cancel() {
                cancelled = true;
              },
            }),
          ),
      );
      const err = await failure(fetchPublicFile(`${site.origin}/`, OPTIONS));
      expect(err.code).toBe("too_large");
      await vi.waitFor(() => expect(cancelled).toBe(true));
      // It read a little over the cap and stopped: it did not drain an endless stream.
      expect(sent).toBeLessThan(OPTIONS.maxBytes * 8);
    });
  });

  describe("time and connection", () => {
    it("a server that does not answer in time is unreachable", async () => {
      const site = web.serve(async () => {
        await Bun.sleep(1500);
        return new Response("late");
      });
      const started = Date.now();
      const err = await failure(
        fetchPublicFile(`${site.origin}/`, { ...OPTIONS, timeoutMs: 150 }),
      );
      expect(err.code).toBe("unreachable");
      expect(Date.now() - started).toBeLessThan(1200);
    });

    it("the time limit covers the body: a download that stalls half way is unreachable", async () => {
      const site = web.serve(
        () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode("first part"));
                // never closed
              },
            }),
          ),
      );
      const err = await failure(
        fetchPublicFile(`${site.origin}/`, { ...OPTIONS, timeoutMs: 200 }),
      );
      expect(err.code).toBe("unreachable");
    });

    it("the time limit covers the redirects together, not each one", async () => {
      const site = web.serve(async (request) => {
        await Bun.sleep(120);
        const hop = Number(new URL(request.url).pathname.slice(1)) || 0;
        return hop < 3
          ? Response.redirect(`/${hop + 1}`, 302)
          : new Response("ok");
      });
      const err = await failure(
        fetchPublicFile(`${site.origin}/0`, { ...OPTIONS, timeoutMs: 300 }),
      );
      expect(err.code).toBe("unreachable");
    });

    it("a refused connection is unreachable", async () => {
      const port = await web.closedPort();
      const err = await failure(
        fetchPublicFile(`http://127.0.0.1:${port}/`, OPTIONS),
      );
      expect(err.code).toBe("unreachable");
    });

    it("a name that does not resolve is unreachable", async () => {
      setLenientHostPolicy(false);
      setHostResolver(async () => {
        throw new Error("ENOTFOUND");
      });
      try {
        expect(
          (
            await failure(
              fetchPublicFile("https://nowhere.example.org/", OPTIONS),
            )
          ).code,
        ).toBe("unreachable");
      } finally {
        setHostResolver(null);
        setLenientHostPolicy(true);
      }
    });
  });

  describe("the first address is checked like every redirect", () => {
    beforeEach(() => setLenientHostPolicy(false));
    afterEach(() => {
      setHostResolver(null);
      setLenientHostPolicy(true);
    });

    it("words a refused loopback address for what it is here: not for anybody", async () => {
      const err = await failure(fetchPublicFile("http://127.0.0.1/", OPTIONS));
      expect(err.message).toMatch(/loopback/i);
      expect(err.message).not.toMatch(/administrator/i);
    });

    it.each([
      "http://127.0.0.1/",
      "http://10.0.0.1/",
      "http://169.254.169.254/",
      "http://[::1]/",
      "http://localhost/",
      "http://192.168.0.10:8080/",
      "https://example.org:8443/",
      "ftp://example.org/a.png",
      "https://user:pw@example.org/",
    ])("%s is refused before any request is made", async (address) => {
      setHostResolver(async (host) =>
        host === "localhost" ? ["127.0.0.1", "::1"] : ["93.184.216.34"],
      );
      const original = globalThis.fetch;
      const spy = vi.fn(async () => new Response("no"));
      globalThis.fetch = spy as unknown as typeof fetch;
      try {
        expect((await failure(fetchPublicFile(address, OPTIONS))).code).toBe(
          "blocked_host",
        );
        expect(spy).not.toHaveBeenCalled();
      } finally {
        globalThis.fetch = original;
      }
    });
  });

  describe("the lookup counts against the time limit", () => {
    beforeEach(() => setLenientHostPolicy(false));
    afterEach(() => {
      setHostResolver(null);
      setLenientHostPolicy(true);
    });

    it("a lookup that never answers ends as unreachable at the limit, with no request made", async () => {
      setHostResolver(() => new Promise<string[]>(() => {}));
      const original = globalThis.fetch;
      const spy = vi.fn(async () => new Response("no"));
      globalThis.fetch = spy as unknown as typeof fetch;
      try {
        const started = Date.now();
        const err = await failure(
          fetchPublicFile("https://slow.example.org/", {
            ...OPTIONS,
            timeoutMs: 150,
          }),
        );
        expect(err.code).toBe("unreachable");
        expect(err.message).toMatch(/in time/);
        expect(Date.now() - started).toBeLessThan(1500);
        expect(spy).not.toHaveBeenCalled();
      } finally {
        globalThis.fetch = original;
      }
    });

    it("the time spent looking names up is not given back to the download", async () => {
      setHostResolver(async () => {
        await Bun.sleep(120);
        return ["93.184.216.34"];
      });
      const original = globalThis.fetch;
      globalThis.fetch = (async (
        _input: RequestInfo | URL,
        init?: RequestInit,
      ) => {
        // The transport waits for the same signal as the real one would.
        await new Promise<void>((resolve, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason),
          );
          setTimeout(resolve, 400);
        });
        return new Response("late");
      }) as typeof fetch;
      try {
        const err = await failure(
          fetchPublicFile("https://slow.example.org/", {
            ...OPTIONS,
            timeoutMs: 250,
          }),
        );
        expect(err.code).toBe("unreachable");
      } finally {
        globalThis.fetch = original;
      }
    });
  });

  describe("the connection goes to the address that was checked (DNS rebinding)", () => {
    const restore: (() => void)[] = [];
    interface Sent {
      url: string;
      headers: Headers;
      serverName: string | undefined;
      redirect: unknown;
    }
    /** Stands in for the network: what the server sent, the answer is up to the test. */
    function transport(respond: (sent: Sent) => Response | Promise<Response>) {
      const sent: Sent[] = [];
      const original = globalThis.fetch;
      globalThis.fetch = (async (
        input: RequestInfo | URL,
        init?: RequestInit & { tls?: { serverName?: string } },
      ) => {
        const entry: Sent = {
          url: String(input),
          headers: new Headers(init?.headers),
          serverName: init?.tls?.serverName,
          redirect: init?.redirect,
        };
        sent.push(entry);
        return respond(entry);
      }) as typeof fetch;
      restore.push(() => {
        globalThis.fetch = original;
      });
      return sent;
    }

    beforeEach(() => setLenientHostPolicy(false));
    afterEach(() => {
      while (restore.length) restore.pop()!();
      setHostResolver(null);
      setLenientHostPolicy(true);
    });

    it("a name that answers public first and private second never reaches the private host", async () => {
      const answers = [["93.184.216.34"], ["10.0.0.7"]];
      let lookups = 0;
      const dns = async (host: string) => {
        if (host !== "rebind.example.org") throw new Error("ENOTFOUND");
        return answers[Math.min(lookups++, answers.length - 1)]!;
      };
      setHostResolver(dns);
      // Works like the real network: a name it is given it resolves itself, a second time, through the same lookup.
      const connected: string[] = [];
      transport(async ({ url }) => {
        const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
        connected.push(isIP(host) ? host : (await dns(host))[0]!);
        return new Response("the file");
      });
      const file = await fetchPublicFile(
        "http://rebind.example.org/file.png",
        OPTIONS,
      );
      expect(text(file.bytes)).toBe("the file");
      expect(connected).toEqual(["93.184.216.34"]);
      // Looked up once for the one request: there is no second answer to be had.
      expect(lookups).toBe(1);
    });

    it("sends the request to the address, with the name as Host, and follows redirects by hand", async () => {
      setHostResolver(async () => ["93.184.216.34"]);
      const sent = transport(() => new Response("x"));
      await fetchPublicFile("http://docs.example.org/a/b.png?x=1", OPTIONS);
      expect(sent).toHaveLength(1);
      expect(sent[0]!.url).toBe("http://93.184.216.34/a/b.png?x=1");
      expect(sent[0]!.headers.get("host")).toBe("docs.example.org");
      expect(sent[0]!.headers.get("user-agent")).toBe("hauswart/test");
      expect(sent[0]!.headers.get("accept")).toBe("image/png, application/pdf");
      expect(sent[0]!.redirect).toBe("manual");
      // Plain http: nothing to verify a name against.
      expect(sent[0]!.serverName).toBeUndefined();
    });

    it("for https the name is also what the certificate is checked against", async () => {
      setHostResolver(async () => ["93.184.216.34"]);
      const sent = transport(() => new Response("x"));
      await fetchPublicFile("https://docs.example.org./manual.pdf", OPTIONS);
      expect(sent[0]!.url).toBe("https://93.184.216.34/manual.pdf");
      expect(sent[0]!.serverName).toBe("docs.example.org");
    });

    it("writes an IPv6 address into the address in brackets", async () => {
      setHostResolver(async () => ["2606:4700:4700::1111"]);
      const sent = transport(() => new Response("x"));
      await fetchPublicFile("https://docs.example.org/x", OPTIONS);
      expect(sent[0]!.url).toBe("https://[2606:4700:4700::1111]/x");
      expect(sent[0]!.headers.get("host")).toBe("docs.example.org");
    });

    it("every redirect is resolved, checked and connected to on its own", async () => {
      const dns = new Map([
        ["a.example.org", "93.184.216.34"],
        ["b.example.org", "93.184.216.35"],
      ]);
      const lookups: string[] = [];
      setHostResolver(async (host) => {
        lookups.push(host);
        const address = dns.get(host);
        if (!address) throw new Error("ENOTFOUND");
        return [address];
      });
      const sent = transport(({ url }) =>
        url.startsWith("http://93.184.216.34/")
          ? new Response(null, {
              status: 302,
              headers: { location: "https://b.example.org/next" },
            })
          : new Response("done"),
      );
      const file = await fetchPublicFile("http://a.example.org/start", OPTIONS);
      expect(text(file.bytes)).toBe("done");
      expect(file.url.href).toBe("https://b.example.org/next");
      expect(sent.map((s) => s.url)).toEqual([
        "http://93.184.216.34/start",
        "https://93.184.216.35/next",
      ]);
      expect(sent.map((s) => s.headers.get("host"))).toEqual([
        "a.example.org",
        "b.example.org",
      ]);
      expect(lookups).toEqual(["a.example.org", "b.example.org"]);
    });

    it("a relative redirect is resolved against the address that was asked for, not the one connected to", async () => {
      setHostResolver(async () => ["93.184.216.34"]);
      const sent = transport(({ url }) =>
        url.endsWith("/start")
          ? new Response(null, { status: 302, headers: { location: "/end" } })
          : new Response("end"),
      );
      const file = await fetchPublicFile(
        "http://docs.example.org/start",
        OPTIONS,
      );
      expect(file.url.href).toBe("http://docs.example.org/end");
      expect(sent.map((s) => s.url)).toEqual([
        "http://93.184.216.34/start",
        "http://93.184.216.34/end",
      ]);
    });

    it("an address literal is connected to as it stands, and a name is not looked up for it", async () => {
      const lookups: string[] = [];
      setHostResolver(async (host) => {
        lookups.push(host);
        return ["93.184.216.34"];
      });
      const sent = transport(() => new Response("x"));
      await fetchPublicFile("http://8.8.8.8/a.png", OPTIONS);
      await fetchPublicFile("https://[2606:4700:4700::1111]/a.png", OPTIONS);
      expect(sent.map((s) => s.url)).toEqual([
        "http://8.8.8.8/a.png",
        "https://[2606:4700:4700::1111]/a.png",
      ]);
      expect(sent.every((s) => !s.headers.has("host"))).toBe(true);
      expect(lookups).toEqual([]);
    });

    it("a name that answers a public and a private address is refused as a whole, with nothing sent", async () => {
      setHostResolver(async () => ["93.184.216.34", "10.0.0.7"]);
      const sent = transport(() => new Response("x"));
      const err = await failure(
        fetchPublicFile("http://mixed.example.org/", OPTIONS),
      );
      expect(err.code).toBe("unreachable");
      expect(sent).toEqual([]);
    });

    it("tries the next checked address, IPv4 first, when one cannot be connected to", async () => {
      setHostResolver(async () => [
        "2606:4700:4700::1111",
        "93.184.216.34",
        "93.184.216.35",
      ]);
      const sent = transport(({ url }) => {
        if (url.includes("93.184.216.34")) throw new TypeError("refused");
        return new Response("second");
      });
      const file = await fetchPublicFile("http://docs.example.org/x", OPTIONS);
      expect(text(file.bytes)).toBe("second");
      expect(sent.map((s) => s.url)).toEqual([
        "http://93.184.216.34/x",
        "http://93.184.216.35/x",
      ]);
    });

    it("gives up after three addresses and reports the last failure as unreachable", async () => {
      setHostResolver(async () => [
        "93.184.216.30",
        "93.184.216.31",
        "93.184.216.32",
        "93.184.216.33",
      ]);
      const sent = transport(() => {
        throw new TypeError("refused");
      });
      const err = await failure(
        fetchPublicFile("http://docs.example.org/x", OPTIONS),
      );
      expect(err.code).toBe("unreachable");
      expect(sent).toHaveLength(3);
    });

    it("an answer from the first address is the answer: an error status is not retried elsewhere", async () => {
      setHostResolver(async () => ["93.184.216.34", "93.184.216.35"]);
      const sent = transport(() => new Response("busy", { status: 503 }));
      const err = await failure(
        fetchPublicFile("http://docs.example.org/x", OPTIONS),
      );
      expect([err.code, err.status]).toEqual(["upstream_status", 503]);
      expect(sent).toHaveLength(1);
    });
  });

  describe("on real sockets", () => {
    // The names below resolve nowhere: the only way to reach the fake server is the address the stubbed lookup answered.
    beforeEach(() => {
      setHostResolver(async (host) => {
        if (host === "files.example.org" || host === "docs.example.org") {
          return ["127.0.0.1"];
        }
        throw new Error("ENOTFOUND");
      });
    });
    afterEach(() => setHostResolver(null));

    it("connects to the answered address and sends the name and port as Host", async () => {
      const site = web.serve(() => new Response("pinned"));
      const file = await fetchPublicFile(
        `http://files.example.org:${site.port}/x.png`,
        OPTIONS,
      );
      expect(text(file.bytes)).toBe("pinned");
      expect(site.requests).toHaveLength(1);
      expect(site.requests[0]!.headers.get("host")).toBe(
        `files.example.org:${site.port}`,
      );
    });

    it("follows a redirect to another name through that name's own answer", async () => {
      const site = web.serve((request) =>
        new URL(request.url).pathname === "/start"
          ? Response.redirect(`http://docs.example.org:${site.port}/end`, 302)
          : new Response("end"),
      );
      const file = await fetchPublicFile(
        `http://files.example.org:${site.port}/start`,
        OPTIONS,
      );
      expect(text(file.bytes)).toBe("end");
      expect(site.requests.map((r) => r.headers.get("host"))).toEqual([
        `files.example.org:${site.port}`,
        `docs.example.org:${site.port}`,
      ]);
    });

    describe.skipIf(!hasOpenssl)("over TLS", () => {
      let certificate: Awaited<ReturnType<typeof selfSignedCertificate>>;
      let wrongCertificate: Awaited<ReturnType<typeof selfSignedCertificate>>;
      beforeEach(async () => {
        certificate = await selfSignedCertificate("docs.example.org");
        wrongCertificate = await selfSignedCertificate("other.example.org");
      });

      /** The tests trust the certificate they made; everything else about the request is the real one. */
      function trusting(...pems: (string | undefined)[]) {
        const original = globalThis.fetch;
        globalThis.fetch = ((
          input: RequestInfo | URL,
          init?: RequestInit & { tls?: object },
        ) =>
          original(input, {
            ...init,
            tls: { ...init?.tls, ca: pems.filter(Boolean) },
          } as RequestInit)) as typeof fetch;
        return () => {
          globalThis.fetch = original;
        };
      }

      it("checks the certificate against the name, not against the address it connected to", async () => {
        const site = web.serve(() => new Response("secure"), {
          tls: certificate!,
        });
        const untrust = trusting(certificate!.cert);
        try {
          const file = await fetchPublicFile(
            `https://docs.example.org:${site.port}/x`,
            OPTIONS,
          );
          expect(text(file.bytes)).toBe("secure");
          expect(site.requests[0]!.headers.get("host")).toBe(
            `docs.example.org:${site.port}`,
          );
        } finally {
          untrust();
        }
      });

      it("refuses a certificate that is for another name, and sends nothing", async () => {
        const site = web.serve(() => new Response("secure"), {
          tls: wrongCertificate!,
        });
        const untrust = trusting(wrongCertificate!.cert);
        try {
          const err = await failure(
            fetchPublicFile(`https://docs.example.org:${site.port}/x`, OPTIONS),
          );
          expect(err.code).toBe("unreachable");
          expect(site.requests).toEqual([]);
        } finally {
          untrust();
        }
      });

      it("refuses a certificate nobody trusts", async () => {
        const site = web.serve(() => new Response("secure"), {
          tls: certificate!,
        });
        const err = await failure(
          fetchPublicFile(`https://docs.example.org:${site.port}/x`, OPTIONS),
        );
        expect(err.code).toBe("unreachable");
        expect(site.requests).toEqual([]);
      });
    });
  });

  describe("what a refusal tells the caller", () => {
    beforeEach(() => setLenientHostPolicy(false));
    afterEach(() => {
      setHostResolver(null);
      setLenientHostPolicy(true);
      vi.restoreAllMocks();
    });

    const answers: Record<string, string[] | "ENOTFOUND"> = {
      "intranet.example.org": ["192.168.1.20"],
      "loop.example.org": ["127.0.0.1"],
      "link.example.org": ["169.254.169.254"],
      "mixed.example.org": ["93.184.216.34", "10.0.0.5"],
      "nowhere.example.org": "ENOTFOUND",
    };
    const outcomeOf = async (address: string) => {
      const err = await failure(fetchPublicFile(address, OPTIONS));
      return { code: err.code, message: err.message, status: err.status };
    };

    beforeEach(() => {
      setHostResolver(async (host) => {
        const found = answers[host];
        if (!found || found === "ENOTFOUND") throw new Error("ENOTFOUND");
        return found;
      });
    });

    it("a name that resolves inside and a name that does not resolve are the same answer", async () => {
      const nowhere = await outcomeOf("https://nowhere.example.org/");
      expect(nowhere.code).toBe("unreachable");
      for (const name of [
        "intranet.example.org",
        "loop.example.org",
        "link.example.org",
        "mixed.example.org",
      ]) {
        expect(await outcomeOf(`https://${name}/`), name).toEqual(nowhere);
      }
    });

    it("the same holds for a redirect to such a name", async () => {
      const original = globalThis.fetch;
      let target = "";
      answers["public.example.org"] = ["93.184.216.34"];
      globalThis.fetch = (async () =>
        new Response(null, {
          status: 302,
          headers: { location: target },
        })) as unknown as typeof fetch;
      try {
        const results = [];
        for (target of [
          "https://nowhere.example.org/",
          "https://intranet.example.org/",
        ]) {
          results.push(await outcomeOf("https://public.example.org/start"));
        }
        expect(results[0]!.code).toBe("unreachable");
        expect(results[1]).toEqual(results[0]);
      } finally {
        globalThis.fetch = original;
        delete answers["public.example.org"];
      }
    });

    it("what the text of the address alone decides is still said: blocked_host", async () => {
      for (const address of [
        "http://10.0.0.5/",
        "http://[fd12::1]/",
        "http://169.254.169.254/",
        "http://metadata.google.internal/",
        "http://localhost/",
        "https://docs.example.org:8443/",
        "ftp://docs.example.org/a.png",
        "https://user:pw@docs.example.org/",
      ]) {
        expect((await outcomeOf(address)).code, address).toBe("blocked_host");
      }
    });

    it("the log keeps the difference, as a reason and no more than that", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      await outcomeOf("https://intranet.example.org/secret?token=abc");
      await outcomeOf("https://nowhere.example.org/secret?token=abc");
      await outcomeOf("http://10.0.0.5/secret?token=abc");
      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        {
          event: "net.public_fetch_failed",
          code: "unreachable",
          reason: "private",
          via: "name",
        },
        {
          event: "net.public_fetch_failed",
          code: "unreachable",
          reason: "unresolved",
        },
        {
          event: "net.public_fetch_failed",
          code: "blocked_host",
          reason: "private",
          via: "address",
        },
      ]);
      expect(lines.join("\n")).not.toMatch(/secret|token|abc|example\.org/);
    });

    it("an error nobody expected is logged by its class and code, never by its message", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      answers["public.example.org"] = ["93.184.216.34"];
      const original = globalThis.fetch;
      globalThis.fetch = (async () => {
        throw Object.assign(
          new TypeError(
            'fetching "https://user:hunter2@public.example.org/private/path" failed',
          ),
          { code: "ERR_TLS_CERT_ALTNAME_INVALID" },
        );
      }) as unknown as typeof fetch;
      try {
        const err = await failure(
          fetchPublicFile("https://public.example.org/private/path", OPTIONS),
        );
        expect(err.code).toBe("unreachable");
        expect(err.message).not.toMatch(/hunter2|private/);
      } finally {
        globalThis.fetch = original;
        delete answers["public.example.org"];
      }
      const lines = warn.mock.calls.map((call) => String(call[0]));
      expect(lines.map((line) => JSON.parse(line))).toEqual([
        {
          event: "net.public_fetch_failed",
          code: "unreachable",
          reason: "connect",
          error: "TypeError",
          errno: "ERR_TLS_CERT_ALTNAME_INVALID",
        },
      ]);
    });

    it("a timeout is logged as one", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      setHostResolver(() => new Promise<string[]>(() => {}));
      await failure(
        fetchPublicFile("https://slow.example.org/", {
          ...OPTIONS,
          timeoutMs: 50,
        }),
      );
      expect(
        warn.mock.calls.map((call) => JSON.parse(String(call[0]))),
      ).toEqual([
        {
          event: "net.public_fetch_failed",
          code: "unreachable",
          reason: "timeout",
        },
      ]);
    });
  });
});
