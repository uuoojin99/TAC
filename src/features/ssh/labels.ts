import type { ForwardKind } from "./api";

export const MAX_JUMPS = 5;

export const FORWARD_KIND_LABEL = {
  local: "forwards.kinds.local",
  remote: "forwards.kinds.remote",
  dynamic: "forwards.kinds.dynamic",
} as const satisfies Record<ForwardKind, string>;
