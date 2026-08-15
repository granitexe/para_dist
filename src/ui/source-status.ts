import type { ConnectionState } from "../data/xcontest";

export function sourceStatusLabel(state: ConnectionState): string {
  switch (state) {
    case "live":
      return "Live source ready";
    case "connecting":
    case "authenticating":
      return "Connecting to live source";
    case "reconnecting":
    case "offline":
      return "Connection lost";
    case "protocol-error":
      return "Source unavailable";
  }
}
