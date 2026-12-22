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
  const onSshDialog = vi.fn();
  render(
    <SessionSidebar shells={[]} shellLabel={() => ""} onOpen={onOpen} onSshDialog={onSshDialog} />,
  );
  return { onOpen, onSshDialog };
}

describe("SessionSidebar", () => {
  it("quick-connects user@host and asks for a user when missing", async () => {
    const { onOpen, onSshDialog } = setup();
    const box = screen.getByLabelText("Quick connect");
    await userEvent.type(box, "pi@10.0.0.9:2222{Enter}");
    expect(onOpen).toHaveBeenCalledWith({
      kind: "ssh",
      host: "10.0.0.9",
      port: 2222,
      user: "pi",
      auth: { kind: "password" },
    });
    await userEvent.type(box, "example.com{Enter}");
    expect(onSshDialog).toHaveBeenCalledWith(
      expect.objectContaining({ host: "example.com", user: "" }),
    );
    await userEvent.type(box, "telnet://router.lan{Enter}");
    expect(onOpen).toHaveBeenLastCalledWith({ kind: "telnet", host: "router.lan", port: 23 });
    await userEvent.type(box, "ftps://me@files.lan{Enter}");
    expect(onOpen).toHaveBeenLastCalledWith({
      kind: "ftp",
      host: "files.lan",
      port: 21,
      user: "me",
      security: "explicit",
      active: false,
    });
    await userEvent.type(box, "bad host{Enter}");
    expect(screen.getByText(/does not look right/)).toBeTruthy();
  });

  it("shows folders, searches and opens a saved session with its id", async () => {
    const { onOpen } = setup();
    expect(screen.getByText("prod")).toBeTruthy();
    fireEvent.doubleClick(screen.getByText("web"));
    expect(onOpen).toHaveBeenCalledWith(
      expect.objectContaining({ sessionId: "a1", name: "web", host: "web.example" }),
    );
    await userEvent.type(screen.getByLabelText("Search sessions"), "#nope");
    expect(screen.getByText("No matching sessions.")).toBeTruthy();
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
  it("checks the new password, sends it once and clears the inputs", async () => {
    setVaultStatusForTest({
      exists: false,
      unlocked: false,
      remembered: false,
      autoLockMinutes: 15,
    });
    invoke.mockImplementation(async () => ({
      exists: true,
      unlocked: true,
      remembered: false,
      autoLockMinutes: 15,
    }));
    const onDone = vi.fn();
    render(<VaultForm onDone={onDone} />);
    const [pw, again] = [
      screen.getByLabelText("Master password"),
      screen.getByLabelText("Confirm password"),
    ] as HTMLInputElement[];
    await userEvent.type(pw!, "short");
    await userEvent.type(again!, "short");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(screen.getByRole("alert").textContent).toMatch(/at least 8/);
    expect(invoke).not.toHaveBeenCalled();

    await userEvent.type(pw!, "correct horse");
    await userEvent.type(again!, "correct horse");
    await act(async () => {
      await userEvent.click(screen.getByRole("button", { name: "Create" }));
    });
    expect(invoke).toHaveBeenCalledWith("vault_create", {
      password: "correct horse",
      remember: false,
    });
    expect(pw!.value).toBe("");
    expect(again!.value).toBe("");
    expect(onDone).toHaveBeenCalled();
  });
});
