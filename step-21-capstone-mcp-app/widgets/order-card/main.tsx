import { createRoot } from "react-dom/client";
import "../library/widget.css";
import "./order-card.css";
import { OrderCard } from "./OrderCard.tsx";

createRoot(document.getElementById("root")!).render(<OrderCard />);
