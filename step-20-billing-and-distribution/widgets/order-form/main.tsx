import { createRoot } from "react-dom/client";
import "../library/widget.css";
import { OrderForm } from "./OrderForm.tsx";

createRoot(document.getElementById("root")!).render(<OrderForm />);
