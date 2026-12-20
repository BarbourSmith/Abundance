import React, { forwardRef } from "react";

import "../../styles/LogoCoin.css";

/**
 * The logo, able to turn on its axis like a coin. The ref is the part that
 * turns. Decorative: the words beside it say what's happening.
 */
const LogoCoin = forwardRef(function LogoCoin({ className = "" }, ref) {
  const logo =
    import.meta.env.VITE_APP_PATH_FOR_PICS + "/imgs/abundance_logo.png";
  return (
    <div className={`logo-coin ${className}`} aria-hidden="true">
      <div ref={ref}>
        <img src={logo} alt="" />
        {/* The back, so the logo never reads backwards */}
        <img src={logo} alt="" />
      </div>
    </div>
  );
});

export default LogoCoin;
