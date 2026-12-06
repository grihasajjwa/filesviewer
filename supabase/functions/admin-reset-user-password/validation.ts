export const isAdminRole = (roles: readonly { role?: unknown }[] | null | undefined) =>
  Boolean(roles?.some((entry) => entry?.role === "admin"));

export const passwordValidationError = (password: unknown) =>
  typeof password === "string" && password.length >= 6
    ? null
    : "Password must be at least 6 characters";

export const isUuid = (value: unknown): value is string =>
  typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);