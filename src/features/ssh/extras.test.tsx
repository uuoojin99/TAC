import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "../../i18n";
import { setSessionsForTest, type SavedSession } from "../sessions/api";
import { SessionEditor } from "../sessions/SessionEditor";
import { forwardLabel, forwardProblem, sshApi } from "./api";
import { KeyManager } from "./KeyManager";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: unknown) => invoke(cmd, args),
  Channel: class {},
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn(), save: vi.fn() }));

const bastion: SavedSession = {
  id: "b1",
  name: "bastion",
  folder: "",
  tags: [],
  target: { kind: "ssh", host: "gw.example", port: 22, user: "ops", auth: { kind: "agent" } },
  lastUsed: null,
  secret: "none",
};

beforeEach(async () => {
  await changeLanguage("en");
  invoke.mockReset();
  invoke.mockImplementation(async (cmd: string, args: { session?: unknown }) =>
    cmd === "session_save"
      ? { ...(args.session as object), id: "n1", secret: "none" }
      : cmd === "sessions_list"
        ? { sessions: [bastion], recent: [] }
        : [],
  );
  setSessionsForTest({ sessions: [bastion], recent: [] });
});

describe("forward specs", () => {
  it("are labelled like OpenSSH and checked", () => {
    const local = {
      kind: "local" as const,
      bindHost: "127.0.0.1",
      bindPort: 5432,
      host: "db",
      port: 5432,
    };
    expect(forwardLabel(local)).toBe("127.0.0.1:5432 → db:5432");
    expect(forwardLabel({ ...local, kind: "dynamic" })).toBe("SOCKS 127.0.0.1:5432");
    expect(forwardProblem(local)).toBeNull();
    expect(forwardProblem({ ...local, port: 0 })).toBe("destination");
    expect(forwardProblem({ ...local, kind: "dynamic", port: 0, host: "" })).toBeNull();
    expect(forwardProblem({ ...local, bindPort: 70000 })).toBe("bindPort");
  });

  it("go to ssh_open with the jump hosts", async () => {
    invoke.mockResolvedValue(7);
    await sshApi.open(
      {
        host: "app",
        port: 22,
        user: "u",
        auth: { kind: "agent" },
        jumps: ["b1"],
        agentForward: true,
      },
      80,
      24,
      () => {},
      () => {},
      () => {},
    );
    expect(invoke).toHaveBeenCalledWith(
      "ssh_open",
      expect.objectContaining({
        auth: { kind: "agent" },
        options: { jumps: ["b1"], forwards: [], agentForward: true },
      }),
    );
  });
});

describe("session editor", () => {
  it("saves jump hosts, forwards and agent forwarding", async () => {
    render(
      <SessionEditor
        draft={{
          name: "app",
          folder: "",
          tags: [],
          target: { kind: "ssh", host: "", port: 22, user: "", auth: { kind: "password" } },
        }}
        shells={[]}
        shellLabel={() => ""}
        folders={[]}
        onClose={() => {}}
      />,
    );
    await userEvent.type(screen.getByLabelText("Host"), "app.internal");
    await userEvent.type(screen.getByLabelText("User name"), "deploy");
    await userEvent.click(screen.getByLabelText("SSH agent"));
    await userEvent.click(screen.getByText(/^More options/));
    await userEvent.selectOptions(
      screen.getByLabelText("Add a saved session to go through…"),
      "b1",
    );
    expect(screen.getByText("bastion (ops@gw.example)")).toBeTruthy();
    await userEvent.selectOptions(screen.getByLabelText("Forward type"), "dynamic");
    const port = screen.getByLabelText("Listen port");
    await userEvent.clear(port);
    await userEvent.type(port, "1080");
    await userEvent.click(screen.getByRole("button", { name: "Add" }));
    await userEvent.click(screen.getByLabelText(/Agent forwarding/));
    expect(screen.getByText(/Only for servers you trust/)).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith(
        "session_save",
        expect.objectContaining({
          session: expect.objectContaining({
            target: {
              kind: "ssh",
              host: "app.internal",
              port: 22,
              user: "deploy",
              auth: { kind: "agent" },
              jumps: ["b1"],
              forwards: [
                {
                  kind: "dynamic",
                  bindHost: "127.0.0.1",
                  bindPort: 1080,
                  host: "localhost",
                  port: 80,
                },
              ],
              agentForward: true,
            },
          }),
        }),
      ),
    );
  });
});

describe("key manager", () => {
  it("lists keys and makes one, clearing the passphrase", async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "keys_list") return [];
      if (cmd === "keys_generate")
        return {
          name: "id_ed25519",
          path: "C:\\Users\\me\\.ssh\\id_ed25519",
          algorithm: "ssh-ed25519",
          fingerprint: "SHA256:x",
          comment: "",
          publicKey: "ssh-ed25519 AAAA",
        };
      return null;
    });
    render(<KeyManager />);
    await screen.findByText("No keys in your ~/.ssh folder.");
    await userEvent.click(screen.getByRole("button", { name: "New key" }));
    const pass = screen.getByLabelText("Passphrase (leave empty for none)") as HTMLInputElement;
    await userEvent.type(pass, "secret words");
    await userEvent.click(screen.getByRole("button", { name: "Create" }));
    await screen.findByText(/Created C:/);
    expect(invoke).toHaveBeenCalledWith("keys_generate", {
      name: "id_ed25519",
      kind: "ed25519",
      comment: "",
      passphrase: "secret words",
    });
    expect(pass.value).toBe("");
  });
});
