import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { changeLanguage } from "../../i18n";
import { reloadBindings } from "../keybindings/keybindings";
import type { ShellInfo } from "../terminal/api";
import type { SessionTarget } from "./model";
import { Workspace } from "./Workspace";

// A stand-in terminal: reports a running shell and shows its shell id.
vi.mock("../terminal/TerminalView", () => ({
  TerminalView: (p: { target: SessionTarget; onRunningChange: (r: boolean) => void }) => {
    useEffect(() => p.onRunningChange(true), []); // eslint-disable-line react-hooks/exhaustive-deps
    const t = p.target;
    return (
      <div data-testid="terminal">
        {t.kind === "local" ? t.shellId : t.kind === "serial" ? t.port : `${t.kind}:${t.host}`}
      </div>
    );
  },
}));
vi.mock("./useCloseGuard", () => ({ useCloseGuard: () => {} }));

const shells: ShellInfo[] = [
  { id: "powershell", kind: "windows-powershell" },
  { id: "cmd", kind: "cmd" },
];

function setup() {
  return render(
    <Workspace
      shells={shells}
      windowsBuild={26100}
      defaultShellId="powershell"
      shellLabel={(s) => (s.kind === "cmd" ? "CMD" : "PowerShell")}
    />,
  );
}

const press = (code: string, mods: { ctrl?: boolean; alt?: boolean; shift?: boolean }) =>
  act(() => {
    fireEvent.keyDown(document.body, {
      code,
      ctrlKey: !!mods.ctrl,
      altKey: !!mods.alt,
      shiftKey: !!mods.shift,
    });
  });

describe("Workspace", () => {
  beforeEach(async () => {
    localStorage.clear();
    reloadBindings();
    await changeLanguage("ko");
  });

  it("starts with one tab and opens more with the shortcut and the shell menu", async () => {
    setup();
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    press("KeyT", { ctrl: true, shift: true });
    expect(screen.getAllByRole("tab")).toHaveLength(2);

    await userEvent.click(screen.getByRole("button", { name: "셸을 골라 새 탭 열기" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "CMD" }));
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(3);
    expect(tabs[2]).toHaveAttribute("aria-selected", "true");
    expect(tabs[2]).toHaveTextContent("CMD");
  });

  it("splits the active pane with the same shell", () => {
    setup();
    press("Equal", { alt: true, shift: true });
    press("Minus", { alt: true, shift: true });
    expect(screen.getAllByTestId("terminal").map((e) => e.textContent)).toEqual([
      "powershell",
      "powershell",
      "powershell",
    ]);
    expect(screen.getAllByRole("separator")).toHaveLength(2);
  });

  it("asks before closing a pane with a running shell", async () => {
    setup();
    press("Equal", { alt: true, shift: true });
    press("KeyW", { ctrl: true, shift: true });
    const dialog = screen.getByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "취소" }));
    expect(screen.getAllByTestId("terminal")).toHaveLength(2);

    press("KeyW", { ctrl: true, shift: true });
    await userEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "닫기" }),
    );
    expect(screen.getAllByTestId("terminal")).toHaveLength(1);
    expect(screen.queryAllByRole("separator")).toHaveLength(0);
  });

  it("renames a tab by double-clicking it", async () => {
    setup();
    await userEvent.dblClick(screen.getByRole("tab"));
    const input = screen.getByRole("textbox", { name: "탭 이름" });
    await userEvent.clear(input);
    await userEvent.type(input, "빌드 서버{Enter}");
    expect(screen.getByRole("tab")).toHaveTextContent("빌드 서버");
  });

  it("closing the last tab leaves an empty state with a new-tab button", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "탭 닫기" }));
    await userEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "닫기" }),
    );
    expect(screen.queryAllByRole("tab")).toHaveLength(0);
    expect(screen.getByText("열린 탭이 없습니다.")).toBeInTheDocument();
  });

  it("opens an SSH tab from the connect dialog", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "셸을 골라 새 탭 열기" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "SSH 연결…" }));
    const dialog = screen.getByRole("dialog", { name: "SSH 연결" });
    await userEvent.type(within(dialog).getByLabelText("호스트"), "server.test");
    await userEvent.click(within(dialog).getByRole("button", { name: "연결" }));
    expect(
      screen.getByText("사용자 이름을 입력해 주세요. 공백은 쓸 수 없습니다."),
    ).toBeInTheDocument();

    await userEvent.type(within(dialog).getByLabelText("사용자 이름"), "admin");
    await userEvent.click(within(dialog).getByRole("button", { name: "연결" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const tabs = screen.getAllByRole("tab");
    expect(tabs[1]).toHaveTextContent("admin@server.test");
    expect(screen.getAllByTestId("terminal").map((e) => e.textContent)).toContain(
      "ssh:server.test",
    );
  });
});
