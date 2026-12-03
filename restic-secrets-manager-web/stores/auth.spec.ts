import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";

import { useAuthStore } from "./auth";
import { saveSecretDraft, type SecretDraft } from "../utils/secret-draft";

const apiMock = vi.hoisted(() => ({
  post: vi.fn(),
}));

vi.mock("../utils/api", () => ({
  default: { post: apiMock.post },
}));

function base64url(value: unknown): string {
  return Buffer.from(JSON.stringify(value))
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function makeToken(payload: Record<string, unknown>): string {
  return `${base64url({ alg: "HS256", typ: "JWT" })}.${base64url(payload)}.sig`;
}

function validPayload(): Record<string, unknown> {
  return {
    exp: Math.floor(Date.now() / 1000) + 3600,
    userId: "user-1",
    userName: "alice",
    role: "admin",
    scopes: ["project:p1"],
  };
}

// Canonical store shape, built from the JWT claims by `init()`.
const canonicalUser = {
  userId: "user-1",
  name: "alice",
  role: "admin",
  scopes: ["project:p1"],
};

// Raw transport user returned by POST /users/session.
function transportUser() {
  return {
    id: "user-1",
    name: "alice",
    role: "admin",
    scopes: ["project:p1"],
  };
}

function sampleDraft(userId: string): SecretDraft {
  return {
    projectId: "p1",
    secretId: "s1",
    name: "api-keys",
    rows: [{ key: "TOKEN", value: "abc" }],
    savedAt: new Date().toISOString(),
    userId,
  };
}

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  setActivePinia(createPinia());
});

describe("useAuthStore.init", () => {
  it("should restore the session from a valid token", () => {
    localStorage.setItem("token", makeToken(validPayload()));
    const store = useAuthStore();
    store.init();
    expect(store.isAuthenticated).toBe(true);
    expect(store.isAdmin).toBe(true);
    expect(store.user).toEqual(canonicalUser);
    expect(JSON.parse(localStorage.getItem("user") as string)).toEqual(
      canonicalUser,
    );
    expect(store.initialized).toBe(true);
  });

  it("should record the token expiry time from a valid token", () => {
    const exp = Math.floor(Date.now() / 1000) + 1800;
    localStorage.setItem("token", makeToken({ ...validPayload(), exp }));
    const store = useAuthStore();
    store.init();
    expect(store.expiresAt).toBe(exp * 1000);
    expect(store.sessionMinutesRemaining).toBe(30);
    expect(store.sessionExpiresSoon).toBe(false);
  });

  it("should report an expiring session", () => {
    const exp = Math.floor(Date.now() / 1000) + 120;
    localStorage.setItem("token", makeToken({ ...validPayload(), exp }));
    const store = useAuthStore();
    store.init();
    expect(store.sessionMinutesRemaining).toBe(2);
    expect(store.sessionExpiresSoon).toBe(true);
  });

  it("should have no remaining-session information without an expiry", () => {
    const store = useAuthStore();
    expect(store.sessionMinutesRemaining).toBeNull();
    expect(store.sessionExpiresSoon).toBe(false);
  });

  it("should logout an expired token", () => {
    localStorage.setItem(
      "token",
      makeToken({ ...validPayload(), exp: Math.floor(Date.now() / 1000) - 10 }),
    );
    const store = useAuthStore();
    store.init();
    expect(store.isAuthenticated).toBe(false);
    expect(store.user).toBeNull();
    expect(store.expiresAt).toBe(0);
    expect(localStorage.getItem("token")).toBeNull();
  });

  it("should logout a malformed token", () => {
    localStorage.setItem("token", "not-a-jwt");
    const store = useAuthStore();
    store.init();
    expect(store.isAuthenticated).toBe(false);
    expect(localStorage.getItem("token")).toBeNull();
  });
});

describe("useAuthStore.login / logout", () => {
  it("should store the token and the normalized user on login", async () => {
    apiMock.post.mockResolvedValue({
      data: { token: "tok-1", user: transportUser() },
    });
    const store = useAuthStore();
    await store.login("alice", "secret");
    expect(apiMock.post).toHaveBeenCalledWith("/users/session", {
      name: "alice",
      password: "secret",
    });
    expect(store.token).toBe("tok-1");
    expect(localStorage.getItem("token")).toBe("tok-1");
    expect(store.user).toEqual(canonicalUser);
    expect(localStorage.getItem("user")).toBe(
      JSON.stringify(canonicalUser),
    );
  });

  it("should keep the canonical user shape after login and a later init", async () => {
    const token = makeToken({
      ...validPayload(),
      role: "user",
    });
    apiMock.post.mockResolvedValue({
      data: {
        token,
        user: {
          id: "user-1",
          name: "alice",
          role: "user",
          scopes: ["project:p1"],
        },
      },
    });
    const expected = {
      userId: "user-1",
      name: "alice",
      role: "user",
      scopes: ["project:p1"],
    };

    const store = useAuthStore();
    await store.login("alice", "secret");
    expect(store.user).toEqual(expected);
    expect(JSON.parse(localStorage.getItem("user") as string)).toEqual(
      expected,
    );

    // Simulate an app reload: fresh store state read back from localStorage
    setActivePinia(createPinia());
    const reloaded = useAuthStore();
    reloaded.init();
    expect(reloaded.user).toEqual(expected);
    expect(JSON.parse(localStorage.getItem("user") as string)).toEqual(
      expected,
    );
  });

  it("should record the expiry of the token received on login", async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    apiMock.post.mockResolvedValue({
      data: {
        token: makeToken({ ...validPayload(), exp }),
        user: transportUser(),
      },
    });
    const store = useAuthStore();
    await store.login("alice", "secret");
    expect(store.expiresAt).toBe(exp * 1000);
  });

  it("should clear the session and the expiry on logout", () => {
    localStorage.setItem("token", "tok-1");
    localStorage.setItem("user", '{"name":"alice"}');
    const store = useAuthStore();
    store.logout();
    expect(store.token).toBe("");
    expect(store.user).toBeNull();
    expect(store.expiresAt).toBe(0);
    expect(localStorage.getItem("token")).toBeNull();
    expect(localStorage.getItem("user")).toBeNull();
  });
});

describe("useAuthStore.setSession", () => {
  it("should persist and normalize a redeemed session", () => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    const token = makeToken({ ...validPayload(), exp });
    const store = useAuthStore();

    store.setSession(token, { name: "alice", role: "admin" });

    expect(store.isAuthenticated).toBe(true);
    expect(store.user).toEqual({
      userId: "user-1",
      name: "alice",
      role: "admin",
      scopes: ["project:p1"],
    });
    expect(store.expiresAt).toBe(exp * 1000);
    expect(localStorage.getItem("token")).toBe(token);
  });

  it("should keep a same-user draft for the restore offer", () => {
    const draft = sampleDraft("user-1");
    saveSecretDraft(draft);
    const store = useAuthStore();

    store.setSession(makeToken(validPayload()), { name: "alice" });

    expect(store.pendingDraft).toEqual(draft);
    expect(sessionStorage.getItem("secretDraft")).toBeNull();
  });

  it("should drop a draft captured for another user", () => {
    saveSecretDraft(sampleDraft("user-2"));
    const store = useAuthStore();

    store.setSession(makeToken(validPayload()), { name: "alice" });

    expect(store.pendingDraft).toBeNull();
    expect(sessionStorage.getItem("secretDraft")).toBeNull();
  });

  it("should logout when the redeemed token is malformed", () => {
    const store = useAuthStore();

    store.setSession("not-a-jwt", { name: "alice" });

    expect(store.isAuthenticated).toBe(false);
    expect(store.user).toBeNull();
    expect(localStorage.getItem("token")).toBeNull();
    expect(localStorage.getItem("user")).toBeNull();
  });
});

describe("useAuthStore draft lifecycle", () => {
  it("should move a same-user draft to memory and clear the storage on login", async () => {
    const draft = sampleDraft("user-1");
    saveSecretDraft(draft);
    apiMock.post.mockResolvedValue({
      data: {
        token: "tok-1",
        user: { id: "user-1", name: "alice", role: "admin" },
      },
    });
    const store = useAuthStore();

    await store.login("alice", "secret");

    expect(store.pendingDraft).toEqual(draft);
    expect(sessionStorage.getItem("secretDraft")).toBeNull();
  });

  it("should drop a draft captured for another user on login", async () => {
    saveSecretDraft(sampleDraft("user-2"));
    apiMock.post.mockResolvedValue({
      data: {
        token: "tok-1",
        user: { id: "user-1", name: "alice", role: "admin" },
      },
    });
    const store = useAuthStore();

    await store.login("alice", "secret");

    expect(store.pendingDraft).toBeNull();
    expect(sessionStorage.getItem("secretDraft")).toBeNull();
  });

  it("should clear the pending draft and the stored draft on logout", () => {
    const draft = sampleDraft("user-1");
    saveSecretDraft(draft);
    const store = useAuthStore();
    store.pendingDraft = draft;

    store.logout();

    expect(store.pendingDraft).toBeNull();
    expect(sessionStorage.getItem("secretDraft")).toBeNull();
  });

  it("should clear the pending draft explicitly", () => {
    const store = useAuthStore();
    store.pendingDraft = sampleDraft("user-1");

    store.clearPendingDraft();

    expect(store.pendingDraft).toBeNull();
  });

  it("should clear drafts when an expired token logs the user out", () => {
    saveSecretDraft(sampleDraft("user-1"));
    localStorage.setItem(
      "token",
      makeToken({ ...validPayload(), exp: Math.floor(Date.now() / 1000) - 10 }),
    );
    const store = useAuthStore();
    store.pendingDraft = sampleDraft("user-1");

    store.init();

    expect(store.isAuthenticated).toBe(false);
    expect(store.pendingDraft).toBeNull();
    expect(sessionStorage.getItem("secretDraft")).toBeNull();
  });
});
