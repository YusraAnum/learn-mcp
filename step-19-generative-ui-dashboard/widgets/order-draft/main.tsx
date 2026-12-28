import { createRoot } from "react-dom/client";
import "../library/widget.css";
import { OrderDraft } from "./OrderDraft.tsx";

createRoot(document.getElementById("root")!).render(<OrderDraft />);
