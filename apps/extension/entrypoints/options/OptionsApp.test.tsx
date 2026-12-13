/**
 * Tests for the settings page.
 *
 * The page runs against WXT's fake browser. The global `fetch` is replaced
 * with a fake server, and the browser's permission prompt and Keycloak window
 * are replaced with spies, so no test touches the network.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeBrowser } from "wxt/testing/fake-browser";
import { getAutoSync, setAutoSync } from "../../lib/auto-sync";
import { CONNECTION_KEY, getConnection } from "../../lib/connection";
import { addCategory, deleteCategory, getPages } from "../../lib/storage";
import { getQuickSaveCategory, setQuickSaveCategory } from "../../lib/quick-save";
import OptionsApp from "./OptionsApp";

const SERVER = "https://pocket.example.org";

/** Build a fetch Response with a JSON body. */
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Replace the global fetch with answers by URL ending. */
function stubServer(routes: Record<string, () => Response>) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const match = Object.keys(routes).find((ending) => url.endsWith(ending));
    return match ? routes[match]!() : json({ detail: "Not Found" }, 404);
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

/** Type the address and press "Continue". */
async function enterServer(address = "pocket.example.org"): Promise<void> {
  fireEvent.change(await screen.findByLabelText(/address of your pocket server/i), {
    target: { value: address },
  });
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
}

/** Fill in and submit the username/password form. */
function submitPassword(username: string, password: string): void {
  fireEvent.change(screen.getByLabelText("Username"), { target: { value: username } });
  fireEvent.change(screen.getByLabelText("Password"), { target: { value: password } });
  fireEvent.click(screen.getByRole("button", { name: "Log in" }));
}

let requestPermission: ReturnType<typeof vi.fn>;

beforeEach(() => {
  requestPermission = vi.fn().mockResolvedValue(true);
  // The browser types list a callback and a promise variant of `request`;
  // the page uses the promise one, so the spy is typed as that.
  const permissions = fakeBrowser.permissions as unknown as {
    request: (permissions: { origins: string[] }) => Promise<boolean>;
  };
  vi.spyOn(permissions, "request").mockImplementation(
    requestPermission as (permissions: { origins: string[] }) => Promise<boolean>,
  );
  vi.spyOn(fakeBrowser.identity, "getRedirectURL").mockReturnValue("https://id.chromiumapp.org/");
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("settings page", () => {
  it("asks for access to exactly the server's address", async () => {
    stubServer({
      "/api/auth/config": () => json({ provider: "local", registrationEnabled: true, oidc: null }),
    });
    render(<OptionsApp />);

    await enterServer();

    await waitFor(() =>
      expect(requestPermission).toHaveBeenCalledWith({ origins: ["https://pocket.example.org/*"] }),
    );
  });

  it("stops when the user denies access", async () => {
    const fetchMock = stubServer({});
    requestPermission.mockResolvedValue(false);
    render(<OptionsApp />);

    await enterServer();

    expect(await screen.findByRole("alert")).toHaveTextContent(/without access/i);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an invalid address before asking for anything", async () => {
    render(<OptionsApp />);

    await enterServer("ftp://example.org");

    expect(await screen.findByRole("alert")).toHaveTextContent(/https:\/\/ or http:\/\//);
    expect(requestPermission).not.toHaveBeenCalled();
  });

  it("logs in with an LDAP account and shows the connection", async () => {
    stubServer({
      "/api/auth/config": () => json({ provider: "ldap", registrationEnabled: false, oidc: null }),
      "/api/auth/login": () =>
        json({
          token: "pkt_abc",
          expiresAt: "2026-12-27T10:00:00Z",
          user: { id: "u1", displayName: "Anna Example" },
        }),
    });
    render(<OptionsApp />);
    await enterServer();
    expect(
      await screen.findByRole("heading", { name: "Directory (LDAP) account" }),
    ).toBeInTheDocument();

    submitPassword("anna", "secret");

    expect(await screen.findByText("Anna Example")).toBeInTheDocument();
    expect(screen.getByText(/pocket\.example\.org · LDAP/)).toBeInTheDocument();
    expect((await getConnection())?.provider).toBe("ldap");
  });

  it("shows the server's message for a wrong password and clears the field", async () => {
    stubServer({
      "/api/auth/config": () => json({ provider: "local", registrationEnabled: true, oidc: null }),
      "/api/auth/login": () => json({ detail: "Wrong username or password." }, 401),
    });
    render(<OptionsApp />);
    await enterServer();
    await screen.findByLabelText("Username");

    submitPassword("anna", "wrong");

    expect(await screen.findByRole("alert")).toHaveTextContent("Wrong username or password.");
    expect(screen.getByLabelText("Password")).toHaveValue("");
  });

  it("offers Keycloak with the redirect address the admin must allow", async () => {
    stubServer({
      "/api/auth/config": () =>
        json({
          provider: "keycloak",
          registrationEnabled: true,
          oidc: { issuer: "https://auth.example.org/realms/pocket", clientId: "project-pocket" },
        }),
    });
    render(<OptionsApp />);

    await enterServer();

    expect(await screen.findByRole("button", { name: "Log in with Keycloak" })).toBeInTheDocument();
    expect(screen.getByText("https://id.chromiumapp.org/*")).toBeInTheDocument();
    // Keycloak servers keep local accounts, so the password form stays available.
    expect(screen.getByRole("heading", { name: /or with a pocket account/i })).toBeInTheDocument();
  });

  it("asks for access to Keycloak before opening its login", async () => {
    stubServer({
      "/api/auth/config": () =>
        json({
          provider: "keycloak",
          registrationEnabled: true,
          oidc: { issuer: "https://auth.example.org/realms/pocket", clientId: "project-pocket" },
        }),
    });
    const launch = vi.spyOn(fakeBrowser.identity, "launchWebAuthFlow");
    render(<OptionsApp />);
    await enterServer();
    requestPermission.mockResolvedValue(false);

    fireEvent.click(await screen.findByRole("button", { name: "Log in with Keycloak" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(/keycloak's address/i);
    expect(requestPermission).toHaveBeenLastCalledWith({ origins: ["https://auth.example.org/*"] });
    expect(launch).not.toHaveBeenCalled();
  });

  it("shows and hides the password with the eye button", async () => {
    stubServer({
      "/api/auth/config": () => json({ provider: "local", registrationEnabled: true, oidc: null }),
    });
    render(<OptionsApp />);
    await enterServer();
    const field = await screen.findByLabelText("Password");
    fireEvent.change(field, { target: { value: "secret" } });

    fireEvent.click(screen.getByRole("button", { name: "Show password" }));
    expect(field).toHaveAttribute("type", "text");

    fireEvent.click(screen.getByRole("button", { name: "Hide password" }));
    expect(field).toHaveAttribute("type", "password");
  });

  it("warns before sending a password over plain http", async () => {
    stubServer({
      "/api/auth/config": () => json({ provider: "local", registrationEnabled: true, oidc: null }),
    });
    render(<OptionsApp />);

    await enterServer("http://192.168.0.10:3000");

    expect(await screen.findByRole("note")).toHaveTextContent(/not encrypted/);
  });

  it("logs out and keeps the page usable", async () => {
    await fakeBrowser.storage.local.set({
      [CONNECTION_KEY]: {
        serverUrl: SERVER,
        provider: "local",
        user: { id: "u1", displayName: "anna" },
        auth: { kind: "pocket", token: "pkt_abc", expiresAt: "2026-12-27T10:00:00Z" },
        connectedAt: "2026-11-27T10:00:00Z",
      },
    });
    stubServer({ "/api/auth/logout": () => new Response(null, { status: 204 }) });
    render(<OptionsApp />);

    fireEvent.click(await screen.findByRole("button", { name: "Log out" }));

    expect(await screen.findByLabelText(/address of your pocket server/i)).toBeInTheDocument();
    expect(await getConnection()).toBeUndefined();
  });

  it("shows the automatic sync checkbox as on by default and stores a change", async () => {
    /** Default on; unchecking is stored for the background worker to read. */
    render(<OptionsApp />);

    const box = await screen.findByRole("checkbox", { name: /sync automatically/i });
    expect(box).toBeChecked();
    fireEvent.click(box);
    await waitFor(async () => expect(await getAutoSync()).toBe(false));
    expect(box).not.toBeChecked();
  });

  it("shows the stored setting when it was switched off earlier", async () => {
    /** The checkbox reflects storage, not just its default. */
    await setAutoSync(false);
    render(<OptionsApp />);

    await waitFor(() =>
      expect(screen.getByRole("checkbox", { name: /sync automatically/i })).not.toBeChecked(),
    );
  });
});

/**
 * Install a fake `browser.commands` (the fake browser may not provide one).
 * `getAll` answers with the given command list.
 */
function stubCommands(commands: { name: string; shortcut?: string }[]): void {
  Object.defineProperty(fakeBrowser, "commands", {
    value: { getAll: vi.fn().mockResolvedValue(commands) },
    configurable: true,
  });
}

describe("quick-save settings", () => {
  it("shows the current shortcut and the default category", async () => {
    /** The shortcut comes from commands.getAll(); "Other" is the default. */
    stubCommands([{ name: "quick-save", shortcut: "Alt+Shift+S" }]);
    render(<OptionsApp />);

    expect(await screen.findByText("Alt+Shift+S")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Quick-save category")).toHaveValue("other"));
  });

  it("says so when no shortcut is assigned", async () => {
    /** An empty shortcut means the user removed it or the key is taken. */
    stubCommands([{ name: "quick-save", shortcut: "" }]);
    render(<OptionsApp />);

    expect(await screen.findByText("not set")).toBeInTheDocument();
  });

  it("stores the chosen category", async () => {
    /** Changing the dropdown writes the setting the background worker reads. */
    stubCommands([]);
    render(<OptionsApp />);

    const select = await screen.findByLabelText("Quick-save category");
    await waitFor(() => expect(select.querySelectorAll("option").length).toBeGreaterThan(1));
    fireEvent.change(select, { target: { value: "recipes" } });

    await waitFor(async () => expect(await getQuickSaveCategory()).toBe("recipes"));
  });

  it("shows Other when the stored custom category was deleted", async () => {
    /** The dropdown must not point at a category that no longer exists. */
    stubCommands([]);
    const custom = await addCategory("Weekend cooking");
    await setQuickSaveCategory(custom.id);
    await deleteCategory(custom.id);
    render(<OptionsApp />);

    await waitFor(() => expect(screen.getByLabelText("Quick-save category")).toHaveValue("other"));
  });

  it("shows a stored category after a reload", async () => {
    /** The dropdown reflects storage, not just the default. */
    stubCommands([]);
    await setQuickSaveCategory("diy");
    render(<OptionsApp />);

    await waitFor(() => expect(screen.getByLabelText("Quick-save category")).toHaveValue("diy"));
  });
});

describe("backup section", () => {
  /** A file whose `text()` works even in jsdom versions that lack it. */
  function jsonFile(content: string): File {
    const file = new File([content], "backup.json", { type: "application/json" });
    file.text = async () => content;
    return file;
  }

  const backupText = JSON.stringify({
    format: "project-pocket-backup",
    version: 1,
    exportedAt: "2026-12-13T10:00:00.000Z",
    pages: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        url: "https://example.com/soup",
        title: "Soup",
        category: "recipes",
        tags: [],
        note: "",
        savedAt: "2026-10-01T10:00:00.000Z",
        updatedAt: "2026-10-01T10:00:00.000Z",
        snapshot: {
          jsonLd: [],
          text: "t",
          capturedAt: "2026-10-01T10:00:00.000Z",
          truncated: false,
        },
        sync: { status: "local" },
      },
    ],
    categories: [],
    settings: { autoSync: true, quickSaveCategory: "other" },
  });

  it("shows a preview first and writes only after the Import button", async () => {
    render(<OptionsApp />);
    const input = await screen.findByLabelText("Import pocket");
    fireEvent.change(input, { target: { files: [jsonFile(backupText)] } });

    expect(await screen.findByRole("status")).toHaveTextContent("1 pages, 0 new categories");
    expect(await getPages()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(screen.getByText(/Imported 1 new/)).toBeInTheDocument());
    expect(await getPages()).toHaveLength(1);
  });

  it("shows a clear error for an invalid file and changes nothing", async () => {
    render(<OptionsApp />);
    const input = await screen.findByLabelText("Import pocket");
    fireEvent.change(input, { target: { files: [jsonFile("not json")] } });

    expect(await screen.findByRole("alert")).toHaveTextContent("not valid JSON");
    expect(await getPages()).toEqual([]);
  });

  it("starts a download when Export is pressed", async () => {
    URL.createObjectURL = vi.fn(() => "blob:fake");
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    render(<OptionsApp />);

    fireEvent.click(await screen.findByRole("button", { name: "Export pocket (JSON)" }));

    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    expect(screen.getByText("Exported 0 pages.")).toBeInTheDocument();
  });
});
