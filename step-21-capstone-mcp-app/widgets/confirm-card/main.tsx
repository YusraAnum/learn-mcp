import { createRoot } from "react-dom/client";
import "../library/widget.css";
import "./confirm-card.css";
import { ConfirmCard } from "./ConfirmCard.tsx";

createRoot(document.getElementById("root")!).render(<ConfirmCard />);
