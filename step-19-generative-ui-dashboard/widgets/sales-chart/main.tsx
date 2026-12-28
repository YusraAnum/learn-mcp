import { createRoot } from "react-dom/client";
import "../library/widget.css";
import { SalesChart } from "./SalesChart.tsx";

createRoot(document.getElementById("root")!).render(<SalesChart />);
