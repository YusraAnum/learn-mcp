import { createRoot } from "react-dom/client";
import "../library/widget.css";
import { MyPlan } from "./MyPlan.tsx";

createRoot(document.getElementById("root")!).render(<MyPlan />);
