import type {
  CalendarProviderKind,
  IntegrationKind,
  UserLocale,
} from "#lib/api/enums.ts";
import type { CalendarTargetCapabilities } from "#lib/api/schemas/calendar-sync.ts";

/**
 * Stand-ins for connected systems that run in the test process. The server under test calls them through `go-server.ts`
 * in place of its own adapters.
 */

/** A failure of an outside system, in a form the server can show. */
export class IntegrationError extends Error {
  override name = "IntegrationError";
  readonly field: string | undefined;
  constructor(
    readonly code: string,
    message: string,
    options?: { cause?: unknown; field?: string },
  ) {
    super(message, options);
    this.field = options?.field;
  }
}

/** A connection with its token decrypted. */
export interface ResolvedConnection {
  id: string;
  kind: IntegrationKind;
  userId: string | null;
  baseUrl: string;
  token: string;
  allowInsecureTls: boolean;
  allowLoopback: boolean;
  config: Record<string, unknown>;
}

export interface ConnectionTestResult {
  ok: boolean;
  error?: { code: string; message: string };
  info?: Record<string, string | number | boolean | null>;
}

export type IntegrationOperation = (
  connection: ResolvedConnection,
  query: Record<string, string>,
  ctx: { now: number },
) => Promise<unknown>;

export interface IntegrationAdapter {
  kind: IntegrationKind;
  validate?(input: { baseUrl: string; config: Record<string, unknown> }): {
    baseUrl: string;
    config: Record<string, unknown>;
  };
  checkReferences?(ctx: { now: number }, config: Record<string, unknown>): void;
  test(connection: ResolvedConnection): Promise<ConnectionTestResult>;
  describe(): { capabilities: string[] };
  operations?: Record<string, IntegrationOperation>;
}

export type ItemWhen =
  | { allDay: true; startDate: string; endDate: string }
  | { allDay: false; startsAt: number; endsAt: number };

export interface CalendarItem {
  ref: string;
  summary: string;
  description: string;
  location: string | null;
  when: ItemWhen;
  path: string;
  alarmMinutes: number | null;
}

export interface RemoteEvent {
  uid: string | null;
  ref: string | null;
}

export interface CalendarSession {
  name: string;
  capabilities: CalendarTargetCapabilities;
  listEvents(range: { from: number; to: number }): Promise<RemoteEvent[]>;
  create(item: CalendarItem): Promise<{ uid: string | null }>;
  update(uid: string, item: CalendarItem): Promise<void>;
  delete(uid: string): Promise<void>;
}

export interface CalendarProvider {
  kind: CalendarProviderKind;
  listCalendars(connection: ResolvedConnection): Promise<
    {
      id: string;
      name: string;
      capabilities: CalendarTargetCapabilities;
    }[]
  >;
  open(
    connection: ResolvedConnection,
    calendarId: string,
  ): Promise<CalendarSession>;
  fingerprint?(config: Record<string, unknown>): string;
}

export interface FinanceProvider {
  kind: IntegrationKind;
  sync(
    ctx: { now: number },
    connection: { id: string; userId: string | null },
  ): Promise<{
    ok: boolean;
    error?: { code: string; message: string };
    stats: Record<string, number>;
  }>;
}

export interface NotificationChannel {
  name: string;
  deliver(
    notification: {
      id: string;
      userId: string | null;
      kind: string;
      taskId: string | null;
      titleKey: string;
      params: Record<string, string | number>;
      url: string | null;
      occurrenceKey?: string | null;
    },
    recipient: { id: string; locale: UserLocale },
    request: {
      actions: { id: string; kind: "complete" }[];
      targets?: string[];
    },
  ): Promise<
    { status: "sent" | "failed" | "skipped"; target?: string; error?: string }[]
  >;
}

/** Items by name; `register` returns a function that removes the item. */
class Registry<K extends string, T> {
  private items = new Map<K, T>();
  constructor(private nameOf: (item: T) => K) {}
  register = (item: T): (() => void) => {
    const name = this.nameOf(item);
    this.items.set(name, item);
    return () => {
      if (this.items.get(name) === item) this.items.delete(name);
    };
  };
  get = (name: K): T | undefined => this.items.get(name);
  all = (): T[] => [...this.items.values()];
}

export const integrations = new Registry<IntegrationKind, IntegrationAdapter>(
  (a) => a.kind,
);
export const calendarProviders = new Registry<
  CalendarProviderKind,
  CalendarProvider
>((p) => p.kind);
export const financeProviders = new Registry<IntegrationKind, FinanceProvider>(
  (p) => p.kind,
);
export const notificationChannels = new Registry<string, NotificationChannel>(
  (c) => c.name,
);

/** The server's own adapters that run, for tests against a fake of the outside system itself. */
export const ownAdapters = new Set<"paperless">();

export type HostResolver = (host: string) => Promise<string[]>;

/** What the server under test may connect to. The tests talk to 127.0.0.1 and example.org names unless one opts out. */
export const hostPolicy: { lenient: boolean; resolver: HostResolver | null } = {
  lenient: true,
  resolver: null,
};

const REF_DOMAIN = "sync.hauswart";

/** The line that names an item of ours in the description of a calendar event. */
export const markerLine = (ref: string): string =>
  `hw-ref: ${ref}@${REF_DOMAIN}`;

/** The ref in a text that has a marker line (the last one counts), else null. */
export function parseMarker(text: string): string | null {
  const found = [
    ...text.matchAll(/^hw-ref: ([A-Za-z0-9:._-]{1,300})@sync\.hauswart$/gm),
  ];
  return found.at(-1)?.[1] ?? null;
}
