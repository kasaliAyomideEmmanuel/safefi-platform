import { useEffect, useRef, useState } from "react";
import "./WalletMenu.css";

export default function WalletMenu({ wallet, connecting, connect, disconnect }) {
  const [open, setOpen] = useState(false);
  const [copyLabel, setCopyLabel] = useState("Copy address");
  const root = useRef(null);
  const trigger = useRef(null);
  useEffect(() => {
    if (!open) return;
    const outside = event => {
      if (!root.current?.contains(event.target)) setOpen(false);
    };
    const escape = event => {
      if (event.key !== "Escape") return;
      setOpen(false);
      trigger.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  useEffect(() => {
    if (copyLabel === "Copy address") return;
    const timer = setTimeout(() => setCopyLabel("Copy address"), 2400);
    return () => clearTimeout(timer);
  }, [copyLabel]);
  async function copy() {
    try {
      await navigator.clipboard.writeText(wallet);
      setCopyLabel("Address copied");
    } catch {
      setCopyLabel("Select the address above to copy");
    }
  }

  return <div ref={root} className="sf-wallet">
    <button type="button" ref={trigger} className="sf-wallet-trigger" disabled={connecting}
      aria-expanded={wallet ? open : undefined} aria-controls={open ? "sf-wallet-panel" : undefined}
      onClick={wallet ? () => setOpen(value => !value) : connect}>
      {connecting ? "Connecting…" : wallet ? <>
        <span className="sf-wallet-dot" aria-hidden="true" />
        {wallet.slice(0,6)}…{wallet.slice(-4)}
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <path d="m3 6 5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"/>
        </svg>
      </> : "Connect Wallet"}
    </button>
    {open && wallet && <div id="sf-wallet-panel" role="group" aria-label="Wallet options">
      <div className="sf-wallet-account">
        <strong>Connected wallet</strong>
        <code>{wallet}</code>
      </div>
      <button type="button" onClick={copy} aria-live="polite">
        <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a1 1 0 0 0-1-1H5a2 2 0 0 0-2 2v9a1 1 0 0 0 1 1h1"/></svg>
        {copyLabel}
      </button>
      <a href={"https://testnet.bscscan.com/address/"+wallet} target="_blank" rel="noopener noreferrer" onClick={() => setOpen(false)}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3h7v7M21 3 11 13M10 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/></svg>
        View on BscScan Testnet
      </a>
      <button type="button" className="sf-wallet-disconnect" onClick={disconnect}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2v10m-6-7a9 9 0 1 0 12 0"/></svg>
        Disconnect wallet
      </button>
    </div>}
  </div>;
}
