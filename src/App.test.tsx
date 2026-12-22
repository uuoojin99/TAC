import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "./App";
import i18n, { changeLanguage } from "./i18n";

// No backend in tests: report no shells so no terminal is created.
vi.mock("./features/terminal/api", () => ({
  terminalApi: {
    listShells: vi.fn(async () => []),
    platformInfo: vi.fn(async () => ({ windowsBuild: 26100 })),
  },
  isAppError: () => false,
}));

describe("App", () => {
  beforeEach(async () => {
    await changeLanguage("ko");
  });

  it("shows a message when no shell is available", async () => {
    render(<App />);
    expect(await screen.findByText("사용할 수 있는 셸을 찾지 못했습니다.")).toBeInTheDocument();
  });

  it("switches the language from the settings panel", async () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("통합 원격 터미널");

    await userEvent.click(screen.getByRole("button", { name: "설정" }));
    await userEvent.selectOptions(screen.getByLabelText("언어"), "en");

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Integrated remote terminal",
    );
    await userEvent.click(screen.getByRole("tab", { name: "Terminal" }));
    expect(screen.getByRole("heading", { name: "Terminal" })).toBeInTheDocument();
    expect(i18n.language).toBe("en");
    expect(localStorage.getItem("tac.language")).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });
});
