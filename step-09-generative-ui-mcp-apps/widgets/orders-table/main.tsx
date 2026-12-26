import { createRoot } from "react-dom/client";
import "../shared/widget.css";
import { OrdersTable } from "./OrdersTable.tsx";

createRoot(document.getElementById("root")!).render(<OrdersTable />);
