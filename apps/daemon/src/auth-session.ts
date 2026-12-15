import {
  CloudApiClient,
  CloudApiError,
  EncryptedJsonStore,
  errorMessage,
  isTokenExpiring,
  tokensFromResponse,
} from "@remoterelay/core";
import {
  AuthTokensSchema,
  isRecord,
  type AuthSessionSync,
  type AuthTokens,
  type Clock,
  type Logger,
  type SecretProtector,
} from "@remoterelay/shared";

interface StoredSession {
  userEmail: string;
  cloudDeviceId: string;
  tokens: AuthTokens;
}

function parseStoredSession(raw: unknown): StoredSession {
  if (!isRecord(raw) || typeof raw["userEmail"] !== "string" || typeof raw["cloudDeviceId"] !== "string" || raw["cloudDeviceId"] === "") {
    throw new Error("INVALID_STORED_SESSION");
  }
  return {
    userEmail: raw["userEmail"],
    cloudDeviceId: raw["cloudDeviceId"],
    tokens: AuthTokensSchema.parse(raw["tokens"]),
  };
}

export interface AuthSessionManagerOptions {
  filePath: string;
  protector: SecretProtector;
  /** the daemon's own configured API base URL; session-provided URLs are never trusted */
  apiBaseUrl: string;
  fetchImpl?: typeof fetch;
  clock: Clock;
  logger: Logger;
}

/**
 * Holds the cloud session the user app handed over. Tokens live only in an encrypted file.
 * `call()` gives callers an authenticated CloudApiClient and retries once after a refresh on 401.
 */
export class AuthSessionManager {
  private readonly store: EncryptedJsonStore<StoredSession>;
  private readonly api: CloudApiClient;
  private readonly clock: Clock;
  private readonly logger: Logger;
  private session: StoredSession | null = null;
  private refreshing: Promise<boolean> | null = null;

  constructor(options: AuthSessionManagerOptions) {
    this.clock = options.clock;
    this.logger = options.logger;
    this.store = new EncryptedJsonStore<StoredSession>({
      filePath: options.filePath,
      protector: options.protector,
      parse: parseStoredSession,
    });
    this.api = new CloudApiClient({
      baseUrl: options.apiBaseUrl,
      getAccessToken: () => this.session?.tokens.accessToken ?? null,
      ...(options.fetchImpl === undefined ? {} : { fetchImpl: options.fetchImpl }),
    });
  }

  get signedIn(): boolean {
    return this.session !== null;
  }

  get cloudDeviceId(): string | null {
    return this.session?.cloudDeviceId ?? null;
  }

  get userEmail(): string | null {
    return this.session?.userEmail ?? null;
  }

  get sessionExpiresAt(): string | null {
    return this.session?.tokens.expiresAt ?? null;
  }

  async load(): Promise<void> {
    try {
      this.session = await this.store.load();
    } catch (error) {
      this.logger.warn("stored auth session is unreadable; ignoring it", { message: errorMessage(error) });
      this.session = null;
    }
  }

  async set(sync: NonNullable<AuthSessionSync["session"]>): Promise<void> {
    this.session = {
      userEmail: sync.userEmail,
      cloudDeviceId: sync.cloudDeviceId,
      tokens: {
        accessToken: sync.accessToken,
        refreshToken: sync.refreshToken,
        idToken: "",
        tokenType: "Bearer",
        scope: "",
        expiresAt: sync.expiresAt,
      },
    };
    await this.store.save(this.session);
  }

  async clear(): Promise<void> {
    this.session = null;
    await this.store.clear();
  }

  /** Runs `fn` with an authenticated client; refreshes proactively and once more on a 401. */
  async call<T>(fn: (api: CloudApiClient) => Promise<T>): Promise<T> {
    if (!this.session) {
      throw new CloudApiError({ message: "Not signed in", httpStatus: null, errorCode: "NOT_AUTHENTICATED" });
    }
    if (isTokenExpiring(this.session.tokens, this.clock.now().getTime())) {
      await this.refresh();
    }
    try {
      return await fn(this.api);
    } catch (error) {
      if (error instanceof CloudApiError && error.httpStatus === 401 && (await this.refresh())) {
        return fn(this.api);
      }
      throw error;
    }
  }

  /** Exchanges the refresh token. Concurrent callers share one request. Returns false on failure. */
  refresh(): Promise<boolean> {
    if (!this.refreshing) {
      const run = this.doRefresh().finally(() => {
        this.refreshing = null;
      });
      this.refreshing = run;
    }
    return this.refreshing;
  }

  private async doRefresh(): Promise<boolean> {
    const current = this.session;
    if (!current || current.tokens.refreshToken === "") {
      return false;
    }
    try {
      const response = await this.api.refresh(current.tokens.refreshToken);
      const tokens: AuthTokens = tokensFromResponse(response, this.clock.now());
      const next: StoredSession = {
        ...current,
        tokens: { ...tokens, refreshToken: tokens.refreshToken || current.tokens.refreshToken },
      };
      this.session = next;
      await this.store.save(next);
      return true;
    } catch (error) {
      this.logger.warn("token refresh failed", { message: errorMessage(error) });
      return false;
    }
  }
}
