import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "../../i18n";
import { setVaultStatusForTest } from "../vault/vault";
import { VaultForm } from "../vault/VaultUI";
import { setSessionsForTest, type SavedSession } from "./api";
import { SessionSidebar } from "./SessionSidebar";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
  Channel: class {},
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

const web: SavedSession = {
  id: "a1",
  name: "web",
  folder: "prod",
  tags: ["nginx"],
  target: { kind: "ssh", host: "web.example", port: 22, user: "root", auth: { kind: "password" } },
  lastUsed: null,
  secret: "none",
};

beforeEach(async () => {
  await changeLanguage("en");
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string) =>
    cmd === "sessions_list" ? { sessions: [web], recent: [] } : null,
  );
  setSessionsForTest({ sessions: [web], recent: [] });
});

function setup() {
  const onOpen = vi.fn();
  render(<SessionSidebar shells={[]} shellLabel={() => ""} onOpen={onOpen} />);
  return { onOpen };
}

describe("SessionSidebar", () => {
  it("shows folders, opens a saved session with its id, and imports from the menu", async () => {
    const { onOpen } = setup();
    expect(screen.getByText("prod")).toBeTruthy();
    fireEvent.doubleClick(screen.getByText("web"));
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "a1", name: "web", host: "web.example" }),
    );
    await userEvent.click(screen.getByRole("button", { name: /^Import/ }));
    await userEvent.click(screen.getByRole("menuitem", { name: /PuTTY/ }));
    expect(invoke).toHaveBeenCalledWith("sessions_import", { source: "putty" });
  });

  it("searches from the head icon and opens the first match with Enter", async () => {
    const { onOpen } = setup();
    await userEvent.click(screen.getByRole("button", { name: "Search sessions" }));
    const box = screen.getByRole("searchbox");
    await userEvent.type(box, "nothing-like-it");
    expect(screen.getByText("No matching sessions.")).toBeTruthy();
    await userEvent.clear(box);
    await userEvent.type(box, "#ngi{Enter}");
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ sessionId: "a1" }));
    await userEvent.type(box, "{Escape}");
    expect(screen.queryByRole("searchbox")).toBeNull();
  });
});

describe("SessionEditor", () => {
  it("switches to Telnet with its port and connects without saving", async () => {
    const onConnectOnly = vi.fn();
    const { SessionEditor } = await import("./SessionEditor");
    render(
      <SessionEditor
        draft={{
          name: "",
          folder: "",
          tags: [],
          target: { kind: "ssh", host: "", port: 22, user: "", auth: { kind: "password" } },
        }}
        shells={[]}
        shellLabel={() => ""}
        folders={[]}
        onClose={() => {}}
        onConnectOnly={onConnectOnly}
      />,
    );
    await userEvent.selectOptions(screen.getByLabelText("Type"), "telnet");
    expect(screen.getByText(/Telnet is not encrypted/)).toBeTruthy();
    expect((screen.getByLabelText("Port") as HTMLInputElement).value).toBe("23");
    await userEvent.type(screen.getByLabelText("Host"), "switch.lan");
    await userEvent.click(screen.getByRole("button", { name: "Connect without saving" }));
    expect(onConnectOnly).toHaveBeenCalledWith({ kind: "telnet", host: "switch.lan", port: 23 });
  });
});

describe("VaultForm", () => {
  it("opens an older store with its password once and clears the input", async () => {
    setVaultStatusForTest({
      exists: true,
      unlocked: false,
      remembered: false,
    });
    invoke.mockImplementation(async () => ({
      exists: true,
      unlocked: true,
      remembered: true,
    }));
    const onDone = vi.fn();
    render(<VaultForm onDone={onDone} />);
    const pw = screen.getByLabelText("Master password") as HTMLInputElement;
    await userEvent.type(pw, "correct horse");
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Unlock" }));
    });
    expect(invoke).toHaveBeenCalledWith("vault_unlock", {
      password: "correct horse",
      remember: true,
    });
    expect(invoke).toHaveBeenCalledWith("vault_open_auto", undefined);
    expect(pw.value).toBe("");
    expect(onDone).toHaveBeenCalled();
  });
});
