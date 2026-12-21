import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { App } from "./App";
import i18n, { changeLanguage } from "./i18n";

describe("App language switch", () => {
  beforeEach(async () => {
    await changeLanguage("ko");
  });

  it("renders Korean text by default and switches to English", async () => {
    render(<App />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent("통합 원격 터미널");

    await userEvent.selectOptions(screen.getByLabelText("언어"), "en");

    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      "Integrated remote terminal",
    );
    expect(i18n.language).toBe("en");
    expect(localStorage.getItem("tac.language")).toBe("en");
    expect(document.documentElement.lang).toBe("en");
  });
});
