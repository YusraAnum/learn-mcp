import { createRoot } from "react-dom/client";
import "../library/widget.css";
import { SalesDashboard } from "./SalesDashboard.tsx";

createRoot(document.getElementById("root")!).render(<SalesDashboard />);
