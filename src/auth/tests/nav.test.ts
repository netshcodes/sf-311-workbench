import { describe, expect, it } from "vitest";
import {
  dispatchAccessForRole,
  isNavItemActive,
  NAV_ITEMS,
  rootRedirectFor,
  visibleNavItems,
} from "../nav";
import { AUTH_ROUTES, incidentDetailPath } from "../routes";
import type { Role } from "../types";

describe("visibleNavItems", () => {
  it("gives VIEWER and DISPATCHER dispatch + incidents, never admin", () => {
    for (const role of ["VIEWER", "DISPATCHER"] as Role[]) {
      const items = visibleNavItems(role);
      expect(items.map((item) => item.key)).toEqual(["dispatch", "incidents"]);
      expect(items.map((item) => item.href)).toEqual([
        "/dispatch",
        "/incidents",
      ]);
      expect(items.some((item) => item.href === "/admin/users")).toBe(false);
    }
  });

  it("gives ADMIN dispatch, incidents, and admin", () => {
    const items = visibleNavItems("ADMIN");
    expect(items.map((item) => item.key)).toEqual([
      "dispatch",
      "incidents",
      "admin",
    ]);
    expect(items.find((item) => item.key === "admin")?.href).toBe(
      "/admin/users",
    );
  });

  it("fails closed for null, undefined, and unknown roles", () => {
    expect(visibleNavItems(null)).toEqual([]);
    expect(visibleNavItems(undefined)).toEqual([]);
    expect(visibleNavItems("SUPERADMIN" as Role)).toEqual([]);
  });

  it("requires admin:users:read for the admin item", () => {
    expect(
      NAV_ITEMS.find((item) => item.key === "admin")?.requiredPermission,
    ).toBe("admin:users:read");
  });
});

describe("rootRedirectFor", () => {
  it("sends authenticated valid roles to /dispatch", () => {
    for (const role of ["VIEWER", "DISPATCHER", "ADMIN"] as Role[]) {
      expect(rootRedirectFor({ id: "u1", email: "u@sfgov.org", role })).toBe(
        "/dispatch",
      );
    }
  });

  it("sends anonymous or invalid-role users to /login", () => {
    expect(rootRedirectFor(null)).toBe("/login");
    expect(rootRedirectFor(undefined)).toBe("/login");
    expect(
      rootRedirectFor({
        id: "u1",
        email: "u@sfgov.org",
        role: "SUPERADMIN" as Role,
      }),
    ).toBe("/login");
  });
});

describe("dispatchAccessForRole", () => {
  it("makes VIEWER read-only", () => {
    expect(dispatchAccessForRole("VIEWER")).toEqual({
      canTriage: false,
      readOnly: true,
    });
  });

  it("allows DISPATCHER and ADMIN to triage", () => {
    for (const role of ["DISPATCHER", "ADMIN"] as Role[]) {
      expect(dispatchAccessForRole(role)).toEqual({
        canTriage: true,
        readOnly: false,
      });
    }
  });

  it("fails closed for null and unknown roles", () => {
    expect(dispatchAccessForRole(null)).toEqual({
      canTriage: false,
      readOnly: true,
    });
    expect(dispatchAccessForRole(undefined)).toEqual({
      canTriage: false,
      readOnly: true,
    });
    expect(dispatchAccessForRole("SUPERADMIN" as Role)).toEqual({
      canTriage: false,
      readOnly: true,
    });
  });
});

describe("isNavItemActive", () => {
  it("matches exact and nested paths only on segment boundaries", () => {
    expect(isNavItemActive("/dispatch", "/dispatch")).toBe(true);
    expect(isNavItemActive("/dispatch/x", "/dispatch")).toBe(true);
    expect(isNavItemActive("/dispatchx", "/dispatch")).toBe(false);
    expect(isNavItemActive("/incidents/abc-123", "/incidents")).toBe(true);
    expect(isNavItemActive("/admin/users", "/admin/users")).toBe(true);
    expect(isNavItemActive("/admin/users/42", "/admin/users")).toBe(true);
    expect(isNavItemActive("", "/dispatch")).toBe(false);
    expect(isNavItemActive("/dispatch", "")).toBe(false);
  });
});

describe("AUTH_ROUTES & incidentDetailPath", () => {
  it("exposes the fixed route constants", () => {
    expect(AUTH_ROUTES).toEqual({
      login: "/login",
      signup: "/signup",
      dispatch: "/dispatch",
      incidents: "/incidents",
      adminUsers: "/admin/users",
    });
  });

  it("builds encoded incident detail paths", () => {
    expect(incidentDetailPath("abc-123")).toBe("/incidents/abc-123");
    expect(incidentDetailPath("a/b")).toBe("/incidents/a%2Fb");
  });
});
