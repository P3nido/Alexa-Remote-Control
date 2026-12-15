import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import type { Logger } from "@remoterelay/shared";
import { MockCloudError } from "../errors.js";
import { errorMessage, silentLogger } from "../util.js";

export type RouteResult =
  | { kind: "json"; status: number; body: unknown }
  | { kind: "html"; status: number; html: string };

export function jsonResult(status: number, body: unknown): RouteResult {
  return { kind: "json", status, body };
}

export function htmlResult(status: number, html: string): RouteResult {
  return { kind: "html", status, html };
}

export interface RequestContext<TUser> {
  readonly method: string;
  readonly path: string;
  readonly params: Readonly<Record<string, string>>;
  readonly query: URLSearchParams;
  readonly headers: IncomingHttpHeaders;
  /** Authenticated user; null on routes registered with `auth: false`. */
  readonly user: TUser | null;
  /** Reads and validates the JSON body; a failure becomes 400 `invalid_request` / `invalid_json`. */
  parseBody<S extends z.ZodTypeAny>(schema: S): Promise<z.output<S>>;
}

export type RouteHandler<TUser> = (ctx: RequestContext<TUser> & { user: TUser }) => Promise<RouteResult> | RouteResult;
export type PublicRouteHandler<TUser> = (ctx: RequestContext<TUser>) => Promise<RouteResult> | RouteResult;

interface RouteEntry<TUser> {
  method: string;
  segments: string[];
  auth: boolean;
  handler: PublicRouteHandler<TUser>;
}

export interface RouterOptions<TUser> {
  maxBodyBytes: number;
  authenticate: (accessToken: string) => TUser | null;
  logger?: Logger;
}

function splitPath(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "");
}

function matchSegments(pattern: string[], actual: string[]): Record<string, string> | null {
  if (pattern.length !== actual.length) {
    return null;
  }
  const params: Record<string, string> = {};
  for (let i = 0; i < pattern.length; i += 1) {
    const want = pattern[i];
    const got = actual[i];
    if (want === undefined || got === undefined) {
      return null;
    }
    if (want.startsWith(":")) {
      try {
        params[want.slice(1)] = decodeURIComponent(got);
      } catch {
        throw new MockCloudError(400, "invalid_request", "Malformed URL encoding");
      }
    } else if (want !== got) {
      return null;
    }
  }
  return params;
}

function describeZodError(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join(".") || "body"}: ${issue.message}`).join("; ");
}

/** Tiny method + path router with `:params`, bearer auth and a capped JSON body parser. */
export class Router<TUser> {
  private readonly routes: RouteEntry<TUser>[] = [];
  private readonly options: RouterOptions<TUser>;
  private readonly logger: Logger;

  constructor(options: RouterOptions<TUser>) {
    this.options = options;
    this.logger = options.logger ?? silentLogger;
  }

  /** Authenticated route (Bearer required). */
  secure(methods: string | string[], pattern: string, handler: RouteHandler<TUser>): void {
    this.register(methods, pattern, true, handler as PublicRouteHandler<TUser>);
  }

  /** Route without authentication. */
  open(methods: string | string[], pattern: string, handler: PublicRouteHandler<TUser>): void {
    this.register(methods, pattern, false, handler);
  }

  private register(methods: string | string[], pattern: string, auth: boolean, handler: PublicRouteHandler<TUser>): void {
    for (const method of Array.isArray(methods) ? methods : [methods]) {
      this.routes.push({ method: method.toUpperCase(), segments: splitPath(pattern), auth, handler });
    }
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let result: RouteResult;
    try {
      result = await this.dispatch(req);
    } catch (error) {
      if (error instanceof MockCloudError) {
        result = jsonResult(error.status, { error: error.code, message: error.message });
      } else {
        this.logger.error(`unhandled error: ${errorMessage(error)}`);
        result = jsonResult(500, { error: "internal_error", message: "Internal server error" });
      }
    }
    this.send(res, result);
  }

  private send(res: ServerResponse, result: RouteResult): void {
    if (res.headersSent) {
      res.end();
      return;
    }
    if (result.kind === "json") {
      const payload = Buffer.from(JSON.stringify(result.body), "utf8");
      res.writeHead(result.status, {
        "content-type": "application/json; charset=utf-8",
        "content-length": payload.length,
        "cache-control": "no-store",
      });
      res.end(payload);
      return;
    }
    const payload = Buffer.from(result.html, "utf8");
    res.writeHead(result.status, {
      "content-type": "text/html; charset=utf-8",
      "content-length": payload.length,
      "cache-control": "no-store",
      "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'",
    });
    res.end(payload);
  }

  private async dispatch(req: IncomingMessage): Promise<RouteResult> {
    const method = (req.method ?? "GET").toUpperCase();
    const url = new URL(req.url ?? "/", "http://localhost");
    const actual = splitPath(url.pathname);

    let pathMatched = false;
    let selected: { route: RouteEntry<TUser>; params: Record<string, string> } | null = null;
    for (const route of this.routes) {
      const params = matchSegments(route.segments, actual);
      if (!params) {
        continue;
      }
      pathMatched = true;
      if (route.method === method) {
        selected = { route, params };
        break;
      }
    }
    if (!selected) {
      return pathMatched
        ? jsonResult(405, { error: "method_not_allowed", message: `${method} is not allowed here` })
        : jsonResult(404, { error: "not_found", message: `No route for ${url.pathname}` });
    }

    let user: TUser | null = null;
    if (selected.route.auth) {
      const header = req.headers.authorization ?? "";
      const match = /^Bearer\s+(\S+)$/i.exec(header);
      user = match?.[1] ? this.options.authenticate(match[1]) : null;
      if (user === null) {
        return jsonResult(401, { error: "unauthorized", message: "A valid bearer token is required" });
      }
    }

    let bodyPromise: Promise<unknown> | null = null;
    const readBody = (): Promise<unknown> => {
      bodyPromise ??= this.readJson(req);
      return bodyPromise;
    };
    const ctx: RequestContext<TUser> = {
      method,
      path: url.pathname,
      params: selected.params,
      query: url.searchParams,
      headers: req.headers,
      user,
      parseBody: async <S extends z.ZodTypeAny>(schema: S): Promise<z.output<S>> => {
        const parsed = schema.safeParse(await readBody());
        if (!parsed.success) {
          throw new MockCloudError(400, "invalid_request", describeZodError(parsed.error));
        }
        return parsed.data as z.output<S>;
      },
    };
    return selected.route.handler(ctx);
  }

  private readJson(req: IncomingMessage): Promise<unknown> {
    const limit = this.options.maxBodyBytes;
    return new Promise<unknown>((resolve, reject) => {
      const declared = Number(req.headers["content-length"] ?? "0");
      if (Number.isFinite(declared) && declared > limit) {
        reject(new MockCloudError(413, "payload_too_large", `Body exceeds ${limit} bytes`));
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      let failed = false;
      req.on("data", (chunk: Buffer) => {
        if (failed) {
          return;
        }
        size += chunk.length;
        if (size > limit) {
          failed = true;
          reject(new MockCloudError(413, "payload_too_large", `Body exceeds ${limit} bytes`));
          return;
        }
        chunks.push(chunk);
      });
      req.on("error", (error) => reject(error));
      req.on("end", () => {
        if (failed) {
          return;
        }
        const text = Buffer.concat(chunks).toString("utf8");
        if (text.trim() === "") {
          resolve(undefined);
          return;
        }
        try {
          resolve(JSON.parse(text) as unknown);
        } catch {
          reject(new MockCloudError(400, "invalid_json", "Request body is not valid JSON"));
        }
      });
    });
  }
}
