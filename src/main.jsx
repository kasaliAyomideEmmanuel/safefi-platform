import React from "react";
import ReactDOM from "react-dom/client";
import { PartnerEmbed } from "./PartnerEmbed.jsx";

const root=ReactDOM.createRoot(document.getElementById("root"));
// The framed surface only reads public data. Never mount the wallet or admin UI in it.
if(location.pathname.startsWith("/embed/")){
  document.body.className="se-host";
  document.title="SafeFi · BSC Testnet";
  root.render(<PartnerEmbed/>);
}else if(window.self!==window.top){
  root.render(<a href="https://safefi.net/" target="_blank" rel="noreferrer">Open SafeFi ↗</a>);
}else{
  import("./App.jsx").then(({default:App})=>root.render(<React.StrictMode><App/></React.StrictMode>));
}
