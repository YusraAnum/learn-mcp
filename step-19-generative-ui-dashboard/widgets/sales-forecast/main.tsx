import { createRoot } from "react-dom/client";
import "../library/widget.css";
import { SalesForecast } from "./SalesForecast.tsx";

createRoot(document.getElementById("root")!).render(<SalesForecast />);
