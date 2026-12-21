import { describe, expect, it } from "vitest";
import { validateTarget } from "./validate";

describe("validateTarget", () => {
  it("accepts host names, IP addresses and Windows key paths", () => {
    expect(validateTarget("example.com", "22", "root", "password", "")).toBeNull();
    expect(
      validateTarget("192.168.0.10", "2222", "user.name", "keyboardInteractive", ""),
    ).toBeNull();
    expect(validateTarget("fe80::1%eth0", "22", "u", "key", "C:\\Users\\me\\.ssh\\id")).toBeNull();
  });

  it("points at the first bad field", () => {
    expect(validateTarget("", "22", "u", "password", "")?.field).toBe("host");
    expect(validateTarget("-oProxyCommand=x", "22", "u", "password", "")?.field).toBe("host");
    expect(validateTarget("a b", "22", "u", "password", "")?.field).toBe("host");
    expect(validateTarget("h", "0", "u", "password", "")?.field).toBe("port");
    expect(validateTarget("h", "70000", "u", "password", "")?.field).toBe("port");
    expect(validateTarget("h", "22", "a b", "password", "")?.field).toBe("user");
    expect(validateTarget("h", "22", "u", "key", "id_ed25519")?.field).toBe("keyPath");
  });
});
