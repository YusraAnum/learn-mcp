import { createRoot } from "react-dom/client";
import "../library/widget.css";
import "./stock-table.css";
import { StockTable } from "./StockTable.tsx";

createRoot(document.getElementById("root")!).render(<StockTable />);
