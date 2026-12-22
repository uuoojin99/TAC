import { describe, expect, it } from "vitest";
import i18n, { changeLanguage } from "../../i18n";
import { describeError, errorHint } from "./errors";

describe("error messages", () => {
  it("add what to try for common system errors", async () => {
    await changeLanguage("en");
    expect(errorHint("No connection could be made ... (os error 10061)")).toBe("refused");
    expect(errorHint("failed to lookup address information: No such host is known.")).toBe("dns");
    expect(
      errorHint("Only one usage of each socket address is normally permitted. (os error 10048)"),
    ).toBe("inUse");
    expect(errorHint("something else")).toBeNull();
    const text = describeError(i18n.t, { code: "connect_failed", detail: "(os error 10061)" });
    expect(text).toContain("refused the connection");
    expect(text).toContain("(os error 10061)");
  });
});
