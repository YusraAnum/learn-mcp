import { createRoot } from "react-dom/client";
import "../library/widget.css";
import { ImportStatus } from "./ImportStatus.tsx";

createRoot(document.getElementById("root")!).render(<ImportStatus />);
