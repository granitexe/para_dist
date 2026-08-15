import { forwardRef } from "react";
import type { ConnectionState } from "../data/xcontest";
import { sourceStatusLabel } from "../ui/source-status";

interface PortraitGateProps {
  readonly connectionState: ConnectionState;
}

export const PortraitGate = forwardRef<HTMLHeadingElement, PortraitGateProps>(
  function PortraitGate({ connectionState }, headingRef) {
    return (
      <section className="portrait-gate" role="dialog" aria-modal="true">
        <div className="portrait-gate__card">
          <p className="eyebrow">PARAGLIDER RADAR</p>
          <h1 ref={headingRef} tabIndex={-1}>
            Rotate your phone to landscape
          </h1>
          <p className="portrait-gate__status" role="status">
            {sourceStatusLabel(connectionState)}
          </p>
          <p className="safety-copy">
            Internet livetracking may be delayed — not collision avoidance
          </p>
        </div>
      </section>
    );
  },
);
