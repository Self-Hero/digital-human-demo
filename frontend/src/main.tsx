import React from "react";
import ReactDOM from "react-dom/client";

import App from "./App";
import "./v2/base.css";
import "./v2/realtime.css";
import "./v2/integration.css";
import "./v2/interface-scale.css";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
