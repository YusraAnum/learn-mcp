import { createRoot } from "react-dom/client";
import "../library/widget.css";
import "./reorder-form.css";
import { ReorderForm } from "./ReorderForm.tsx";

createRoot(document.getElementById("root")!).render(<ReorderForm />);
