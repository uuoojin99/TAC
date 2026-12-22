import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "../../i18n";
import { FilePanel } from "./FilePanel";
import { OSC7_BASHRC, updatePane } from "./bridge";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: () => Promise.resolve(() => {}) }),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

const listing: Record<string, unknown[]> = {
  "/home/me": [
    {
      name: "notes.txt",
      path: "/home/me/notes.txt",
      kind: "file",
      size: 2048,
      mode: 0o644,
      link: false,
    },
    { name: ".bashrc", path: "/home/me/.bashrc", kind: "file", size: 10, link: false },
    { name: "src", path: "/home/me/src", kind: "dir", size: 4096, mode: 0o755, link: false },
  ],
  "/var/log": [{ name: "syslog", path: "/var/log/syslog", kind: "file", size: 1, link: false }],
};

describe("FilePanel", () => {
  beforeEach(async () => {
    await changeLanguage("ko");
  });

  it("asks for an SSH pane", () => {
    updatePane("p-local", { kind: "local", sessionId: 1 });
    render(<FilePanel paneId="p-local" />);
    expect(screen.getByText(/SSH/)).toBeInTheDocument();
  });

  it("lists the home folder, follows OSC 7 and deletes after confirming", async () => {
    invoke.mockImplementation((cmd: string, args: { path?: string }) => {
      if (cmd === "files_open_sftp")
        return Promise.resolve({
          id: 7,
          protocol: "sftp",
          home: "/home/me",
          capabilities: { rename: true, chmod: true, mkdir: true, delete: true, resume: true },
        });
      if (cmd === "files_list") return Promise.resolve(listing[args.path!] ?? []);
      if (cmd === "files_delete") return Promise.resolve(1);
      return Promise.resolve();
    });
    const send = vi.fn();
    updatePane("p-ssh", { kind: "ssh", sessionId: 42, cwd: null, send });
    render(<FilePanel paneId="p-ssh" />);

    await screen.findByText("notes.txt");
    const rows = screen.getAllByRole("row");
    // Header, folder first, then the file; dot files hidden.
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining(""),
      expect.stringContaining("src"),
      expect.stringContaining("notes.txt"),
    ]);
    expect(screen.getByText("rw-r--r--")).toBeInTheDocument();
    expect(invoke).toHaveBeenCalledWith("files_open_sftp", { sessionId: 42 });

    // The shell reports a new folder.
    act(() => updatePane("p-ssh", { cwd: "/var/log" }));
    expect(await screen.findByText("syslog")).toBeInTheDocument();

    fireEvent.contextMenu(screen.getByText("syslog"));
    fireEvent.click(screen.getByRole("menuitem", { name: "삭제" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "삭제" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith("files_delete", {
        id: 7,
        path: "/var/log/syslog",
        isDir: false,
      }),
    );

    // One-click setup types the bashrc snippet into the terminal.
    fireEvent.click(screen.getByRole("button", { name: "따라가기 설정" }));
    fireEvent.click(screen.getByRole("button", { name: /bashrc/ }));
    expect(send).toHaveBeenCalledWith(OSC7_BASHRC);
  });
});
