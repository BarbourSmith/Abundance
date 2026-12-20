import React from "react";
import LogoCoin from "./LogoCoin.jsx";

/** Fills the page while someone is logged in, until their projects open. */
export default function SigningIn({ message }) {
  return (
    <div className="signing-in" role="status">
      <LogoCoin />
      <p>{message}</p>
    </div>
  );
}
