import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ReleaseNotes } from "./ReleaseNotes";

describe("ReleaseNotes", () => {
  it("shows headings, lists and code as elements, never as HTML", () => {
    const { container } = render(
      <ReleaseNotes
        text={
          "## 새 기능\n- **EUC-KR** 인코딩\n- `log` 파일\n  두 줄\n\n<img src=x onerror=alert(1)>\n```\nGet-FileHash\n```"
        }
      />,
    );
    expect(screen.getByRole("heading", { name: "새 기능" })).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(container.querySelector("strong")?.textContent).toBe("EUC-KR");
    expect(screen.getByText(/파일 두 줄/)).toBeTruthy();
    expect(container.querySelector("img")).toBeNull();
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
    expect(container.querySelector("pre")?.textContent).toBe("Get-FileHash");
  });
});
