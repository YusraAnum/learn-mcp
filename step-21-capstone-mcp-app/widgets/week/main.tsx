import { createRoot } from "react-dom/client";
import "../library/widget.css";
import "./week.css";
import { Week } from "./Week.tsx";

createRoot(document.getElementById("root")!).render(<Week />);
