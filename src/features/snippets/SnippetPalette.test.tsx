import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import i18n from "../../i18n";
import { setSnippetsForTest, type Snippet } from "./api";
import { SnippetPalette } from "./SnippetPalette";

const saved: unknown[] = [];
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args: { snippet?: Snippet }) => {
    if (cmd === "snippet_save") {
      saved.push(args.snippet);
      return Promise.resolve({ ...args.snippet, id: "new1" });
    }
    return Promise.resolve([]);
  },
}));

beforeAll(async () => {
  await i18n.changeLanguage("ko");
});

const deploy: Snippet = {
  id: "s1",
  name: "배포",
  session: null,
  steps: [{ kind: "send", text: "cd {{dir}} && make", enter: true }],
};

describe("snippet palette", () => {
  it("searches, asks for variables and runs", async () => {
    setSnippetsForTest([
      deploy,
      {
        ...deploy,
        id: "s2",
        name: "로그",
        steps: [{ kind: "send", text: "tail -f log", enter: true }],
      },
    ]);
    const onRun = vi.fn();
    render(<SnippetPalette targets={1} onRun={onRun} onClose={() => {}} />);
    const search = screen.getByRole("textbox", { name: "이름이나 명령으로 찾기" });
    fireEvent.change(search, { target: { value: "make" } });
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(search, { key: "Enter" });
    fireEvent.change(screen.getByRole("textbox", { name: "dir" }), { target: { value: "/srv" } });
    fireEvent.click(screen.getByRole("button", { name: "실행" }));
    expect(onRun).toHaveBeenCalledWith(deploy, { dir: "/srv" });
  });

  it("creates a macro with a wait step", async () => {
    setSnippetsForTest([]);
    render(<SnippetPalette targets={2} onRun={() => {}} onClose={() => {}} />);
    expect(screen.getByText("동시 입력 중인 2개 세션에서 실행합니다.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "새 스니펫" }));
    fireEvent.change(screen.getByRole("textbox", { name: "이름" }), {
      target: { value: "재시작" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "보낼 명령" }), {
      target: { value: "sudo systemctl restart app" },
    });
    fireEvent.click(screen.getByRole("button", { name: "단계 추가" }));
    const kinds = screen.getAllByRole("combobox", { name: "단계 종류" });
    fireEvent.change(kinds[1]!, { target: { value: "waitFor" } });
    fireEvent.click(screen.getByRole("button", { name: "저장" }));
    await waitFor(() => expect(saved).toHaveLength(1));
    expect(saved[0]).toMatchObject({
      name: "재시작",
      session: null,
      steps: [
        { kind: "send", text: "sudo systemctl restart app", enter: true },
        { kind: "waitFor", text: "$ ", timeoutMs: 30000 },
      ],
    });
  });
});
