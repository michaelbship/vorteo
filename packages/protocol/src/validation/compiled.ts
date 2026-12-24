import type { z } from "zod";

type Issue = z.core.$ZodIssue;
type Result<T> = { success: true; data: T } | { success: false; error: z.ZodError };

interface Context {
  issues: Issue[];
  path: PropertyKey[];
  preserveUnknown: boolean;
}

export type Parser = (input: unknown, context: Context) => unknown;

export interface Validator<T> {
  parse(input: unknown): T;
  safeParse(input: unknown): Result<T>;
  parseAsync(input: unknown): Promise<T>;
  safeParseAsync(input: unknown): Promise<Result<T>>;
}

interface Formatted<U> {
  _errors: U[];
  [key: PropertyKey]: Formatted<U> | U[];
}

// Keep the public error surface and rooted issue paths without loading Zod in the client.
// Diagnostics deliberately exclude the input, which may contain credentials.
export class ValidationError extends Error implements z.ZodError {
  readonly type: unknown;
  readonly _zod: z.ZodError["_zod"] & { traits: Set<string> };
  constructor(readonly issues: Issue[]) {
    super(JSON.stringify(issues, null, 2));
    this.name = "ZodError";
    // Zod 4 checks these traits for instanceof across copies of the package.
    this._zod = { output: undefined, def: issues, traits: new Set(["ZodError", "$ZodError"]) };
    Object.defineProperties(this, { issues: { enumerable: false }, _zod: { enumerable: false } });
  }

  toString() {
    return this.message;
  }

  get isEmpty() {
    return this.issues.length === 0;
  }
  addIssue(issue: Issue) {
    this.addIssues([issue]);
  }
  addIssues(issues: Issue[]) {
    this.issues.push(...issues);
    this.message = JSON.stringify(this.issues, null, 2);
  }

  flatten(): z.core.$ZodFlattenedError<unknown>;
  flatten<U>(map: (issue: Issue) => U): z.core.$ZodFlattenedError<unknown, U>;
  flatten(map: (issue: Issue) => unknown = (issue) => issue.message) {
    const formErrors: unknown[] = [];
    const fieldErrors: Record<PropertyKey, unknown[]> = Object.create(null);
    for (const issue of this.issues) {
      if (!issue.path.length) formErrors.push(map(issue));
      else (fieldErrors[issue.path[0]] ??= []).push(map(issue));
    }
    return { formErrors, fieldErrors };
  }

  format(): z.core.$ZodFormattedError<unknown>;
  format<U>(map: (issue: Issue) => U): z.core.$ZodFormattedError<unknown, U>;
  format(map: (issue: Issue) => unknown = (issue) => issue.message) {
    function node(): Formatted<unknown> {
      return Object.assign(Object.create(null), { _errors: [] });
    }
    const root = node();
    function visit(issue: Issue) {
      if (issue.code === "invalid_union" && issue.errors.length) {
        for (const branch of issue.errors) branch.forEach(visit);
        return;
      }
      let current = root;
      for (const key of issue.path) {
        const child = (current[key] ??= node());
        if (!Array.isArray(child)) current = child;
      }
      current._errors.push(map(issue));
    }
    this.issues.forEach(visit);
    return root;
  }
}

export function validator<T>(parser: Parser, options = { preserveUnknown: false }): Validator<T> {
  function safeParse(input: unknown): Result<T> {
    const ctx: Context = { issues: [], path: [], preserveUnknown: options.preserveUnknown };
    const data = parser(input, ctx);
    if (ctx.issues.length) return { success: false, error: new ValidationError(ctx.issues) };
    // The generator binds T to the output of the schema that produced this parser.
    return { success: true, data: data as T };
  }
  function parse(input: unknown) {
    const result = safeParse(input);
    if (!result.success) throw result.error;
    return result.data;
  }
  return {
    safeParse,
    parse,
    async parseAsync(input) {
      return parse(input);
    },
    async safeParseAsync(input) {
      return safeParse(input);
    },
  };
}

function invalid(ctx: Context, expected: string) {
  ctx.issues.push({
    code: "invalid_type",
    expected,
    path: ctx.path.slice(),
    message: "Expected " + expected,
  });
}

export const string: Parser = (x, c) => (typeof x === "string" ? x : invalid(c, "string"));
export const number: Parser = (x, c) => (Number.isFinite(x) ? x : invalid(c, "number"));
export const boolean: Parser = (x, c) => (typeof x === "boolean" ? x : invalid(c, "boolean"));
export const unknown: Parser = (x) => x;
export const never: Parser = (_, c) => invalid(c, "never");
export const date: Parser = (x, c) => {
  if (typeof x === "symbol" || typeof x === "bigint") return invalid(c, "date");
  let value: Date;
  try {
    // Same input as the schema's date coercion, which passes any value to the Date constructor.
    value = Reflect.construct(Date, [x]);
  } catch {
    return invalid(c, "date");
  }
  return Number.isNaN(value.getTime()) ? invalid(c, "date") : value;
};

export function values(options: (string | number | boolean | null | undefined)[]): Parser {
  return (x, c) => {
    for (const option of options) if (option === x) return x;
    c.issues.push({
      code: "invalid_value",
      values: options.slice(),
      path: c.path.slice(),
      message: "Unexpected value",
    });
  };
}

export function optional(inner: Parser): Parser {
  return (x, c) => (x === undefined ? x : inner(x, c));
}
export function nullable(inner: Parser): Parser {
  return (x, c) => (x === null ? x : inner(x, c));
}
export function fallback(inner: Parser, create: () => unknown): Parser {
  return (x, c) => {
    const start = c.issues.length;
    const result = inner(x, c);
    if (c.issues.length === start) return result;
    c.issues.length = start;
    return create();
  };
}

export function pipe(first: Parser, next: Parser): Parser {
  return (x, c) => {
    const start = c.issues.length;
    const result = first(x, c);
    if (c.issues.length === start) return next(result, c);
  };
}

function isObject(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export function object(
  shape: Record<string, Parser>,
  catchall?: Parser,
  required: string[] = [],
): Parser {
  const keys = Object.keys(shape);
  return (x, c) => {
    if (!isObject(x)) return invalid(c, "object");
    // On the inbound hot path only copy containers touched by a default or normalization.
    // For client requests strip unknown fields, as the authoring schemas do.
    let result: Record<string, unknown> = c.preserveUnknown ? x : {};
    for (const name of required) {
      if (!(name in x)) {
        c.path.push(name);
        invalid(c, "nonoptional");
        c.path.pop();
      }
    }
    for (const key of keys) {
      const input = x[key];
      c.path.push(key);
      const output = shape[key](input, c);
      c.path.pop();
      if (result === x && output === input) continue;
      if (result === x) result = { ...x };
      if (output !== undefined || key in x) result[key] = output;
    }
    if (!catchall || (catchall === unknown && c.preserveUnknown)) return result;
    const extras = Object.keys(x).filter(
      (key) => !Object.hasOwn(shape, key) && key !== "__proto__",
    );
    if (catchall === never && extras.length) {
      c.issues.push({
        code: "unrecognized_keys",
        keys: extras,
        path: c.path.slice(),
        message: "Unexpected fields",
      });
      return;
    }
    for (const key of extras) {
      c.path.push(key);
      const output = catchall(x[key], c);
      c.path.pop();
      if (result === x && output === x[key]) continue;
      if (result === x) result = { ...x };
      result[key] = output;
    }
    return result;
  };
}

export function array(element: Parser): Parser {
  return (x, c) => {
    if (!Array.isArray(x)) return invalid(c, "array");
    let result = c.preserveUnknown ? x : [];
    for (let i = 0; i < x.length; i++) {
      c.path.push(i);
      const output = element(x[i], c);
      c.path.pop();
      if (result === x && output === x[i]) continue;
      if (result === x) result = x.slice();
      result[i] = output;
    }
    return result;
  };
}

export function record(key: Parser, value: Parser): Parser {
  return (x, c) => {
    if (!isObject(x)) return invalid(c, "record");
    // Records must be plain dictionaries. A Date or Map is not an empty record.
    const ctor = x.constructor;
    if (
      typeof ctor === "function" &&
      (!isObject(ctor.prototype) || !Object.hasOwn(ctor.prototype, "isPrototypeOf"))
    ) {
      return invalid(c, "record");
    }
    const result: Record<string, unknown> = {};
    for (const k of Reflect.ownKeys(x)) {
      if (k === "__proto__" || !Object.prototype.propertyIsEnumerable.call(x, k)) continue;
      c.path.push(k);
      const name = key(k, c);
      if (typeof k === "string" && typeof name === "string") {
        const parsed = value(x[k], c);
        if (name !== "__proto__") result[name] = parsed;
      }
      c.path.pop();
    }
    return result;
  };
}

export function tagged(key: string, options: Record<string, Parser>): Parser {
  return (x, c) => {
    if (!isObject(x)) return invalid(c, "object");
    const tag = x[key];
    if (
      (typeof tag === "string" || typeof tag === "boolean" || typeof tag === "number") &&
      Object.hasOwn(options, String(tag))
    )
      return options[String(tag)](x, c);
    c.issues.push({
      code: "invalid_union",
      errors: [],
      discriminator: key,
      path: [...c.path, key],
      message: "Unknown discriminator",
    });
  };
}

export function union(options: Parser[]): Parser {
  return (x, c) => {
    const start = c.issues.length;
    const errors: Issue[][] = [];
    for (const option of options) {
      const output = option(x, c);
      if (start === c.issues.length) return output;
      errors.push(c.issues.splice(start));
    }
    c.issues.push({
      code: "invalid_union",
      path: c.path.slice(),
      message: "Invalid input",
      errors,
    });
  };
}

export function intersection(left: Parser, right: Parser): Parser {
  return (x, c) => {
    const start = c.issues.length;
    const a = left(x, c);
    const b = right(x, c);
    if (c.issues.length > start) return undefined;
    if (!isObject(a) || !isObject(b)) return invalid(c, "object");
    const result = { ...a, ...b };
    // The metadata side passes through unparsed fields from the left.
    if (c.preserveUnknown && isObject(x)) {
      for (const key of Object.keys(a)) if (b[key] === x[key]) result[key] = a[key];
    }
    return result;
  };
}

export function check(predicate: (value: unknown) => boolean, message: string): Parser {
  return (x, c) => {
    if (predicate(x)) return x;
    c.issues.push({ code: "custom", message, path: c.path.slice() });
  };
}

export const url: Parser = (x, c) => {
  if (typeof x !== "string") return invalid(c, "string");
  try {
    if (new URL(x).protocol) return x.trim();
  } catch {
    // URL rejects malformed URLs before we can inspect the protocol.
  }
  c.issues.push({
    code: "invalid_format",
    format: "url",
    message: "Expected a URL",
    path: c.path.slice(),
  });
};

export function validItems(element: Parser): Parser {
  return (x, c) => {
    const items: unknown[] = [];
    if (!Array.isArray(x)) return items;
    const start = c.issues.length;
    for (const item of x) {
      const output = element(item, c);
      if (c.issues.length === start) items.push(output);
      c.issues.length = start;
    }
    return items;
  };
}

export function knownCommands(commands: string[]): Parser {
  const known = new Set(commands);
  return (input, ctx) => {
    if (!Array.isArray(input)) return invalid(ctx, "array");
    const supported = [...new Set(input.filter((command) => known.has(command)))];
    if (!supported.length) return invalid(ctx, "known browser commands");
    return supported;
  };
}
