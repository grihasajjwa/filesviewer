import { expect, test } from "bun:test";
import {
  isAdminRole,
  isUuid,
  passwordValidationError,
} from "../supabase/functions/admin-reset-user-password/validation";

test("only an explicitly assigned admin role grants password-reset permission", () => {
  expect(isAdminRole(null)).toBe(false);
  expect(isAdminRole([])).toBe(false);
  expect(isAdminRole([{ role: "user" }])).toBe(false);
  expect(isAdminRole([{ role: "admin" }])).toBe(true);
});

test("admin-set passwords must be at least six characters", () => {
  expect(passwordValidationError("12345")).toBe("Password must be at least 6 characters");
  expect(passwordValidationError("123456")).toBeNull();
});

test("password reset requires a valid user ID", () => {
  expect(isUuid("not-a-user-id")).toBe(false);
  expect(isUuid("5c129331-057b-4fb1-93f5-4675f62a8172")).toBe(true);
});